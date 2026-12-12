from measure_power import read, fit, bars, np, pd

# Visually screened launches. Frame denotes approximate trajectory change.
events = {
    "A": [[1628, 2313, 4095, 4472], [1105, 3927], []],
    "B": [
        [8884, 12114, 12637, 13103],
        [10834, 10943, 11864],
        [7202, 10780, 11401, 14965],
    ],
    "C": [
        [
            814,
            1583,
            1653,
            1775,
            3368,
            3388,
            3509,
            5507,
            6015,
            9761,
            10975,
            11514,
            13781,
            13835,
            14902,
            15009,
            5369,
        ],
        [1931, 2655, 2872, 3168, 5427, 5665, 7495, 9192, 10166, 11453, 11574],
        [2431, 2493, 2822, 5313, 6348, 6749, 10580, 15276],
    ],
}
charge = pd.read_csv("data/kick_charge_tracks.csv")
rows = []
for g, sets in events.items():
    s = "g" if g == "C" else "1"
    d = read(s)
    b = bars[bars.source.str.startswith(s)]
    for label, fs in zip(("quick", "partial", "gold"), sets):
        for f in fs:
            r = b[b.frame.between(f - 12, f + 1)]
            peak = r[r.bar == "red"].px.max()
            a = d.loc[f - 9 : f + 9].copy()
            u = charge[
                charge.source.str.startswith(s) & charge.end.between(f - 7, f + 1)
            ].copy()
            if len(u):
                u = u.set_index(u.end + u.dt)
                for col in ["x", "y", "cx", "cy"]:
                    a[col] = a[col].fillna(u.loc[u.score > 0.65, col])
            p = (a[["x", "y"]].values - a[["cx", "cy"]].values) / 1669.5
            e, t, J, vi, vo, _ = fit(p, 9, 5, 25)
            rows.append(
                [
                    g,
                    label,
                    f,
                    peak if peak > 0 else 0,
                    len(r[r.bar == "green"]),
                    e * 1669.5,
                    vi,
                    vo,
                    *[fit(p, 9, h, 25)[2] for h in (4, 5, 6, 7)],
                ]
            )
df = pd.DataFrame(rows, columns="g label f peak green err vi vo j4 j5 j6 j7".split())
df.to_csv("data/power_review.csv", index=False, float_format="%.6f")
print(df.round(3).to_string(index=False))
a = df[df.err <= 8].copy()
print(a.groupby(["g", "label"]).j5.agg(["size", "mean", "median"]))
for h in [4, 5, 6, 7]:
    key = "j" + str(h)
    t = a[a.label != "gold"]

    def scores(x):
        X = np.eye(3)[x.g.map(dict(A=0, B=1, C=2))]
        y = x[key].values
        res = []
        for z in [None, x.peak > 0, x.peak / 50]:
            M = X if z is None else np.c_[X, z]
            P = np.linalg.pinv(M)
            res.append(
                (
                    round((P @ y)[-1], 4),
                    round(
                        np.sqrt(np.mean(((y - M @ P @ y) / (1 - np.diag(M @ P))) ** 2)),
                        4,
                    ),
                )
            )
        return res

    print(key, scores(t), scores(t[t.g == "C"]))
rng = np.random.default_rng(42)
for g in "ABC":
    x = a[a.g == g]
    samples = []
    for l in ["quick", "partial", "gold"]:
        y = x[x.label == l].j5.values
        if len(y):
            samples.append(rng.choice(y, (30000, len(y))).mean(1))
    for diff in samples[1:]:
        print(g, np.quantile(diff - samples[0], [0.025, 0.975]))
ref = pd.read_csv("data/ref_power.csv")
out = []
for f, x in ref.groupby("event"):
    p = x[["x", "y"]].values / 1629.5
    for h in (8, 10, 12, 14, 16, 18, 20):
        for k in (1, 1.33, 1.66):
            e, t, J, vi, vo, _ = fit(p, 20, h, 60, k)
            out.append([f, h, k, e * 1629.5, t, J, vi, vo])
b = pd.DataFrame(out, columns="f h k err phase J vi vo".split())
b.to_csv("data/ref_power_fits.csv", index=False, float_format="%.6f")
print(
    b.query("f!=4462 and h in [10,12,14]")
    .groupby(["h", "k", b.f.isin([11246, 17028])])
    .J.mean()
    .unstack()
)
