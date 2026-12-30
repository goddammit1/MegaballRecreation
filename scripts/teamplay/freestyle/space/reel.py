"""Make a local review reel from actual test frames, original clips and one controlled branch."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from audit import Match, WORK
from gallery import RELEASE, clock, pack, recorded, reference

MODEL = RELEASE/"space"
MANUAL = WORK/"manual/megaball-manual-2026-12-29T14-56-53-183Z.bin"


def comparison(folder, k, title, note, alternative):
    m = Match(MANUAL)
    data = json.loads((folder/(MANUAL.stem+".json")).read_bytes())
    if data["record"] != m.meta["replaySha"] or data["weights"] != hashlib.sha256((MODEL/"weights.json").read_bytes()).hexdigest():
        raise ValueError("Wrong source for comparison")
    branch = next(r for r in data["cases"] if r["k"] == k)
    start, n, actor = k-45, len(branch["frames"])-1, branch["i"]
    stop = k+n
    if start < m.starts[k] or stop > len(m.ball) or np.any(m.tick[start+1:stop] == 1):
        raise ValueError("Cut crosses a restart")
    xy = np.concatenate((m.p[start:stop, :, :2].reshape(-1, 12), m.ball[start:stop, :2]), axis=1)
    if not np.allclose(xy[44], branch["frames"][0], atol=.06):
        raise ValueError("Branch has a different starting pose")
    original_hits = np.flatnonzero(m.kick[start:stop] & (1 << actor)).tolist()
    hits = [t+45 for t, i in branch["kicks"] if i == actor]
    if not hits or hits[0] <= 45 or 45 not in original_hits:
        raise ValueError("Expected an alternative release")
    scene = pack(title, note, "Ваша запись · H1 · "+clock(k/60),
                 actor, 60, 45, xy, activeFrame=k, hits=original_hits)
    shifted = np.concatenate((xy[:45], np.asarray(branch["frames"][1:])))
    scene["other"] = pack(title, alternative, "Эксперимент · F1 · "+clock(k/60),
                          actor, 60, hits[0], shifted, activeFrame=k,
                          hits=[t for t in original_hits if t<45]+hits)
    return scene


def make(simulations, branches, cuts):
    choices = json.loads(cuts.read_bytes())
    sim = [recorded(simulations/(name+".bin"), *details, weights=MODEL/"weights.json")
           for name, *details in choices["games"]]
    clips = [
        sim[0],
        recorded(MANUAL, 5033, 0, "highReturn", "Подъём и второй удар",
                 "Синий подбивает мяч в верхний борт и уходит за отскоком к центру. Через полсекунды он бьёт снова.", "Ваша запись"),
        sim[1],
        reference(920, "Пас в свободную зону",
                  "Синий ведёт мяч вниз и направляет его по диагонали вверх, в сторону открывающегося партнёра."),
        comparison(branches, *choices["comparisons"][0]),
        sim[2],
        reference(1110, "Игра на себя",
                  "После отскока от нижнего борта красный разворачивается и бежит за мячом к центру."),
        *[comparison(branches, *choice) for choice in choices["comparisons"][1:]],
        *sim[3:],
    ]
    target = MODEL/"gallery.json"
    target.write_bytes(json.dumps(clips, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
    print(len(clips), target.name, target.stat().st_size)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--simulations", type=Path, default=WORK/"space/eval")
    cli.add_argument("--branches", type=Path, default=WORK/"space/branches")
    cli.add_argument("--cuts", type=Path, default=HERE/"cuts.json")
    make(**vars(cli.parse_args()))
