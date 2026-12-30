"""Compare visible setup geometry only, using the same 20 Hz detector on both sources."""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from audit import Match, WORK
from references import clips, extract, read_train


def releases(xy, obs):
    # A full 600 ms of history and future is needed to avoid censoring the
    # preparation at cuts in the source video. The detector also excludes
    # ambiguous contacts, incl. those immediately contested by two players.
    for k, i, e in extract(xy, obs):
        if k >= 12 and e["action"] == "release":
            yield (i//3, e["setup"]*50, e["angle"], e["pressure"])


def describe(items):
    def stats(x):
        if not len(x):
            return {"n": 0}
        def aggregate(column):
            x0 = x[:, column]
            z = [x0.mean(), *np.quantile(x0, [.25, .5, .75])]
            return {k: round(float(v), 2) for k, v in zip(("mean", "q25", "median", "q75"), z)}
        return dict(n=len(x), timeWithin80pxMs=aggregate(1), angleDeg=aggregate(2), rivalPx=aggregate(3))
    rows = np.asarray(items).reshape(-1, 4)
    return dict(all=stats(rows), pressure=stats(rows[rows[:,3] < 120]),
                open=stats(rows[rows[:,3] >= 120]),
                open120to200=stats(rows[(rows[:,3] >= 120) & (rows[:,3] < 200)]),
                open200plus=stats(rows[rows[:,3] >= 200]))


def main(folder, out):
    fit = json.loads((HERE/"training.json").read_bytes())
    proof = json.loads((HERE/"evaluation.json").read_bytes())
    ids = set(fit["heads"]["motion"]["validationMatches"])
    if ids != set(fit["heads"]["support"]["validationMatches"]):
        raise ValueError("Mixed reference splits")
    reference = []
    matches = set()
    for match, _, _, xy, obs in clips(read_train()):
        if match in ids:
            matches.add(match)
            reference.extend(releases(xy, obs))
    if matches != ids:
        raise ValueError("Missing validation reference")
    # Use the same lattice as the 20 Hz match observations. Never cross
    # a restart. Keep all eligible windows, including unsuccessful actions.
    sims = {k: [] for k in ("H1", "F1", "F1Mirror")}
    for seed in range(proof["firstSeed"], proof["firstSeed"]+proof["count"]):
        for pair in ("H1-H1", "F1-H1", "H1-F1", "F1-F1"):
            m = Match(folder/f"{pair}-{seed}.bin")
            if (m.meta["seed"] != seed or "-".join(m.meta["tags"]) != pair or
                    m.meta["base"] != proof["base"] or m.meta["gameplay"] != proof["gameplay"] or
                    m.meta.get("variant") != (proof["weights"] if "F1" in pair else None)):
                raise ValueError("Unexpected capture")
            xy = np.concatenate((m.p[:, :, :2], m.ball[:, None, :2]), axis=1)
            for start, end in zip(np.r_[0, m.end[:-1]], m.end):
                xy20 = xy[start+2:end:3]
                if len(xy20) < 25:
                    continue
                rows = releases(xy20, np.ones(xy20.shape[:2], dtype=bool))
                if pair == "H1-H1":
                    sims["H1"].extend(rows)
                elif pair == "F1-F1":
                    sims["F1Mirror"].extend(rows)
                else:
                    sims["F1"].extend(row for row in rows if m.meta["tags"][row[0]] == "F1")
    result = dict(referenceMatches=sorted(ids), weights=proof["weights"], hz=20,
                  description="Setup in ms within 80 px before a detected isolated impulse. Cap 600 ms.",
                  groups={k: describe(v) for k, v in {"reference": reference, **sims}.items()})
    out.write_text(json.dumps(result, indent=2, allow_nan=False)+"\n", encoding="utf-8", newline="\n")
    for group, values in result["groups"].items():
        print(group, values["open"])


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--folder", type=Path, default=WORK/"space/eval")
    cli.add_argument("--out", type=Path, default=HERE/"style.json")
    main(**vars(cli.parse_args()))
