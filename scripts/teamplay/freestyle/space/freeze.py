"""Export just the four Space heads. No match/score optimizer is loaded."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from audit import ROOT, WORK
from export import combine

LAB = WORK/"space"
MODEL = ROOT/"prototype/js/freestyle/space"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_bytes())


def describe(fit, checkpoint, wall_labels):
    meta = read(WORK/"reference/human.json")
    heads = {}
    for kind in ("motion", "support", "value", "wall"):
        r = read(fit/(kind+"-fit.json"))
        heads[kind] = dict(seed=r["seed"], train=r["train"], dev=r["dev"],
                           steps=r["curve"][-1]["step"], chosen=r["checkpoint"],
                           start=r["curve"][0], sha=sha(fit/(kind+".json")))
        for key in ["matches", "humanEpisodes", "validationMatches", "states", "devConstantRmse"]:
            if key in r:
                heads[kind][key] = r[key]
    labels = read(LAB/"labels/sources.json")
    wall = read(wall_labels/"sources.json")
    sources = []
    for folder in ("train", "train2", "train4"):
        # Match the case-sensitive JavaScript list order even on Windows.
        for path in sorted((WORK/folder).glob("*.bin"), key=lambda p:p.name):
            with path.open("rb") as f:
                info = json.loads(f.readline())
            sources.append((folder, path.name, info["sha"]))
    if (len(labels) != len(wall) or len(labels) != len(sources) or
            any(r["sha"] != s[2] or r["seed"] != w["seed"] or r["tags"] != w["tags"]
                for r, w, s in zip(labels, wall, sources))):
        raise ValueError("Mixed training sources")
    ids = {e["seed"] for e in labels}
    dev = sorted(seed for seed in ids if seed % 10 == 4)
    if len(ids) == len(dev) or not dev:
        raise ValueError("Invalid training split")
    return dict(base=read(checkpoint)["base"], weights=sha(checkpoint),
                gameplay=sha(ROOT/"prototype/js/gameplay.js"), reference=meta,
                heads=heads, matches=len(labels), valueLabels=sum(r["count"] for r in labels),
                wallLabels=sum(r["count"] for r in wall), holdoutSeeds=dev,
                trainingTracesSha=hashlib.sha256(json.dumps(sources).encode()).hexdigest(),
                bootstrap=read_capture_variant(), config=read(checkpoint)["config"])


def read_capture_variant():
    variants = set()
    for path in (WORK/"train4").glob("*.bin"):
        with path.open("rb") as file:
            variants.add(json.loads(file.readline())["variant"])
    if len(variants) != 1:
        raise ValueError("Need one data-collection checkpoint")
    return variants.pop()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--fit", type=Path, default=LAB/"fit")
    cli.add_argument("--wall-labels", type=Path, default=WORK/"wall5-labels")
    cli.add_argument("--out", type=Path, default=LAB/"rebuild.json")
    cli.add_argument("--training", type=Path, default=LAB/"rebuild-training.json")
    args = cli.parse_args()
    config = read(HERE/"config.json")
    if config.get("defense") or min(config["wall"], config["support"]) <= 0:
        raise ValueError("Not a four-head Space configuration")
    combine(args.fit, args.out, config)
    proof = describe(args.fit, args.out, args.wall_labels)
    args.training.write_text(json.dumps(proof, indent=2, allow_nan=False)+"\n", encoding="utf-8", newline="\n")
