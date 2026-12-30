"""Independent event audit for 3v3. No recipient or pass-completion labels."""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
WORK = ROOT / "scratch/h1_freestyle"


def norm(v):
    return np.sqrt((v * v).sum(axis=-1))


def first(mask, default):
    return int(mask.argmax()) if mask.any() else default


def streaks(mask):
    return np.flatnonzero(np.diff(np.r_[False, mask, False])).reshape(-1, 2)


class Match:
    """One row per active 1/60 s. Positions centred, all speeds in px/s."""

    def __init__(self, path):
        with Path(path).open("rb") as file:
            self.meta = json.loads(file.readline())
            data = file.read()
        if self.meta["hz"] != 60 or self.meta["sha"] != hashlib.sha256(data).hexdigest():
            raise ValueError(f"Bad capture {path}")
        self.raw = np.frombuffer(data, "<f4").reshape(self.meta["frames"], 48)
        self.ball = self.raw[:, :4]
        self.p = self.raw[:, 4:40].reshape(-1, 6, 6)
        self.tick, self.kick, self.contact, self.wall, self.goal = self.raw[:, 40:45].astype(int).T
        self.d = norm(self.p[:, :, :2] - self.ball[:, None, :2])
        self.ready = (self.d <= 62.0001) & (self.p[:, :, 5] == 0)
        self.end = np.r_[np.flatnonzero(self.tick[1:] == 1) + 1, len(self.tick)]
        self.src = self.meta["sources"]
        self.next_k = np.flatnonzero(self.kick)
        self.starts = np.maximum.accumulate(np.where(self.tick == 1, np.arange(len(self.tick)), 0))

    def events(self):
        for j, k in enumerate(self.next_k):
            stop = min(k+46, self.end[self.end.searchsorted(k, "right")])
            # Use the position at the next kick, never that kick's velocity.
            if j+1 < len(self.next_k):
                stop = min(stop, self.next_k[j+1]+1)
            for i in range(6):
                if self.kick[k] & (1 << i):
                    yield self.touch(int(k), i, int(stop))

    def touch(self, k, i, stop):
        side = i//3
        s = 1 - 2*side
        mates = [j for j in range(side*3, side*3+3) if j != i]
        opp = slice(3-3*side, 6-3*side)
        ball, p, dist = self.ball, self.p, self.d
        b, q = ball[k], p[k]
        others = self.contact[k+1:stop]
        h = k+1+first((others >= 0) & (others != i), stop-k-2)
        hit = self.contact[h] if h > k and self.contact[h] != i else -1
        dx = (ball[stop-1, 0] - b[0])*s
        flight = (ball[h, 0] - b[0])*s
        dx35 = (ball[min(k+21, stop-1), 0] - b[0])*s
        # A player arriving from behind and an already running player struck
        # in the back are distinct. Only count observed contact in the latter.
        back = False
        if hit in mates and h-k <= 27 and h > k:
            vin = ball[h-1, 2:]
            run = p[max(k, h-4), hit, 2:4]
            back = (norm(run) > 47 and vin @ run > .5*norm(vin)*norm(run)
                    and (p[h, hit, :2] - ball[h, :2]) @ run > 12*norm(run))
        opp_d = dist[k, opp].min()
        single = int(self.kick[k]).bit_count() == 1
        vx, vy = s*b[2], b[3]
        x, y = s*b[0], b[1]
        speed = norm(b[2:])
        shot = (vx > 0 and 815-x < .58*vx and abs(y+vy*(815-x)/vx) < 150)
        away = self.goal[stop-1] == (1-side)
        # A free channel is measured before the first other player's contact.
        # It may remain empty for the entire play. A lead needs a moving option,
        # not a reception. Exclude shots aimed at the open goal.
        open_zone = False
        lead = False
        for t in (k+18, k+30, k+42):
            if t > h or shot or away:
                continue
            end = ball[t, :2]
            if s*(end[0]-x*s) < 105 or abs(end[1]) > 353 or abs(end[0]) > 779:
                continue
            free = norm(p[k, :, :2]-end)
            if free.min() < 77 or dist[t, opp].min() < 84:
                continue
            open_zone = True
            for m in mates:
                to = end - q[m, :2]
                run = q[m, 2:4]
                if (free[m] < 225 and norm(run) > 42 and to@run > .44*free[m]*norm(run)
                        and free[m] < free[3-3*side:6-3*side].min()+35):
                    lead = True
        # Exclude an accidental bounce into a crowd. Require a kick into the
        # near side wall followed by clear separation from it and actual gain.
        tw = k+1+first(self.wall[k+1:h+1] != 0, stop-k)
        bank = (tw <= min(k+15, h) and y*vy > 0 and abs(y) > 292 and abs(ball[tw, 1]) > 368)
        lift = (bank and flight > 65 and abs(ball[h, 1]) < 295 and h-tw >= 6)
        # A wall self-pass needs the same player to retrieve the ball after
        # moving away from the rail. Count active/passive contact or sustained
        # access, never a rebound straight into a group.
        gather = False
        regained = 0
        control = 0
        second_touch = False
        if bank and tw < h and vx >= 0:
            for j in range(tw, min(k+55, len(ball))):
                if self.tick[j] == 1 or self.contact[j] not in (-1, i) or self.kick[j] & ~(1 << i):
                    break
                if j > tw and self.wall[j]:
                    break
                away_from_wall = abs(ball[tw, 1])-abs(ball[j, 1])
                if (dist[j, i] < 69 and away_from_wall >= 28 and s*(ball[j, 0]-b[0]) > 9):
                    control += 1
                    second_touch |= bool(self.kick[j] and away_from_wall >= 38)
                    if control >= 5 or self.kick[j] or self.contact[j] == i:
                        regained = max(regained, away_from_wall)
                        gather |= bool(away_from_wall >= 52)
                else:
                    control = 0
                if self.kick[j] != 0:
                    break
        # Reconstruct the local spell of opportunities independently of the
        # choice made. Separate decisions 50 ms apart, handle human edges at 60 Hz.
        start = k-1
        stride = 1 if self.src[i] == "human" else 3
        while start-stride >= self.starts[k] and self.ready[start-stride, i]:
            if np.any(self.kick[start-stride+1:start+1]):
                break
            start -= stride
        start = max(start, self.starts[k])
        held = k-1-start
        fresh = k > self.starts[k] and self.ready[k-1, i] and held == 0
        # A settled setup must precede the kick, with no other kick
        # interrupting the close control phase.
        st = max(self.starts[k], k-33)
        prior = np.flatnonzero((dist[st:k, i] > 78) | (self.kick[st:k] != 0)
                               | (dist[st:k, opp].min(1) < 81))
        if len(prior):
            st += int(prior[-1])+1
        controlled = k-st >= 12
        u = b[:2]-q[i, :2]
        v = ball[st, :2]-p[st, i, :2]
        adjust = controlled and u@v < .94*norm(u)*norm(v)
        solo = single and opp_d >= 120
        cut = min(k+12, stop-1)
        return dict(second=round(k/60, 3), k=k, i=i, source=self.src[i], side=side,
                    x=round(float(x)), y=round(float(y)), vx=round(float(vx)), vy=round(float(vy)),
                    speed=round(float(speed)), nearest=round(float(opp_d)), dx=round(float(dx), 1),
                    flight=round(float(flight), 1), dx35=round(float(dx35), 1), held=held,
                    hit=hit, frames=h-k, single=single, solo=solo, simultaneous=not single,
                    quickFree=solo and fresh, pressure=single and opp_d < 90,
                    backward=single and vx < -60,
                    regress=single and dx35 < -18, weak=single and speed < 325,
                    weakAhead=single and 0 <= vx < 155 and speed < 380,
                    deflect=single and vx > 60 and dx35 < -10,
                    blocked=single and h <= cut and hit >= 0 and dx35 < 35,
                    back=single and back, shot=single and shot,
                    progress=single and flight > 105,
                    space=single and open_zone, lead=single and lead,
                    prepared=single and controlled and (flight > 95 or away),
                    adjust=single and adjust and (flight > 95 or away),
                    bank=single and bank, lift=single and lift, gather=single and gather,
                    highReturn=single and regained >= 95, wallFollow=single and second_touch,
                    shotHome=single and vx < -20 and 815+x < -.57*vx
                    and abs(y-vy*(815+x)/vx) < 149)

    def shape(self, side):
        s = 1 - 2*side
        own = slice(3*side, 3*side+3)
        p = self.p[:, own, :2]
        b = self.ball
        opp_d = self.d[:, 3-3*side:6-3*side].min(1)
        own_d = self.d[:, own].min(1)
        attack = (own_d < 130) & (own_d+15 < opp_d)
        defend = (opp_d < 130) & (opp_d+15 < own_d) & (s*b[:, 0] < -200)
        close = self.d[:, own] < 68
        holds = waits = 0
        for i in range(3):
            mask = close[:, i] & (opp_d > 91) & (self.tick > 1)
            for start, end in streaks(mask):
                if end-start >= 15 and s*(b[end-1, 0]-b[start, 0]) > 45:
                    holds += 1
            # A previously uncontested player stays on the ball until a
            # defender can tackle, without creating 45 px of forward travel.
            close_run = (self.d[:, 3*side+i] < 73) & (self.kick == 0) & (self.tick > 1)
            for start, end in streaks(close_run):
                if end-start < 12:
                    continue
                free = start+first(opp_d[start:end] >= 120, end-start)
                if end-free >= 12:
                    duel = free+first(opp_d[free:end] < 76, end-free)
                    if duel < end and duel-free >= 12 and s*(b[duel, 0]-b[free, 0]) < 45:
                        waits += 1
        still = streaks(norm(b[:, 2:]) < 6)
        edge = np.abs(b[:, 1]) > 352
        little = np.zeros(len(b), dtype=bool)
        little[60:] = (norm(b[60:, :2] - b[:-60, :2]) < 32) & (self.tick[60:] > 60)
        # Consecutive one-second windows that never leave a 48 px box.
        pinned = np.zeros(len(b), dtype=bool)
        if len(b) >= 61:
            xy = np.lib.stride_tricks.sliding_window_view(b[:, :2], 61, axis=0)
            pinned[60:] = (np.ptp(xy, axis=2).max(1) < 48) & (self.tick[60:] > 60)
        intervals = streaks(pinned)
        delays = []
        for i in range(3*side, 3*side+3):
            ids = np.flatnonzero(self.kick & (1 << i))
            delays.extend(np.diff(ids)[self.tick[ids[1:]] > np.diff(ids)])
        return dict(width=round(float(np.ptp(p[:, :, 1], axis=1).mean()), 1),
                    depth=round(float(np.ptp(p[:, :, 0], axis=1).mean()), 1),
                    clusteredSec=int(((self.d[:, own] < 155).sum(1) >= 2).sum())/60,
                    cover=float((((p[:, :, 0]*s < -540) & (np.abs(p[:, :, 1]) < 185))
                                 .any(1) & defend).sum()/max(1, defend.sum())),
                    ahead=float(((p[:, :, 0]*s > b[:, 0:1]*s+48).any(1)
                                 & attack).sum()/max(1, attack.sum())),
                    carry=holds, waitDuel=waits, contestSec=((own_d < 90) & (opp_d < 90)).sum()/60,
                    loopSec=little.sum()/60, wallSec=edge.sum()/60,
                    cornerSec=(edge & (np.abs(b[:, 0])>700)).sum()/60,
                    pinSec=pinned.sum()/60,
                    jamSec=(pinned & (own_d < 86) & (opp_d < 86)).sum()/60,
                    hesitationSec=(pinned & (own_d < 86) & (opp_d >= 120)).sum()/60,
                    longestPin=(1+(intervals[:,1]-intervals[:,0]).max()/60) if len(intervals) else 0,
                    quickRepeat=int(np.sum(np.asarray(delays) < 9)),
                    stillMax=float((still[:, 1]-still[:, 0]).max(initial=0))/60,
                    goals=int((self.goal == 1-side).sum()), against=int((self.goal == side).sum()))


COUNTS = """single simultaneous solo quickFree pressure backward regress weak weakAhead deflect
blocked back shot progress space lead prepared adjust bank lift gather highReturn wallFollow shotHome""".split()


def summarize(events):
    single = [e for e in events if e["single"]]
    result = {key: int(sum(e[key] for e in events)) for key in COUNTS}
    for key in ("dx", "flight", "dx35", "held"):
        result["mean_"+key] = round(float(np.mean([e[key] for e in single])), 2) if single else 0
    return dict(kicks=len(events), **result)


def save_csv(path, rows):
    if not rows:
        return
    with path.open("w", newline="", encoding="utf-8") as file:
        w = csv.DictWriter(file, fieldnames=rows[0].keys())
        w.writeheader()
        w.writerows(rows)


def audit(folder, manual=False, detail=False):
    by_match, touches = [], []
    for path in sorted(folder.glob("*.bin")):
        m = Match(path)
        events = list(m.events())
        if detail:
            touches.extend(dict(match=path.stem, **row) for row in events)
        for side in range(2):
            tag = m.meta["tags"][side]
            group = [e for e in events if e["side"] == side and e["source"] == tag]
            by_match.append(dict(match=path.stem, seed=m.meta["seed"], tag=tag, side=side,
                                 rival=m.meta["tags"][1-side], seconds=len(m.ball)/60,
                                 **summarize(group), **m.shape(side)))
        if manual:
            print(path.stem, m.meta["tags"])
            for human in (False, True):
                print("human" if human else "bots",
                      summarize([e for e in events if (e["source"] == "human") == human]))
    save_csv(folder/"stats.csv", by_match)
    save_csv(folder/"touches.csv", touches)
    if manual:
        return
    groups = sorted({(m["tag"], m["rival"]) for m in by_match})
    print("Means per team and match")
    for pair in groups:
        rows = [r for r in by_match if (r["tag"], r["rival"]) == pair]
        print(*pair, len(rows), {k: round(float(np.mean([r[k] for r in rows])), 2)
                                 for k in list(rows[0])[6:]})


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("folder", type=Path)
    cli.add_argument("--manual", action="store_true")
    cli.add_argument("--detail", action="store_true")
    audit(**vars(cli.parse_args()))
