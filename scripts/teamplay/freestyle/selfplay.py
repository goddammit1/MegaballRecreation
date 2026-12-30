"""Checkpointed, pattern-preserving self-play & PPO + DAgger loop for F1 vs hard.

Each generation:
  1. Collects on-policy 3v3 rollouts (60% vs hard, 25% self-play/pool, 15% vs H1)
  2. Updates F1's defense+transition+sprint head via clipped PPO (with KL anchor)
  3. Runs on-policy DAgger fine-tuning for value (and wall every 2 gens) mixing anchor + fresh games
  4. Evaluates on the untouched held-out 8243 seed suite (80 matches = 32/pair)
  5. Enforces strict freestyle pattern gates (steep lifts, corner end+side walls,
     back-pass->switch chains, direct switches, low wall turnovers, low pins, zero quickRepeat)
  6. Saves full gen_XX checkpoint and updates champion.json only if gates pass

Run in waves (e.g. --gens 3) to inspect trajectory and pause between waves.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from collections import defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
WORK = ROOT / "scratch/h1_freestyle"
SP_DIR = WORK / "selfplay"
PY_VENV = WORK / "env/Scripts/python.exe"
PY = str(PY_VENV if PY_VENV.exists() else Path(sys.executable))

sys.path.insert(0, str(ROOT / "scripts/teamplay/freestyle"))
from audit import Match  # noqa: E402
from export import combine  # noqa: E402
from train_ppo import make_actor, export_actor_json  # noqa: E402


def run_cmd(cmd: list[str], desc: str):
    t0 = time.time()
    print(f"\n[{desc}] {' '.join(cmd)}", flush=True)
    res = subprocess.run(cmd, cwd=str(ROOT), check=False)
    dt = time.time() - t0
    if res.returncode != 0:
        raise RuntimeError(f"Step failed ({res.returncode}) after {dt:.1f}s: {desc}")
    print(f"[{desc}] done in {dt:.1f}s", flush=True)


def evaluate_folder(folder: Path) -> dict:
    """Compute held-out scoreboard + all 3 freestyle concepts + wall/pin/safety metrics."""
    files = sorted(folder.glob("*.bin"))
    by_rival = defaultdict(lambda: defaultdict(float))
    max_pin = defaultdict(float)

    for path in files:
        m = Match(path)
        tags = m.meta["tags"]
        f = m.raw
        n_frames = len(f)
        bx, by, bvx, bvy = f[:, 0], f[:, 1], f[:, 2], f[:, 3]
        active = m.goal < 0
        spd = np.hypot(bvx, bvy)

        # Goals (m.goal stores conceding team)
        goals = [0, 0]
        for k in range(1, n_frames):
            g = int(m.goal[k])
            if g >= 0 and int(m.goal[k - 1]) < 0:
                goals[1 - g] += 1

        # Pin streaks (identical to audit.py: ball ptp < 48 over 61-frame window)
        pinned = np.zeros(n_frames, dtype=bool)
        if n_frames > 60:
            xy = np.lib.stride_tricks.sliding_window_view(m.ball[:, :2], 61, axis=0)
            pinned[60:] = (np.ptp(xy, axis=2).max(axis=1) < 48) & (m.tick[60:] > 60)
        run_len, best_run = 0, 0
        for v in pinned:
            if v:
                run_len += 1
                if run_len > best_run:
                    best_run = run_len
            else:
                run_len = 0
        pin_sec_match = float(pinned.sum()) / 60.0
        max_pin_match = (1.0 + best_run / 60.0) if best_run > 0 else 0.0

        # Ground-truth quickRepeat check (identical to audit.py: per-player kick bitmask)
        quick_rep = [0, 0]
        for s_idx in (0, 1):
            delays = []
            for p_i in range(3 * s_idx, 3 * s_idx + 3):
                ids = np.flatnonzero(m.kick & (1 << p_i))
                if len(ids) >= 2:
                    diffs = np.diff(ids)
                    delays.extend(diffs[m.tick[ids[1:]] > diffs])
            quick_rep[s_idx] = int(np.sum(np.asarray(delays) < 9)) if delays else 0

        # Kick detection from ground-truth engine flags
        kick_idx = np.flatnonzero(m.kick)
        kicks = []
        for ki in kick_idx:
            k = int(ki)
            if k < 1 or k >= n_frames - 5 or m.goal[k] >= 0:
                continue
            actor = int(m.contact[k])
            if actor < 0 or actor >= 6:
                actor = int(np.argmin(m.d[k - 1]))
                if m.d[k - 1, actor] > 66:
                    continue
            side = 0 if actor < 3 else 1

            sx = 1.0 if side == 0 else -1.0
            hit_side, hit_end = False, False
            max_away, max_outx = 0.0, 0.0
            next_k, next_actor = None, None
            x0, y0 = float(sx * bx[k - 1]), float(by[k - 1])
            vx0, vy0 = float(sx * bvx[k]), float(bvy[k])
            shot_home = (
                vx0 < -220
                and (-815 - x0) / vx0 < 0.75
                and abs(y0 + vy0 * ((-815 - x0) / vx0)) < 155
            )
            for t in range(k + 1, min(n_frames, k + 78)):
                if m.goal[t] >= 0 or m.tick[t] <= m.tick[t - 1]:
                    break
                tx, ty = float(sx * bx[t]), float(by[t])
                if m.wall[t] > m.wall[t - 1]:
                    if abs(ty) >= 355:
                        hit_side = True
                    if tx >= 770 and abs(ty) >= 136:
                        hit_end = True
                if hit_side:
                    max_away = max(max_away, 382.4 - abs(ty))
                if hit_end:
                    max_outx = max(max_outx, 796.0 - tx)
                ct = int(m.contact[t])
                if ct >= 0 and (ct != actor or t >= k + 8):
                    next_k, next_actor = t, ct
                    break
                if t >= k + 5:
                    j = int(np.argmin(m.d[t]))
                    if m.d[t, j] < 50.0 and (j != actor or t >= k + 9):
                        next_k, next_actor = t, j
                        break
            end_k = next_k if next_k is not None else min(n_frames - 1, k + 45)
            x1, y1 = float(sx * bx[end_k]), float(by[end_k])
            kicks.append(dict(
                k=k, actor=actor, side=side, x0=x0, y0=y0, vx=vx0, vy=vy0,
                x1=x1, y1=y1, dx=x1 - x0, dy=y1 - y0,
                hit_side=hit_side, hit_end=hit_end, max_away=max_away, max_outx=max_outx,
                next_k=next_k, next_actor=next_actor, shot_home=shot_home,
                own_next=(next_actor is not None and (next_actor // 3) == side),
                self_next=(next_actor == actor),
                mate_next=(next_actor is not None and (next_actor // 3) == side and next_actor != actor),
                opp_next=(next_actor is not None and (next_actor // 3) != side),
            ))

        for side in (0, 1):
            if tags[side] != "F1":
                continue
            rival = tags[1 - side]
            s = by_rival[rival]
            s["n"] += 1
            s["gf"] += goals[side]
            s["ga"] += goals[1 - side]
            if goals[side] > goals[1 - side]:
                s["w"] += 1
            elif goals[side] == goals[1 - side]:
                s["d"] += 1
            else:
                s["l"] += 1
            s["pin_sec"] += pin_sec_match
            max_pin[rival] = max(max_pin[rival], max_pin_match)
            s["quick_rep"] += quick_rep[side]

            sx = 1.0 if side == 0 else -1.0
            s["terr"] += float(((sx * bx[active]) > 0).mean())
            sk = [ev for ev in kicks if ev["side"] == side]
            for idx, ev in enumerate(sk):
                if ev["shot_home"]:
                    s["shot_home"] += 1
                if ev["hit_side"] or ev["hit_end"]:
                    s["wall_k"] += 1
                    if ev["opp_next"]:
                        s["wall_opp"] += 1
                steep = (
                    ev["hit_side"]
                    and abs(ev["y0"]) >= 210
                    and ev["y0"] * ev["vy"] > 0
                    and abs(ev["vy"]) >= 320
                    and -220 <= ev["vx"] <= 280
                    and ev["max_away"] >= 90
                )
                if steep and ev["own_next"]:
                    s["sLift"] += 1
                    if ev["self_next"]:
                        s["sSelf"] += 1
                if ev["x0"] >= 480 and abs(ev["y0"]) >= 135 and ev["hit_end"] and ev["max_outx"] >= 40 and ev["own_next"]:
                    s["cEnd"] += 1
                    if ev["hit_side"]:
                        s["cDbl"] += 1
                if ev["dx"] < -25:
                    s["back_all"] += 1
                    if ev["mate_next"]:
                        s["bPas"] += 1
                        for ev2 in sk[idx + 1:]:
                            if ev2["k"] - ev["k"] > 150:
                                break
                            if ev2["k"] >= (ev["next_k"] or ev["k"]):
                                if abs(ev2["dy"]) >= 165 or (ev2["y0"] * ev2["y1"] < -5000):
                                    s["b2Sw"] += 1
                                break
                    elif ev["opp_next"] or ev["x1"] < -580:
                        s["badB"] += 1
                if abs(ev["dy"]) >= 180 and ev["dx"] > -360:
                    s["sw_all"] += 1
                    if ev["mate_next"]:
                        s["swMt"] += 1
                        if abs(ev["y0"]) >= 100 and (ev["y0"] * ev["y1"] < 0 or abs(ev["dy"]) >= 230):
                            s["dSw"] += 1

    out = {}
    for rival, s in sorted(by_rival.items()):
        n = max(1.0, s["n"])
        out[rival] = dict(
            n=int(n),
            gf=round(s["gf"] / n, 3),
            ga=round(s["ga"] / n, 3),
            gd=round((s["gf"] - s["ga"]) / n, 3),
            w=int(s["w"]), d=int(s["d"]), l=int(s["l"]),
            terr=round(100.0 * s["terr"] / n, 1),
            sLift=round(s["sLift"] / n, 2),
            sSelf=round(s["sSelf"] / n, 2),
            cEnd=round(s["cEnd"] / n, 2),
            cDbl=round(s["cDbl"] / n, 2),
            bPas=round(s["bPas"] / n, 2),
            bKpt=round(100.0 * s["bPas"] / max(1.0, s["back_all"]), 1),
            b2Sw=round(s["b2Sw"] / n, 2),
            badB=round(s["badB"] / n, 2),
            swMt=round(s["swMt"] / n, 2),
            dSw=round(s["dSw"] / n, 2),
            wOp=round(100.0 * s["wall_opp"] / max(1.0, s["wall_k"]), 1),
            pinSec=round(s["pin_sec"] / n, 2),
            maxP=round(max_pin[rival], 2),
            shotHome=round(s["shot_home"] / n, 2),
            quickRep=round(s["quick_rep"] / n, 2),
        )
    return out


def check_pattern_gates(metrics: dict) -> tuple[bool, list[str]]:
    """Verify freestyle patterns, safety, and H1 dominance stayed intact."""
    fails = []
    f1 = metrics.get("F1", {})
    h1 = metrics.get("H1", {})
    hd = metrics.get("hard", {})

    checks = [
        ("F1-F1 sLift", f1.get("sLift", 0) >= 0.80, f"{f1.get('sLift')} < 0.80"),
        ("F1-F1 sSelf", f1.get("sSelf", 0) >= 0.45, f"{f1.get('sSelf')} < 0.45"),
        ("F1-F1 cEnd", f1.get("cEnd", 0) >= 1.40, f"{f1.get('cEnd')} < 1.40"),
        ("F1-F1 bPas", f1.get("bPas", 0) >= 3.80, f"{f1.get('bPas')} < 3.80"),
        ("F1-F1 bKpt%", f1.get("bKpt", 0) >= 42.0, f"{f1.get('bKpt')}% < 42%"),
        ("F1-F1 b>Sw", f1.get("b2Sw", 0) >= 0.90, f"{f1.get('b2Sw')} < 0.90"),
        ("F1-F1 dSw", f1.get("dSw", 0) >= 0.90, f"{f1.get('dSw')} < 0.90"),
        ("F1-F1 wOp%", f1.get("wOp", 100) <= 58.0, f"{f1.get('wOp')}% > 58%"),
        ("F1-F1 pinSec", f1.get("pinSec", 99) <= 6.2, f"{f1.get('pinSec')}s > 6.2s"),
        ("F1-hard sLift", hd.get("sLift", 0) >= 0.90, f"{hd.get('sLift')} < 0.90"),
        ("F1-hard cEnd", hd.get("cEnd", 0) >= 0.75, f"{hd.get('cEnd')} < 0.75"),
        ("F1-hard bPas", hd.get("bPas", 0) >= 4.00, f"{hd.get('bPas')} < 4.00"),
        ("F1-hard wOp%", hd.get("wOp", 100) <= 58.0, f"{hd.get('wOp')}% > 58%"),
        ("F1-hard pinSec", hd.get("pinSec", 99) <= 5.0, f"{hd.get('pinSec')}s > 5.0s"),
        ("F1-H1 GD", h1.get("gd", -9) >= 0.50, f"{h1.get('gd')} < 0.50"),
        ("quickRep", all(m.get("quickRep", 1) == 0 for m in metrics.values()), "non-zero quickRepeat"),
    ]
    for name, ok, msg in checks:
        if not ok:
            fails.append(f"{name}: {msg}")
    return len(fails) == 0, fails


def run_heldout_eval(weights_path: Path, eval_dir: Path, workers: int, label: str) -> dict:
    """Evaluate on 102 untouched matches: 8243 (80: 32 F1/H1/hard) + 8256 (22 extra hard -> 54 vs hard!)."""
    run_cmd([
        "node", "scripts/teamplay/freestyle/matches.mjs",
        "--weights", str(weights_path),
        "--out", str(eval_dir),
        "--pairs", "F1-F1,F1-H1,H1-F1,F1-hard,hard-F1",
        "--seed", "8243001", "--count", "16", "--workers", str(workers),
    ], f"{label} eval 8243 (80m)")
    run_cmd([
        "node", "scripts/teamplay/freestyle/matches.mjs",
        "--weights", str(weights_path),
        "--out", str(eval_dir),
        "--pairs", "F1-hard,hard-F1",
        "--seed", "8256001", "--count", "11", "--workers", str(workers),
    ], f"{label} eval 8256 (+22 hard -> 54m)")
    return evaluate_folder(eval_dir)


def init_gen0(sp_dir: Path, base_weights: Path, workers: int) -> dict:
    g0 = sp_dir / "gen_00"
    g0.mkdir(parents=True, exist_ok=True)
    w_path = g0 / "weights.json"
    m_path = g0 / "metrics.json"
    if not w_path.exists():
        raw = json.loads(base_weights.read_bytes())
        raw["config"]["defense"] = 1.0
        raw["config"]["defSprint"] = 0.85
        def_w = export_actor_json(make_actor())
        raw["defense"] = def_w
        (g0 / "defense.json").write_text(json.dumps(def_w, separators=(",", ":")) + "\n", encoding="utf-8")
        (g0 / "motion.json").write_text(json.dumps(raw["motion"], separators=(",", ":")) + "\n", encoding="utf-8")
        (g0 / "support.json").write_text(json.dumps(raw["support"], separators=(",", ":")) + "\n", encoding="utf-8")
        (g0 / "value.json").write_text(json.dumps(raw["value"], separators=(",", ":")) + "\n", encoding="utf-8")
        (g0 / "wall.json").write_text(json.dumps(raw["wall"], separators=(",", ":")) + "\n", encoding="utf-8")
        (g0 / "config.json").write_text(json.dumps(raw["config"], indent=2) + "\n", encoding="utf-8")
        w_path.write_text(json.dumps(raw, separators=(",", ":")) + "\n", encoding="utf-8")
    else:
        raw = json.loads(w_path.read_bytes())
        for name in ("motion", "support", "value", "wall", "defense"):
            if name in raw and not (g0 / f"{name}.json").exists():
                (g0 / f"{name}.json").write_text(json.dumps(raw[name], separators=(",", ":")) + "\n", encoding="utf-8")
        if not (g0 / "config.json").exists():
            (g0 / "config.json").write_text(json.dumps(raw["config"], indent=2) + "\n", encoding="utf-8")

    if not m_path.exists():
        eval_dir = g0 / "eval102"
        if not (eval_dir.exists() and len(list(eval_dir.glob("*.bin"))) >= 102):
            metrics = run_heldout_eval(w_path, eval_dir, workers, "gen_00")
        else:
            metrics = evaluate_folder(eval_dir)
        ok, fails = check_pattern_gates(metrics)
        entry = dict(gen=0, parent=None, gates_ok=ok, gate_fails=fails, metrics=metrics, weights=str(w_path))
        m_path.write_text(json.dumps(entry, indent=2) + "\n", encoding="utf-8")
    return json.loads(m_path.read_bytes())


def print_summary_table(entries: list[dict]):
    print("\n================ SELF-PLAY TRAJECTORY (HELD-OUT 102m: 54 vs hard, 32 H1, 32 F1) ================")
    hdr = (
        f"{'gen':>4s} {'gate':>4s} | {'vs hard(54) GF:GA (W-D-L) GD Terr':34s} | "
        f"{'vs H1 GF:GA':11s} | {'F1-F1 sL/sS  cE/cD  bP(k%) b>S dSw wOp% pS':43s} | "
        f"{'hard sL cE bP wOp%':18s} | {'rms  kl    ev   rew':22s}"
    )
    print(hdr)
    print("-" * len(hdr))
    for e in entries:
        m = e["metrics"]
        hd, h1, f1 = m["hard"], m["H1"], m["F1"]
        gate = "PASS" if e["gates_ok"] else "FAIL"
        hd_s = f"{hd['gf']:.2f}:{hd['ga']:.2f} ({hd['w']:2d}-{hd['d']:2d}-{hd['l']:2d}) {hd['gd']:+.2f} {hd['terr']:4.1f}%"
        h1_s = f"{h1['gf']:.2f}:{h1['ga']:.2f}"
        f1_s = (
            f"{f1['sLift']:4.2f}/{f1['sSelf']:4.2f} "
            f"{f1['cEnd']:4.2f}/{f1['cDbl']:4.2f} "
            f"{f1['bPas']:4.1f}({f1['bKpt']:2.0f}) {f1['b2Sw']:3.1f} {f1['dSw']:3.1f} "
            f"{f1['wOp']:4.1f} {f1['pinSec']:3.1f}"
        )
        h_s = f"{hd['sLift']:4.2f} {hd['cEnd']:4.2f} {hd['bPas']:4.1f} {hd['wOp']:4.1f}"
        ppo = e.get("ppo")
        if ppo:
            p_s = f"{ppo['corr_move_rms']:.2f} {ppo['approx_kl']:.4f} {ppo['explained_var']:.2f} {ppo['mean_reward']:+.4f}"
        else:
            p_s = "-"
        print(f"g{e['gen']:02d}  {gate:>4s} | {hd_s:34s} | {h1_s:11s} | {f1_s:43s} | {h_s:18s} | {p_s:22s}")
        if e["gate_fails"]:
            print(f"       gate fails: {', '.join(e['gate_fails'])}")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--dir", type=str, default="selfplay_v2", help="Subfolder under scratch/h1_freestyle/")
    cli.add_argument("--gens", type=int, default=5, help="Number of new generations to run in this wave")
    cli.add_argument("--from-gen", type=int, default=None, help="Explicit parent generation to branch/resume from")
    cli.add_argument("--workers", type=int, default=8)
    cli.add_argument("--threads", type=int, default=6)
    cli.add_argument("--hard-pairs", type=int, default=28, help="F1-hard + hard-F1 pairs per rollout (x2 games)")
    cli.add_argument("--self-games", type=int, default=12, help="Self-play/pool games per rollout")
    cli.add_argument("--h1-pairs", type=int, default=4, help="F1-H1 + H1-F1 pairs per rollout (x2 games)")
    cli.add_argument("--ppo-lr", type=float, default=8e-4)
    cli.add_argument("--ppo-epochs", type=int, default=4)
    cli.add_argument("--ppo-batch", type=int, default=1024)
    cli.add_argument("--ppo-target-kl", type=float, default=0.018)
    cli.add_argument("--ppo-kl-coef", type=float, default=0.0005)
    cli.add_argument("--ppo-ent-coef", type=float, default=0.001)
    cli.add_argument("--ppo-l2-out", type=float, default=0.0002)
    cli.add_argument("--dagger-every", type=int, default=0, help="Run value DAgger every N gens (0 to disable)")
    cli.add_argument("--wall-dagger-every", type=int, default=0, help="Run wall DAgger every N gens (0 to disable)")
    cli.add_argument("--keep-rollout-bins", action="store_true", help="Keep rollout .bin matches even when DAgger is off")
    cli.add_argument("--base", type=Path, default=ROOT / "prototype/js/freestyle/weights.json")
    args = cli.parse_args()

    sp_dir = WORK / args.dir
    sp_dir.mkdir(parents=True, exist_ok=True)
    g0 = init_gen0(sp_dir, args.base, args.workers)

    # Load existing generation history
    entries = []
    for p in sorted(sp_dir.glob("gen_*/metrics.json")):
        entries.append(json.loads(p.read_bytes()))
    entries.sort(key=lambda e: e["gen"])

    # Pick starting parent & best champion (scoped to >= from_gen when branching)
    passing = [e for e in entries if e["gates_ok"] and (args.from_gen is None or e["gen"] >= args.from_gen)]
    best = max(passing, key=lambda e: (e["metrics"]["hard"]["gd"], e["metrics"]["hard"]["w"] - e["metrics"]["hard"]["l"])) if passing else g0
    if args.from_gen is not None:
        parent = next(e for e in entries if e["gen"] == args.from_gen)
    else:
        parent = entries[-1] if entries[-1]["gates_ok"] else best

    next_gen = entries[-1]["gen"] + 1
    consec_fails = 0
    print_summary_table(entries)
    print(f"\nStarting wave in {args.dir}: gens {next_gen}..{next_gen + args.gens - 1} | parent=gen_{parent['gen']:02d} | champion=gen_{best['gen']:02d} (hard GD {best['metrics']['hard']['gd']:+.2f})", flush=True)

    for g in range(next_gen, next_gen + args.gens):
        gdir = sp_dir / f"gen_{g:02d}"
        pdir = sp_dir / f"gen_{parent['gen']:02d}"
        gdir.mkdir(parents=True, exist_ok=True)

        # Build opponent pool of past gate-passing champions for self-play diversity
        pool_paths = [e["weights"] for e in entries if e["gates_ok"] and e["gen"] < g][-4:]
        roll_dir = gdir / "rollout"
        train_seed = 9200001 + g * 250

        # 1. On-policy rollout (RL transitions + .bin match captures)
        need_bins = (
            args.keep_rollout_bins
            or (args.dagger_every > 0 and (g % args.dagger_every == 0))
            or (args.wall_dagger_every > 0 and (g % args.wall_dagger_every == 0))
        )
        roll_cmd = [
            "node", "scripts/teamplay/freestyle/rollout_rl.mjs",
            "--weights", str(pdir / "weights.json"),
            "--pool", ",".join(pool_paths),
            "--out", str(roll_dir),
            "--seed", str(train_seed),
            "--hard", str(args.hard_pairs),
            "--self", str(args.self_games),
            "--h1", str(args.h1_pairs),
            "--workers", str(args.workers),
        ]
        if not need_bins:
            roll_cmd.append("--noBins")
        run_cmd(roll_cmd, f"gen_{g:02d} rollout")

        # 2. PPO update on defense head
        ppo_cmd = [
            PY, "scripts/teamplay/freestyle/train_ppo.py",
            "--rl", str(roll_dir),
            "--out", str(gdir),
            "--init-actor", str(pdir / "defense.json"),
            "--epochs", str(args.ppo_epochs),
            "--batch", str(args.ppo_batch),
            "--lr", str(args.ppo_lr),
            "--target-kl", str(args.ppo_target_kl),
            "--kl-coef", str(args.ppo_kl_coef),
            "--ent-coef", str(args.ppo_ent_coef),
            "--l2-out", str(args.ppo_l2_out),
            "--threads", str(args.threads),
            "--seed", str(88000 + g * 37),
        ]
        if (pdir / "critic.pt").exists():
            ppo_cmd.extend(["--init-critic", str(pdir / "critic.pt")])
        run_cmd(ppo_cmd, f"gen_{g:02d} PPO defense")

        # Copy static heads from parent (motion, support, config, and default value/wall)
        for name in ("motion.json", "support.json", "value.json", "wall.json", "config.json"):
            shutil.copy2(pdir / name, gdir / name)

        # 3. Optional on-policy attacking DAgger for value/wall
        rel_matches = f"{args.dir}/gen_{g:02d}/rollout/matches"
        if args.dagger_every > 0 and (g % args.dagger_every == 0):
            rel_v = f"{args.dir}/gen_{g:02d}/v-labels"
            run_cmd([
                "node", "scripts/teamplay/freestyle/collect.mjs",
                "--out", rel_v, "--workers", str(args.workers), "--budget", "450",
                rel_matches,
            ], f"gen_{g:02d} DAgger value collect")
            run_cmd([
                PY, "scripts/teamplay/freestyle/train.py", "value",
                "--out", str(gdir),
                "--init", str(pdir / "value.json"),
                "--labels", "v6-labels", rel_v,
                "--steps", "5000", "--lr", "0.0012",
                "--threads", str(args.threads), "--seed", str(570000 + g * 97),
            ], f"gen_{g:02d} DAgger value train")

        if args.wall_dagger_every > 0 and (g % args.wall_dagger_every == 0):
            rel_w = f"{args.dir}/gen_{g:02d}/w-labels"
            run_cmd([
                "node", "scripts/teamplay/freestyle/wall.mjs",
                "--out", rel_w, "--workers", str(args.workers), "--budget", "6",
                rel_matches,
            ], f"gen_{g:02d} DAgger wall collect")
            run_cmd([
                PY, "scripts/teamplay/freestyle/train.py", "wall",
                "--out", str(gdir),
                "--init", str(pdir / "wall.json"),
                "--labels", "wall5-labels", rel_w,
                "--steps", "3500", "--lr", "0.0012",
                "--threads", str(args.threads), "--seed", str(670000 + g * 97),
            ], f"gen_{g:02d} DAgger wall train")

        # 4. Assemble weights.json
        cfg = json.loads((gdir / "config.json").read_bytes())
        combine(gdir, gdir / "weights.json", cfg)

        # 5. Held-out evaluation on 102 untouched matches (54 vs hard, 32 H1, 32 F1-F1)
        eval_dir = gdir / "eval102"
        metrics = run_heldout_eval(gdir / "weights.json", eval_dir, args.workers, f"gen_{g:02d}")
        ok, fails = check_pattern_gates(metrics)
        ppo_stats = json.loads((gdir / "ppo-fit.json").read_bytes()) if (gdir / "ppo-fit.json").exists() else None
        entry = dict(
            gen=g, parent=parent["gen"], gates_ok=ok, gate_fails=fails,
            metrics=metrics, ppo=ppo_stats, weights=str(gdir / "weights.json"),
        )
        (gdir / "metrics.json").write_text(json.dumps(entry, indent=2) + "\n", encoding="utf-8")
        entries.append(entry)
        (sp_dir / "history.json").write_text(json.dumps(entries, indent=2) + "\n", encoding="utf-8")

        shutil.rmtree(roll_dir / "rl", ignore_errors=True)
        if not need_bins:
            shutil.rmtree(roll_dir / "matches", ignore_errors=True)
        print_summary_table(entries)

        if ok:
            consec_fails = 0
            cur_key = (metrics["hard"]["gd"], metrics["hard"]["w"] - metrics["hard"]["l"])
            best_key = (best["metrics"]["hard"]["gd"], best["metrics"]["hard"]["w"] - best["metrics"]["hard"]["l"])
            if cur_key > best_key:
                best = entry
                shutil.copy2(gdir / "weights.json", sp_dir / "champion.json")
                print(f">>> NEW CHAMPION: gen_{g:02d} (hard54 {metrics['hard']['gf']:.2f}:{metrics['hard']['ga']:.2f}, GD {metrics['hard']['gd']:+.2f})", flush=True)
            if metrics["hard"]["gd"] >= best["metrics"]["hard"]["gd"] - 0.50:
                parent = entry
            else:
                print(f"!!! gen_{g:02d} regressed >0.50 GD vs champion; rolling parent back to gen_{best['gen']:02d}", flush=True)
                parent = best
        else:
            consec_fails += 1
            print(f"!!! gen_{g:02d} FAILED pattern gates ({fails}); rolling parent back to gen_{best['gen']:02d}", flush=True)
            parent = best
            if consec_fails >= 2:
                print("!!! 2 consecutive gate failures — pausing wave early for inspection.", flush=True)
                break

        # Prune old intermediate eval102 .bin folders (keep gen_00, best champion, and current gen)
        keep_gens = {0, best["gen"], g}
        for e in entries:
            if e["gen"] not in keep_gens:
                old_eval = sp_dir / f"gen_{e['gen']:02d}" / "eval102"
                if old_eval.exists():
                    shutil.rmtree(old_eval, ignore_errors=True)

    print(f"\nWave finished. Best champion: gen_{best['gen']:02d} -> {best['weights']}")
    hd = best["metrics"]["hard"]
    print(f"Champion vs hard (54m): {hd['gf']:.2f}:{hd['ga']:.2f} ({hd['w']}-{hd['d']}-{hd['l']}, GD {hd['gd']:+.2f}, Terr {hd['terr']}%)")


if __name__ == "__main__":
    main()
