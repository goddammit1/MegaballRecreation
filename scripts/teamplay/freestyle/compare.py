"""Paired comparisons on the same starts. All counts are per team per game."""
import argparse
import csv
from collections import defaultdict

import numpy as np

from audit import WORK


KEYS = """kicks simultaneous solo quickFree pressure backward regress weak blocked back progress
space lead prepared adjust lift gather mean_flight carry contestSec cornerSec pinSec longestPin
width depth cover ahead shotHome goals against""".split()


def read(path):
    with (path/"stats.csv").open(encoding="utf-8") as f:
        return [{k: (s if k in {"match", "tag", "rival"} else float(s)) for k, s in row.items()}
                for row in csv.DictReader(f)]


def comparison(folders, keys=KEYS, include=False):
    print("dir      ours vs n ", " ".join(k[:5].rjust(5) for k in keys))
    for folder in folders:
        groups = defaultdict(list)
        for row in read(WORK/folder):
            if include or row["tag"] == "F1" or "F1" not in (row["tag"], row["rival"]):
                groups[row["tag"],row["rival"]].append(row)
        for (tag, rival), rows in sorted(groups.items()):
            print(folder[:8].ljust(8), tag.ljust(4), rival.ljust(4), len(rows),
                  " ".join(f"{np.mean([r.get(k, np.nan) for r in rows]):5.1f}" for k in keys))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("folders", nargs="+")
    cli.add_argument("--keys", nargs="+", default=KEYS)
    cli.add_argument("--include", action="store_true")
    comparison(**vars(cli.parse_args()))
