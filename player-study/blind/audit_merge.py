"""Audit merged match settings on local reference tracks. Run from repository root."""
import json
import subprocess
from tempfile import TemporaryDirectory
from pathlib import Path

import numpy as np
import pandas as pd

from accel_fit import W, line, norm, segments, tracks, player_fit
from accel_ball import fit_ball

here = Path(__file__).resolve().parent
root = here.parents[1]
probe = """
import * as tuning from './prototype/js/gameplay.js';
import {createArena, physics, DT} from './prototype/js/arena.js';
import {createMatch} from './prototype/js/match.js';
import {FIELD} from './prototype/js/config.js';
const out = {...tuning, damping: physics.DAMPING};
for (const mode of ['run','sprint','charge']) {
  const p = createMatch('3v3',true).arena.players[0];
  const arena = createArena([p]);
  out.free = p.runSpeed;
  out.fast = p.sprintSpeed;
  p.x = FIELD.width * (0.5 - physics.BALL_RADIUS - physics.PLAYER_RADIUS);
  let start;
  for(let i=0;i<60;i++){
    arena.step([{x:1,shift:mode==='sprint',charging:mode==='charge'}]);
    if(i===35) start=p.x;
  }
  out[mode]=(p.x-start)/FIELD.width/(24*DT);
}
console.log(JSON.stringify(out));
"""


def windows(series):
    # Disjoint 0.3 s intervals per track. Require visible, isolated, straight motion.
    for track, rows in series.items():
        for z in segments(rows):
            for i in range(0, len(z)-18, 19):
                a = z[i:i+19]
                p = a[:, 2:4]
                if (abs(p) > [766, 356]).any():
                    continue
                if track:
                    if a[:, 5].min() < 82 or not (a[:, 4] > 78).all():
                        continue
                    v, err = line(p)
                    speed = norm(v)*60/W
                    if err <= 1 and .08 < speed < .18 and norm(np.diff(p, axis=0), axis=1).max() < 7:
                        yield int(a[0, 0]), track, 'slow' if speed < .13 else 'fast', speed
                else:
                    # Equal-duration displacements of exponential flight have ratio exp(-k*dt).
                    u, v = p[9]-p[0], p[18]-p[9]
                    if min(norm(u), norm(v)) < 22 or u@v < .997*norm(u)*norm(v):
                        continue
                    k = np.log(norm(u)/norm(v))*60/9
                    t = np.arange(19)/60
                    ratio = t/.3 if abs(k)<1e-8 else np.expm1(-k*t)/np.expm1(-k*.3)
                    if norm(p-p[0]-ratio[:, None]*(p[-1]-p[0]), axis=1).max() <= 2:
                        yield int(a[0, 0]), track, 'flight', k


def transitions(series):
    # Look both ways, without the absolute sprint threshold of accel_fit.
    for track, rows in series.items():
        if not track:
            continue
        for z in segments(rows):
            next_start = 0
            for i in range(len(z)-35):
                if i < next_start:
                    continue
                a = z[i:i+36]
                if not (a[:, 4] > 78).all() or a[:, 5].min() < 82:
                    continue
                p = a[:, 2:4]
                if (abs(p) > [766, 356]).any() or norm(np.diff(p, axis=0), axis=1).max() > 7:
                    continue
                u, e = line(p[:12])
                v, h = line(p[-12:])
                lo, hi = sorted((norm(u), norm(v)))
                if max(e, h) > .85 or lo*60/W < .08 or hi*60/W > .18:
                    continue
                if u@v < .99*lo*hi or hi/lo < 1.15:
                    continue
                axis = u/norm(u)
                if (p @ [-axis[1], axis[0]]).std() > 1.4:
                    continue
                yield int(a[0, 0]), track, 'up' if norm(v)>norm(u) else 'down', hi/lo
                next_start = i+36


def estimate(label, target, values, blocks, stat=np.median):
    values = np.asarray(values)
    assert np.isfinite(values).all() and len(values)
    ids = pd.factorize(blocks)[0]
    groups = [values[ids == i] for i in range(ids.max()+1)]
    rng = np.random.default_rng(642)
    draws = rng.integers(len(groups), size=(5000, len(groups)))
    samples = [stat(np.concatenate([groups[i] for i in draw])) for draw in draws]
    lo, hi = np.quantile(samples, [.025, .975])
    print(f'| {label} | {target:.5f} | {len(values)} | {len(groups)} | {stat(values):.5f} | {lo:.5f}..{hi:.5f} |')


def main():
    cfg = json.loads(subprocess.check_output(['node','--input-type=module'], input=probe, text=True, cwd=root))
    print(cfg, flush=True)
    series = tracks()
    with TemporaryDirectory() as tmp:
        output = Path(tmp)
        player_fit(series, output)
        fit_ball(series, output)
        players = pd.read_csv(output/'accel_players.csv')
        launches = pd.read_csv(output/'accel_ball.csv')
        rates = json.loads((output/'accel_rates.json').read_text())
        for mode, key in [('run','START_RATE'), ('fast','START_RATE'), ('shift','SHIFT_RATE')]:
            print(mode, cfg[key], rates[mode])
    shifts = players.query("mode=='shift'")
    estimate('paired ratio', cfg['SPRINT_MULTIPLIER'], shifts.terminal/shifts.initial, shifts.frame//900)
    df = pd.DataFrame(windows(series), columns=['frame','track','mode','value'])
    for mode, key in [('slow','free'), ('fast','fast'), ('flight','damping')]:
        g = df[df['mode']==mode]
        estimate(mode, cfg[key], g.value, g.frame//900)
    pairs = pd.DataFrame(transitions(series), columns=['frame','track','mode','value'])
    for mode, g in pairs.groupby('mode'):
        estimate(mode, cfg['SPRINT_MULTIPLIER'], g.value, g.frame//900)
    carry = pd.read_csv(here/'pov_carry.csv')
    for mode, g in carry.groupby('mode'):
        estimate('carry '+mode, cfg[mode], g.speed, g.group+'_'+(g.frame//375).astype(str))
    motion = pd.read_csv(root/'data/pov_motion.csv').query('selected')
    for mode, g in motion.groupby('mode'):
        key = 'SPRINT_SECONDS' if mode=='drain' else 'RECOVERY_SECONDS'
        estimate(mode, cfg[key], g.full_s, g.source+'_'+(g['first']//375).astype(str))
    q = pd.read_csv(root/'data/power_review.csv').query("label=='quick' and err<=8")
    estimate('quick', cfg['QUICK_KICK'], q.j5, q.g+'_'+(q.f//375).astype(str), np.mean)
    for g in [launches, launches[launches.complete]]:
        estimate('delta MAE 50ms', 0, abs(g.new50-g.v50)-abs(g.old50-g.v50), g.frame//900, np.mean)


if __name__ == '__main__':
    main()
