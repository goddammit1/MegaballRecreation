from measure_power import read, fit, norm, np, pd
import subprocess as sp, cv2 as c, sys

c.setNumThreads(1)
d = read("Y")


def clip(f, n):
    raw = sp.check_output(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-ss",
            str(f / 60),
            "-i",
            "references/video/Yn3ZQafecNY.mp4",
            "-frames:v",
            str(n),
            "-pix_fmt",
            "yuv420p",
            "-f",
            "rawvideo",
            "-",
        ]
    )
    return np.frombuffer(raw, np.uint8).reshape(-1, 1620, 1920)[:, :1080]


tpl = clip(9252, 1)[0, 791:818, 1573:1600]


def measure(f):
    a = clip(f - 20, 45)
    pts = []
    for j, b in enumerate(a):
        x, y, cx, cy = d.loc[f - 20 + 2 * (j // 2), ["x", "y", "cx", "cy"]]
        if not np.isfinite(x):
            pts.append([np.nan] * 2)
            continue
        x, y = int(x), int(y)
        l = max(0, x - 54)
        t = max(0, y - 54)
        _, q, _, (u, v) = c.minMaxLoc(
            c.matchTemplate(b[t : y + 55, l : x + 55], tpl, c.TM_CCOEFF_NORMED)
        )
        pts.append([u + l + 13 - cx, v + t + 13 - cy] if q > 0.76 else [np.nan] * 2)
    p = np.array(pts) / 1629.5
    for h in [8, 10, 12, 14, 16, 18, 20]:
        e, t, J, vi, vo, _ = fit(p, 20, h, 60)
        print(f, h, round(e * 1629.5, 2), t, *np.round([J, vi, vo], 4))
    return pd.DataFrame(
        dict(
            event=f,
            frame=np.arange(f - 20, f + 25),
            x=p[:, 0] * 1629.5,
            y=p[:, 1] * 1629.5,
        )
    )


if __name__ == "__main__":
    pd.concat([measure(int(f)) for f in sys.argv[1:]]).to_csv(
        "data/ref_power.csv", index=False
    )
