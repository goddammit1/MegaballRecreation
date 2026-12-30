"""Combine trained F1 heads, configuration and reproducibility information."""
import argparse
import hashlib
import json
from pathlib import Path
from audit import ROOT, WORK

H1 = ROOT/"prototype/js/h1/H1.json"
CONFIG_MEDIUM = {
    # v7_plus (medium freestyle tier)
    "effects": [1.45, -1.7, -.93, -1.5, -.87, 2.25, 6.0, .75, 2.0, 1.4, -4.2, 3.5],
    "style": .6, "intent": 4.7, "urgency": .11, "cost": .042,
    "memory": .25, "temperature": .97, "interval": 3, "anchor": .92, "crowd": .58,
    "support": .78, "pin": .92, "wall": 2.9, "guide": 6.0, "opening": 2.0, "escape": .9
}
CONFIG = {
    # gen_54 (hard+ maximum freestyle tier)
    "effects": [1.45, -1.7, -.93, -1.5, -.87, 2.25, 6.0, .75, 2.0, 1.4, -5.2, 5.8],
    "style": .6, "intent": 4.7, "urgency": .11, "cost": .042,
    "memory": .25, "temperature": .72, "interval": 3, "anchor": .92, "crowd": .58,
    "support": .78, "pin": .92, "wall": 3.1, "guide": 6.0, "opening": 2.5, "escape": .9,
    "defense": 1.15, "defSprint": 0.0, "defTemp": 0.33, "offBall": 0.50
}


def combine(fit, target, config):
    def read(name):
        return json.loads((fit/f"{name}.json").read_bytes())

    obj = {"schema": "h1-freestyle-1", "base": hashlib.sha256(H1.read_bytes()).hexdigest(),
           "config": config, "motion": read("motion"), "value": read("value")}
    if config.get("support"):
        obj["support"] = read("support")
    if config.get("wall"):
        obj["wall"] = read("wall")
    if config.get("defense") and (fit/"defense.json").exists():
        obj["defense"] = read("defense")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(json.dumps(obj, separators=(",", ":"), allow_nan=False).encode())
    print(target.name, len(target.read_bytes()), hashlib.sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--fit", type=Path, default=WORK/"fit")
    cli.add_argument("--out", type=Path, default=WORK/"F1.json")
    cli.add_argument("--config", type=Path)
    p = cli.parse_args()
    combine(p.fit, p.out, json.loads(p.config.read_bytes()) if p.config else CONFIG)
