import pandas as pd, numpy as np, glob
from scipy.signal import find_peaks

norm = np.linalg.norm
bars = pd.read_csv("data/pov_bars.csv")


def read(s):
    d = (
        pd.concat([pd.read_csv(p) for p in glob.glob("data/power_" + s + "*.csv")])
        .sort_values("q")
        .drop_duplicates("f", keep="last")
        .sort_values("f")
        .set_index("f")
    )
    step = 2 if s == "Y" else 1
    d = d.reindex(np.arange(int(d.index.min()), int(d.index.max()) + 1, step))
    for c in ["cx", "cy"]:
        d[c] = d[c].interpolate(limit=3)
    return d


def fit(p, f, h, hz, k=1.33):
    a = p[f - h : f + h + 1]
    dt = np.arange(-h, h + 1)
    m = np.isfinite(a).all(1)
    if len(a) != len(dt) or min(m[:h].sum(), m[-h:].sum()) < h * 0.65:
        return [np.nan] * 6
    best = 1e8
    for t in np.arange(-1.5, 1.51, 0.25):
        x = -np.expm1(-k * (dt[m] - t) / hz) / k
        X = np.stack([np.ones(len(x)), x, x.clip(0)], 1)
        b = np.linalg.lstsq(X, a[m], rcond=None)[0]
        e = np.sqrt(np.mean(norm(a[m] - X @ b, axis=1) ** 2))
        if e < best:
            best = e
            res = [
                e,
                t,
                norm(b[2]),
                norm(b[1]),
                norm(b[1] + b[2]),
                np.arctan2(*b[2, ::-1]),
            ]
    return res


def scan(s):
    ref = s == "Y"
    w, hz = (1629.5, 30) if ref else (1669.5, 25)
    d = read(s)
    p = (d[["x", "y"]].values - d[["cx", "cy"]].values) / w
    r = d[["x", "y"]].values - d[["px", "py"]].values
    red = (
        bars[(bars.source.str.startswith(s)) & (bars.bar == "red")]
        .set_index("frame")
        .px
    )
    # coarse second differences, 120 or 133 ms
    a = 4 if ref else 3
    z = norm(np.roll(p, a, 0) + np.roll(p, -a, 0) - 2 * p, axis=1) * hz / a
    for j in find_peaks(np.nan_to_num(z), height=0.13, distance=5)[0]:
        if j < 9 or j + 9 >= len(p):
            continue
        f = d.index[j]
        if not ref and np.nanmin(norm(r[j - 2 : j + 2], axis=1)) > 77:
            continue
        e, t, J, vi, vo, ang = fit(p, j, 5, hz)
        if not J > 0.15 or e * w > 10:
            continue
        i = j + round(t)
        v = r[i]
        dist = norm(v) * 1629.5 / w
        theta = np.degrees(
            np.arccos(np.clip(v @ [np.cos(ang), np.sin(ang)] / norm(v), -1, 1))
        )
        if not ref and (dist > 83 or theta > 50):
            continue
        gold = d.gold.iloc[i + 2 : i + 9].median()
        peak = red.loc[f - 10 : f + 1].max() if not ref else 0
        g = "R" if ref else ("C" if s == "g" else "AB"[int(f > 5000)])
        yield [
            g,
            f,
            peak if peak > 0 else 0,
            dist,
            theta,
            gold,
            e * w,
            vi,
            vo,
            *[fit(p, j, h, hz)[2] for h in (4, 5, 6, 7, 8)],
        ]


if __name__ == "__main__":
    df = pd.DataFrame(
        [v for s in "1gY" for v in scan(s)],
        columns="g f peak dist angle gold err vi vo j4 j5 j6 j7 j8".split(),
    )
    df.to_csv("data/power_candidates.csv", index=False, float_format="%.5f")
    print(df.query("g!='R' or gold>350").round(3).to_string(index=False))
