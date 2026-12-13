"""Rebuild short replay fixtures from the LFS recording and tracked camera."""
import json
import subprocess
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.ndimage import map_coordinates
from scipy.optimize import least_squares

ROOT = Path(__file__).resolve().parents[1]
VIDEO = ROOT / 'references/video/Yn3ZQafecNY.mp4'
TRACKS = pd.read_csv(ROOT / 'data/megaball_replay_tracks.csv')
ANGLES = np.linspace(0, 2 * np.pi, 180, endpoint=False)
RAYS = np.array([np.cos(ANGLES), np.sin(ANGLES)])
# First source frame includes the lead-in used to estimate incoming velocity.
CASES = [
    ('Два соперника у мяча', 9136, 9148, 9169, []),
    ('Отскок от правого борта', 11858, 11874, 11903, []),
    ('Удар, верхний борт и контакт', 11908, 11914, 11955, [[11915, 0]]),
    ('Давление игрока на игрока', 3280, 3288, 3470, []),
]


def fit(image, xy, blue):
    """Locate the outside of the team ring, rejecting occluded arcs."""
    x, y = np.rint(xy).astype(int)
    roi = image[y-55:y+56, x-55:x+56].astype(float)
    if roi.shape[:2] != (111, 111):
        return xy
    contrast = roi[:, :, 2 if blue else 0] - roi[:, :, 0 if blue else 2]
    p = np.array([55, 55])
    for width in [10, 5, 4]:
        radius = np.arange(35-width, 36+width, .5)
        points = p[:, None, None] + radius[None, :, None] * RAYS[:, None, :]
        values = map_coordinates(contrast, points[::-1], order=1)
        edge = values[:-4] - values[4:]
        keep = edge.max(0) > 75
        if keep.sum() < 55:
            return xy
        outer = radius[edge.argmax(0)[keep]] + 1
        samples = p[:, None] + outer * RAYS[:, keep]
        z = least_squares(lambda v: np.linalg.norm(samples-v[:2, None], axis=0)-v[2],
                          [*p, 35.5], loss='soft_l1', f_scale=.6).x
        p = z[:2]
    result = p + [x-55, y-55]
    return result if 33 < z[2] < 38 and np.linalg.norm(result-xy) < 10 else xy


def extract(title, first, start, end, kicks):
    rows = TRACKS[TRACKS.frame.between(first, end)]
    cmd = ['ffmpeg', '-loglevel', 'error', '-ss', str(first/60), '-i', str(VIDEO),
           '-frames:v', str(len(rows)), '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    frames = []
    with subprocess.Popen(cmd, stdout=subprocess.PIPE) as proc:
        for _, row in rows.iterrows():
            image = np.frombuffer(proc.stdout.read(1920*1080*3), np.uint8).reshape(1080, 1920, 3)
            origin = [row.camera_x, row.camera_y]
            centers = row.iloc[5:17].to_numpy().reshape(6, 2)
            players = [fit(image, xy+origin, j >= 3)-origin for j, xy in enumerate(centers)]
            frames.append([int(row.frame), int(row.tick), row.ball_x, row.ball_y,
                           *np.round(np.ravel(players), 3)])
        if proc.wait():
            raise RuntimeError('ffmpeg failed')
    return dict(title=title, pair=first == 3280, start=start, kicks=kicks, frames=frames)


if __name__ == '__main__':
    cases = [extract(*args) for args in CASES]
    out = ROOT / 'prototype/reference.json'
    out.write_text('[\n' + ',\n'.join(json.dumps(case, ensure_ascii=False).replace('], [', '],\n[')
                                     for case in cases) + '\n]\n', encoding='utf8')
