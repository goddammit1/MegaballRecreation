"""Scan the ball independently of the yellow player outline. Run from repository root."""

import cv2 as c, numpy as np, pandas as pd, sys
from pathlib import Path

c.setNumThreads(1)


def video(s):
    return c.VideoCapture(
        str(next(Path("references/video").glob(s + "*.mp4"))),
        c.CAP_FFMPEG,
        [c.CAP_PROP_N_THREADS, 2],
    )


def camera(a, h):
    m = c.inRange(a[::3, ::3], (204, 221, 204), (255, 255, 255))
    x = np.where(m[:, 260:380].sum(0) > 175 * 255)[0]
    y = np.where(m.sum(1) > 335 * 255)[0]
    t = y[y < 90]
    b = y[y > 260]
    return (
        780 + 3 * np.median(x) if len(x) else np.nan,
        3 * np.median(t) + h if len(t) else 3 * np.median(b) - h if len(b) else np.nan,
    )


def scan(s, start, end):
    ref = s == "Y"
    cap = video(s)
    f, x, y = (9252, 1586, 804) if ref else (10512, 745, 515)
    v = cap if ref else video("g")
    v.set(1, f)
    a = v.read()[1]
    tpl = c.cvtColor(a[y - 13 : y + 14, x - 13 : x + 14], c.COLOR_BGR2GRAY)
    cap.set(1, start)
    bars = pd.read_csv("data/pov_bars.csv")
    bars = bars[bars.source.str.startswith(s)].copy()
    bars.y += np.where(bars.bar == "red", 44, 39)
    pos = (
        bars.groupby("frame")[["x", "y"]]
        .mean()
        .reindex(range(start, end))
        .interpolate(limit=12)
        .values
    )
    prev = None
    with open(f"data/power_{s}{start}.csv", "w") as file:
        print("f,x,y,q,cx,cy,px,py,gold", file=file)
        for i in range(start, end):
            if not cap.grab():
                break
            if ref and i % 2:
                continue
            px, py = pos[i - start]
            if not ref and np.isnan(px):
                prev = None
                continue
            ok, a = cap.retrieve()
            if prev:
                x, y = prev
                r = 65 if ref else 82
            elif ref:
                if i % 6:
                    continue
                small = c.cvtColor(a[::3, ::3], c.COLOR_BGR2GRAY)
                _, q, _, (x, y) = c.minMaxLoc(
                    c.matchTemplate(small, tpl[::3, ::3], c.TM_CCOEFF_NORMED)
                )
                x = x * 3 + 13
                y = y * 3 + 13
                r = 20
            else:
                x, y = int(px), int(py)
                r = 135
            l = max(0, x - r)
            t = max(0, y - r)
            patch = a[t : y + r, l : x + r]
            if min(patch.shape[:2]) < 27:
                prev = None
                continue
            _, q, _, (u, v) = c.minMaxLoc(
                c.matchTemplate(
                    c.cvtColor(patch, c.COLOR_BGR2GRAY), tpl, c.TM_CCOEFF_NORMED
                )
            )
            x = l + u + 13
            y = t + v + 13
            if q < (0.76 if ref and start == 8280 else 0.55):
                prev = None
                continue
            prev = x, y
            cx, cy = camera(a, 405.25 if ref else 415.25)
            p = a[max(0, y - 48) : y + 49, max(0, x - 48) : x + 49]
            gold = c.countNonZero(
                c.inRange(
                    c.cvtColor(p, c.COLOR_BGR2HSV), (15, 115, 180), (36, 255, 255)
                )
            )
            print(i, x, y, round(q, 3), cx, cy, px, py, gold, sep=",", file=file)


if __name__ == "__main__":
    scan(sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
