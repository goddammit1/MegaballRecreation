"""Cut short, silent position replays for the local F1 practice page."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np

from audit import Match, ROOT, WORK

RELEASE = ROOT/"prototype/js/freestyle"
# (time series, zero-based active frame, actor, criterion, title, caption)
PLAYS = [
    ("F1-F1-8243013", 2994, 0, "lead",
     "На ход через борт", "Синий ведёт мяч вдоль верхней линии. Отскок выводит мяч перед партнёром, который продолжает атаку."),
    ("H1-F1-8243014", 5271, 3, "adjust",
     "Подготовка диагонали", "Красный меняет угол у мяча. Вместо удара в ближайшего синего он играет вперёд и вниз, на ход партнёру."),
    ("F1-F1-8243016", 834, 0, "space",
     "Выход из обороны", "От своих ворот синий направляет мяч поперёк движения соперника. Напарник смещается вниз в свободную зону."),
]


def clock(t):
    return f"{int(t)//60:02d}:{int(t)%60:02d}"


def pack(title, note, source, actor, hz, hit, xy, **meta):
    if xy.shape[1:] != (14,) or not np.isfinite(xy).all() or not (0 <= hit < len(xy)):
        raise ValueError(f"Bad frames in {source}")
    return dict(title=title, note=note, source=source, actor=actor, hz=hz, hit=hit,
                frames=np.rint(xy).astype(int).tolist(), **meta)


def recorded(path, k, actor, expected, title, note, source=None, weights=None):
    m = Match(path)
    event = next(e for e in m.events() if e["k"] == k and e["i"] == actor)
    if not event[expected]:
        raise ValueError(f"Expected {expected} for {path.name} at {k}")
    manual = source is not None
    if not manual:
        checkpoint = weights or RELEASE/"weights.json"
        if event["source"] != "F1" or m.meta["variant"] != hashlib.sha256(checkpoint.read_bytes()).hexdigest():
            raise ValueError(f"Wrong model in {path.name}")
        source = "F1 · " + ("Синие" if actor < 3 else "Красные")
    begin = max(k-64, int(m.starts[k]))
    end = int(min(k+84, m.end[m.end.searchsorted(k, "right")]))
    xy = np.concatenate((m.p[begin:end, :, :2].reshape(-1, 12), m.ball[begin:end, :2]), axis=1)
    hits = np.flatnonzero(m.kick[begin:end] & (1 << actor)).tolist()
    meta = dict(activeFrame=k, hits=hits)
    if not manual:
        meta.update(seed=m.meta["seed"], pairing=m.meta["tags"])
    return pack(title, note, source+" · "+clock(k/60), actor, 60, k-begin, xy, **meta)


def reference(episode, title, note):
    root = WORK/"reference"
    track = np.fromfile(root/"human.f32", "<f4").reshape(-1, 37, 14)
    row = json.loads((root/"human-rows.json").read_bytes())[episode]
    xy = track[episode, 20-row["past"]:21+row["future"]]
    return pack(title, note, "Референс · "+clock(row["time"]), row["slot"], 20, row["past"], xy,
                reference=row["match"], second=row["time"], hits=[])


def gallery(simulations):
    sim = [recorded(simulations/(name+".bin"), *details) for name, *details in PLAYS]
    match = WORK/"manual/megaball-manual-2026-12-29T14-56-53-183Z.bin"
    clips = [
        sim[0],
        recorded(match, 5033, 0, "highReturn", "Подъём и второй удар",
                 "Игрок за синих подбивает мяч в верхний борт, уходит за отскоком к центру и через полсекунды бьёт снова.", "Ваша запись"),
        reference(1110, "Игра на себя", "После отскока от нижнего борта красный разворачивается и бежит за мячом к центру."),
        sim[1],
        reference(920, "Пас в свободную зону", "Синий увлекает соперника вниз и направляет мяч по диагонали вверх, в сторону открывающегося партнёра."),
        sim[2],
        recorded(match, 4783, 4, "back", "Когда партнёр закрывает путь",
                 "В исходном матче H1 красный бьёт сразу. Мяч задевает бегущего перед ним партнёра и меняет направление.", "H1 · Ваша запись"),
        *sim[3:],
    ]
    target = RELEASE/"gallery.json"
    target.write_bytes(json.dumps(clips, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode())
    print(target.name, len(clips), target.stat().st_size)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--simulations", type=Path, default=WORK/"final")
    gallery(**vars(cli.parse_args()))
