"""Mine clean human setup, release, dribble and wall sequences at 20 Hz.

The recordings do not identify key presses. Impulses are *hypotheses* from
nearby changes of velocity. The training input is cut before the outcome.
"""
from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import json
from collections import Counter

import numpy as np
import polars as pl

from audit import ROOT, WORK, norm, save_csv, streaks

SOURCE = ROOT / "data/tracks_v3/match_ticks_20hz.parquet"
SPLITS = ROOT / "data/splits_v3.json"
PEOPLE = [f"p{i}" for i in range(6)]
KINDS = ("space", "lead", "turn", "lift", "return", "carry", "cut", "prepared")


def read_train(source=SOURCE):
    splits = json.loads(SPLITS.read_text(encoding="utf-8"))
    ids = sorted(m["id"] for m in splits["train"]["matches"] if not m["blowout"])
    use = ["match_id", "half_idx", "tick", "t_sec"]
    use += [f"{i}_{c}" for i in PEOPLE + ["ball"] for c in ("x", "y", "observed", "conf")]
    use += [f"{i}_{c}" for i in PEOPLE for c in ("team", "track_id")]
    raw = pl.scan_parquet(source).filter(pl.col("split") == "train", pl.col("match_id").is_in(ids),
                                        pl.col("is_active_play")).select(use).collect()
    if sorted(raw["match_id"].unique()) != ids:
        raise ValueError("Incomplete train split")
    return raw.sort(["match_id", "half_idx", "tick"])


def clips(raw):
    for (match, half), df in raw.partition_by(["match_id", "half_idx"], as_dict=True).items():
        names = PEOPLE + ["ball"]
        pos = df.select([f"{i}_{a}" for i in names for a in ("x", "y")]).to_numpy().reshape(-1, 7, 2)
        obs = df.select([f"{i}_observed" for i in names]).fill_null(False).to_numpy()
        conf = df.select([f"{i}_conf" for i in names]).to_numpy()
        tick = df["tick"].to_numpy()
        ts = df["t_sec"].to_numpy()
        tracks = df.select([f"{i}_track_id" for i in PEOPLE]).to_numpy()
        valid = np.isfinite(pos).all((1, 2)) & np.isfinite(tracks).all(1)
        if valid.sum() < 500 or (pos[valid, :3, 0].mean()-pos[valid, 3:6, 0].mean()) > -35:
            continue  # no reliable 3v3 orientation in a cut or replay
        for i in range(6):
            valid &= (df[f"p{i}_team"] == ("blue" if i < 3 else "red")).fill_null(False).to_numpy()
        valid &= (conf[:, 6] > .55) & (conf[:, :6] > .20).all(1)
        valid &= obs[:, 6] & (obs[:, :6].sum(1) >= 5)
        valid &= (np.abs(pos[:, 6]) < [817, 399]).all(1)
        vel = norm(np.diff(pos, axis=0))*20
        cont = (np.diff(tick) == 1) & (np.abs(np.diff(ts)-.05) < .001)
        cont &= (tracks[1:] == tracks[:-1]).all(1)
        # A single repeated source frame and the catch-up frame often look
        # like 0 then 450 px/s. Check sustained speed over 150 ms as well
        # as an unambiguous jump, using only observations up to the sample.
        cont &= (vel[:, :6] < 900).all(1) & (vel[:, 6] < 1530)
        cont[2:] &= (norm(pos[3:, :6]-pos[:-3, :6]) < 51).all(1)
        valid[1:] &= cont
        for a, b in streaks(valid):
            if b-a >= 21:
                yield match, int(half), ts[a:b], pos[a:b], obs[a:b]


def extract(xy, obs):
    people, ball = xy[:, :6], xy[:, 6]
    n = len(xy)
    ray = ball[:, None] - people
    d = norm(ray)
    owner = d.argmin(1)
    t = np.arange(n)
    v = np.diff(ball, axis=0, prepend=ball[:1])*20
    # Short smoothers straddle a possible contact. Weight the observed velocity
    # change along the outward normal. Suppress duplicate peaks within 150 ms.
    pre = (ball - np.roll(ball, 2, axis=0))*10
    post = (np.roll(ball, -2, axis=0) - ball)*10
    rel = ray[t, owner]
    normal = rel/np.maximum(d[t, owner, None], 1)
    impulse = ((post-.875*pre)*normal).sum(1)
    where = (d[t, owner] < 73) & (d[t, owner] > 28) & (norm(post) > 305)
    where &= (impulse > 222) & ((post*normal).sum(1) > 112)
    strength = np.where(where, impulse - np.maximum(0, d[t, owner]-52)*5., 0)
    peaks = np.flatnonzero(where & (strength >= np.roll(strength, 1)) & (strength > np.roll(strength, -1)))
    last = -4
    for k in peaks:
        if k < 8 or k+12 >= n or k-last < 3:
            continue
        i = int(owner[k])
        if (not obs[k-1:k+2, i].all()
                or norm(np.diff(people[k-3:k+3, i], axis=0)).max() > 25):
            continue
        side = i//3
        sign = 1-2*side
        rivals = slice(3-3*side, 6-3*side)
        mates = [j for j in range(3*side, 3*side+3) if j != i]
        opp = d[:, rivals].min(1)
        if opp[k-1:k+2].min() < 76 or d[k, mates].min() < 75:
            continue
        last = k
        # A player may be over 62 px away by the first video sample after the
        # impulse. Exclude cases where a different player had first access.
        dx = (ball[k:k+13, 0]-ball[k, 0])*sign
        near = np.flatnonzero((d[k+1:k+13, [j for j in range(6) if j != i]].min(1) < 60))
        horizon = int(near[0]+1) if len(near) else 12
        gain = float(dx[horizon])
        before = 0
        for t0 in range(k-1, max(-1, k-13), -1):
            if d[t0, i] > 80 or opp[t0] < 79:
                break
            before += 1
        a = ray[k-before, i]
        adjust = float(np.arccos(np.clip(normal[k]@a/max(1., norm(a)), -1, 1))*180/np.pi)
        run = (people[k]-people[k-3])*(20/3)
        f = abs(ball[k:k+horizon+1, 1])
        edge = int(f.argmax())
        # Measured turn toward and away from the same flank, not just proximity.
        wall = (0 < edge <= 5 and f[0] > 284 and f[edge] >= 368 and f[edge]-f[0] > 7
                and f[-1] < 300 and gain > 55)
        ret = (wall and d[k+edge+1:k+horizon+1, i].min(initial=1e3) <= 68)
        space, lead = False, False
        for h in range(5, horizon+1):
            target = ball[k+h]
            gap = norm(people[k]-target)
            if (dx[h] <= 103 or abs(target[0]) > 758 or abs(target[1]) > 354
                    or gap.min() < 77 or opp[k+h] < 82):
                continue
            space = True
            for m in mates:
                to = target-people[k, m]
                if (gap[m] < min(225, gap[rivals].min()+35) and norm(run[m]) > 48
                        and to@run[m] > .48*gap[m]*norm(run[m])):
                    lead = True
        good = gain > 90 and before >= 4
        flags = dict(space=space, lead=lead, turn=good and adjust >= 23, lift=wall,
                     carry=False, cut=False, prepared=good)
        flags["return"] = ret
        yield int(k), i, dict(action="release", dx=round(gain), setup=before, angle=round(adjust),
                              pressure=round(float(opp[k])), flight=horizon,
                              impulse=round(float(impulse[k])), **flags)
    # Continuous possession windows without a kick label. The change in the
    # direction of travel is a separate signal from a wall bounce.
    for i in range(6):
        s = 1-2*(i//3)
        opp_d = d[:, 3-3*(i//3):6-3*(i//3)].min(1)
        close = (d[:, i] < 72) & (opp_d > 83) & (norm(v) < 347) & obs[:, i]
        for a, b in streaks(close):
            if b-a < 9 or a < 4 or b+3 >= n:
                continue
            k = (a+b)//2
            if k < 8 or k+12 >= n:
                continue
            before = ball[k]-ball[a]
            after = ball[b-1]-ball[k]
            gain = (ball[b-1, 0]-ball[a, 0])*s
            turn = float(np.arccos(np.clip(before@after/max(1, norm(before)*norm(after)), -1, 1))*180/np.pi)
            cut = turn > 34 and min(norm(before), norm(after)) > 21 and gain > 9
            if gain > 45 or cut:
                flags = dict.fromkeys(KINDS, False)
                flags.update(carry=True, cut=cut)
                yield int(k), i, dict(action="control", dx=round(float(gain)), setup=int(k-a),
                                      angle=round(turn), pressure=round(float(opp_d[k])),
                                      flight=int(b-k), impulse=0, **flags)


def main(out):
    out.mkdir(exist_ok=True, parents=True)
    raw = read_train()
    meta, windows = [], []
    frames = 0
    for match, half, ts, xy, obs in clips(raw):
        frames += len(xy)
        for k, i, e in extract(xy, obs):
            # Store a bounded window, replicated only on the left. No unseen
            # member of the test set is needed to reproduce this bank.
            ids = np.clip(np.arange(k-20, k+17), 0, len(xy)-1)
            windows.append(xy[ids])
            meta.append(dict(id=len(meta), match=match, half=half, time=round(float(ts[k]), 3),
                             slot=i, past=min(k, 20), future=min(len(xy)-k-1, 16),
                             **{a: bool(v) if a in KINDS else v for a, v in e.items()}))
    summary = dict(source=SOURCE.name, sha256=hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
                   inputFrames=len(raw), usableFrames=frames, matches=len(set(m["match"] for m in meta)),
                   episodes=len(meta), actions=Counter(m["action"] for m in meta),
                   categories={key: sum(m[key] for m in meta) for key in KINDS})
    save_csv(out/"episodes.csv", meta)
    np.stack(windows).astype("<f4").tofile(out/"human.f32")
    (out/"human-rows.json").write_text(json.dumps(meta), encoding="utf-8")
    (out/"human.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(summary)
    for key in KINDS:
        best = sorted([m for m in meta if m[key]], key=lambda e: -e["dx"]-e["setup"]*5-e["angle"]*.25)[:3]
        print(key, [(e["id"], e["match"], e["time"], e["dx"], e["setup"]) for e in best])


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path, default=WORK/"reference")
    main(**vars(cli.parse_args()))
