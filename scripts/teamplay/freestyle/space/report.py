"""Paired 3v3 evaluation. A seed is a block: keep both sides together."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from audit import Match, ROOT, WORK, save_csv, summarize

RELEASE = ROOT/"prototype/js/freestyle/space"
PAIRS = ("H1-H1", "F1-H1", "H1-F1", "F1-F1", "H1-hard", "hard-H1", "F1-hard", "hard-F1")
KEYS = """kicks single simultaneous solo quickFree pressure backward regress deflect weak blocked
back progress space cleanSpace lead cleanLead prepared adjust preparedSpace lift gather highReturn wallFollow
mean_flight mean_dx35 carry waitDuel contestSec cornerSec pinSec jamSec hesitationSec longestPin
quickRepeat width depth clusteredSec cover shotHome goals against""".split()


def read_match(path, weights_sha):
    m = Match(path)
    meta = m.meta
    pair = "-".join(meta["tags"])
    if (path.stem != pair+"-"+str(meta["seed"]) or len(m.ball) != 7200 or
            meta["formation"] != "defender" or pair not in PAIRS or
            meta.get("variant") != (weights_sha if "F1" in pair else None) or
            meta["sources"] != [a for t in meta["tags"] for a in [t]*3]):
        raise ValueError(f"Wrong scenario: {path.name}")
    events = list(m.events())
    by_side = []
    for side in range(2):
        group = [e for e in events if e["side"] == side]
        stats = summarize(group) | m.shape(side)
        # Exclude every rebound between the kick and first body (or cutoff),
        # not just the steep banks classified as lifts.
        clean = [e for e in group if not m.wall[e["k"]+1:e["k"]+e["frames"]+1].any()]
        stats["cleanSpace"] = sum(e["space"] for e in clean)
        stats["cleanLead"] = sum(e["lead"] for e in clean)
        stats["preparedSpace"] = sum(e["space"] and e["prepared"] for e in group)
        if stats["goals"] != meta["score"][["blue", "red"][side]]:
            raise ValueError("Mismatch between score and physics")
        by_side.append([stats[k] for k in KEYS])
    return meta, np.array(by_side, dtype=float)


def paired(folder, start, count, weights):
    weights_sha = hashlib.sha256(weights.read_bytes()).hexdigest()
    scenarios = {}
    evidence, raw = [], []
    versions = set()
    for pair in PAIRS:
        rows = []
        for seed in range(start, start+count):
            path = folder / f"{pair}-{seed}.bin"
            meta, obs = read_match(path, weights_sha)
            versions.add((meta["base"], meta["gameplay"]))
            evidence.append(meta["sha"])
            rows.append(obs)
            for i, side in enumerate(obs):
                raw.append(dict(seed=seed, pair=pair, side=i, **dict(zip(KEYS, side))))
        scenarios[pair] = np.stack(rows)
        print(pair, count, "ok", flush=True)
    if len(versions) != 1 or len(evidence) != len(set(evidence)):
        raise ValueError("Mixed versions or duplicate match")
    base, gameplay = versions.pop()
    if base != json.loads(weights.read_bytes())["base"]:
        raise ValueError("Wrong baseline")
    save_csv(folder/"per-team.csv", raw)

    def versus(tag, opponent):
        return (scenarios[tag+"-"+opponent][:, 0] + scenarios[opponent+"-"+tag][:, 1]) / 2

    rng = np.random.default_rng(94511)
    idx = rng.integers(0, count, size=(10000, count))
    # Resampling paired differences per start also preserves correlations
    # between the two team rows from a mirror game.
    blocks = {}
    for name, old, new in [
        ("H1", versus("H1", "H1"), versus("F1", "H1")),
        ("hard", versus("H1", "hard"), versus("F1", "hard")),
        ("mirror", versus("H1", "H1"), versus("F1", "F1")),
    ]:
        blocks[name] = {}
        for j, key in enumerate(KEYS):
            delta = new[:, j] - old[:, j]
            lo, hi = np.quantile(delta[idx].mean(1), [.025, .975])
            stats = [old[:, j].mean(), new[:, j].mean(), delta.mean(), lo, hi]
            blocks[name][key] = dict(zip(("H1", "F1", "difference", "lo", "hi"),
                                         (round(float(x), 3) for x in stats)))
    return dict(firstSeed=start, count=count, matches=count*len(PAIRS), pairs=PAIRS,
                seconds=120, weights=weights_sha, base=base, gameplay=gameplay,
                fingerprint=hashlib.sha256("".join(evidence).encode()).hexdigest(), groups=blocks)


def manual(folder, weights_sha):
    report = []
    for path in sorted(folder.glob("*.json")):
        record = json.loads(path.read_bytes())
        m = Match(WORK/"manual"/(path.stem+".bin"))
        events = [e for e in m.events() if e["source"] != "human"]
        cases = {(c["k"], c["i"]): c for c in record["cases"]}
        if (record["weights"] != weights_sha or record["record"] != m.meta["replaySha"]
                or len(cases) != sum(e["single"] for e in events)):
            raise ValueError("Mismatched branches")
        group = {}
        for key in ("single", "quickFree", "back", "regress", "weak"):
            rows = [e for e in events if e[key]]
            declined = []
            for e in rows:
                c = cases[e["k"], e["i"]]
                if [0, e["i"]] not in c["kicks"]:
                    declined.append(c)
            group[key] = dict(original=len(rows), withheld=len(declined),
                              laterKick=sum(any(i == c["i"] for t, i in c["kicks"]) for c in declined))
        report.append(dict(source=path.name, legacy=record["legacy"], teams=m.meta["tags"],
                           sha=record["record"], hits=len(events), decisions=group))
    if len(report) != 3:
        raise ValueError("Expected three manual recordings")
    return report


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--folder", type=Path, default=WORK/"space/eval")
    cli.add_argument("--branches", type=Path, default=WORK/"space/branches")
    cli.add_argument("--weights", type=Path, default=RELEASE/"weights.json")
    cli.add_argument("--out", type=Path, default=HERE/"evaluation.json")
    cli.add_argument("--start", type=int, default=8475001)
    cli.add_argument("--count", type=int, default=48)
    opts = cli.parse_args()
    result = paired(opts.folder, opts.start, opts.count, opts.weights)
    result["replayTests"] = manual(opts.branches, result["weights"])
    opts.out.write_text(json.dumps(result, indent=2, allow_nan=False)+"\n", encoding="utf-8", newline="\n")
    print(opts.out)
