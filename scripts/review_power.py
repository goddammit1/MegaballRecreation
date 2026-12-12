from measure_power import read, pd, np, glob
import subprocess as sp, cv2 as c, sys
from concurrent.futures import ThreadPoolExecutor

s = sys.argv[1]
d = read(s)
ref = s == "Y"
hz = 60 if ref else 25
st = 2 if ref else 1
g = {"1": "AB", "g": "C", "Y": "R"}[s]
df = pd.read_csv("data/power_candidates.csv")
df = df[df.g.isin(list(g))]
if ref:
    df = df.query("gold>950 and vo>.20")
else:
    df = df.query("peak>0 or (angle<25 and dist<70 and err<7 and vi<.17 and vo>.225)")
fs = list(map(int, sys.argv[2:])) or df.f.tolist()


def get(f):
    times = np.array([-6, -2, 0, 4, 9]) * st
    imgs = []
    a = sp.check_output(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-threads",
            "2",
            "-ss",
            str((f + times[0]) / hz),
            "-i",
            glob.glob("references/video/" + s + "*.mp4")[0],
            "-frames:v",
            str(15 * st + 1),
            "-pix_fmt",
            "yuv420p",
            "-f",
            "rawvideo",
            "-",
        ]
    )
    frames = np.frombuffer(a, np.uint8).reshape(-1, 1620, 1920)
    for t in times:
        x, y = d.loc[f + t, ["x", "y"]]
        if np.isnan(x):
            x, y = d.loc[f, ["x", "y"]]
        p = c.getRectSubPix(
            c.cvtColor(frames[t - times[0]], c.COLOR_YUV2BGR_I420),
            (232, 232),
            (float(x), float(y)),
        )
        imgs.append(c.resize(p, (100, 100), interpolation=c.INTER_AREA))
    c.putText(imgs[0], str(f), (1, 15), 0, 0.46, (0, 0, 255), 2)
    return np.hstack(imgs)


c.setNumThreads(1)
print(fs, flush=True)
with ThreadPoolExecutor(4) as pool:
    for k in range(0, len(fs), 24):
        rows = list(pool.map(get, fs[k : k + 24]))
        if len(rows) % 2:
            rows.append(rows[-1])
        c.imwrite(
            "docs/power_" + s + str(k // 24) + ".jpg",
            np.vstack([np.hstack(rows[j : j + 2]) for j in range(0, len(rows), 2)]),
        )
