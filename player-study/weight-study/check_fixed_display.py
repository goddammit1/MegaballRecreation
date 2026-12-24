"""Verify fixedDisplayBall vs old displayBall vs raw physics on 20 m8_e25 3v3 matches
and controlled probes (forward kick from rest, head-on reversal kick, passive bounce).
"""
from __future__ import annotations

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import numpy as np
import pandas as pd

STUDY_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(STUDY_DIR))
import analyze_ball_weight as aw
import measure_direction_change as mdc

NODE_SCRIPT = r"""
import fs from 'node:fs';
import {
  physics, applyTuning, createFixedDisplayBall, PRESETS, createMatch, displayBall, FIELD, DT
} from './bundled_engine.mjs';

const REF_W = physics.REFERENCE;
const SCALE = REF_W / FIELD.width;
const HALF_W = FIELD.width / 2;
const HALF_H = FIELD.height / 2;
const round3 = v => Math.round(v * 1000) / 1000;
const toCX = x => round3((x - HALF_W) * SCALE);
const toCY = y => round3((y - HALF_H) * SCALE);

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const m8 = PRESETS.find(p => p.id === 'm8_e25');
applyTuning(m8);

// 1. Controlled probes: forward kick from rest, head-on reversal kick
function runKickProbe(ballVxInit, distPx) {
  const m = createMatch('solo', true, 120, makeRng(642));
  while (m.phase !== 'playing') m.step({});
  const p = m.arena.players[0];
  p.x = FIELD.width * 0.35; p.y = FIELD.height * 0.50;
  p.vx = 0; p.vy = 0;
  m.arena.setBall(p.x + distPx / SCALE, p.y, ballVxInit * FIELD.width, 0);
  const fixedFn = createFixedDisplayBall();
  const rows = [];
  let prevRawX = m.arena.ball.x, prevOldX = m.arena.ball.x, prevFixX = m.arena.ball.x;
  for (let t = 0; t < 10; t++) {
    const prev = { x: m.arena.ball.x, y: m.arena.ball.y, tick: m.arena.tick };
    m.step({ action: t === 3 ? 'quick' : undefined });
    const rawB = m.arena.ball;
    const oldB = displayBall(prev, m, DT, physics.DAMPING);
    const fixB = fixedFn(prev, m, DT, physics.DAMPING);
    if (t > 0) {
      rows.push({
        t: t - 3, // t=0 is kick tick
        raw_dx: round3((rawB.x - prevRawX) * SCALE),
        old_dx: round3((oldB.x - prevOldX) * SCALE),
        fix_dx: round3((fixB.x - prevFixX) * SCALE),
      });
    }
    prevRawX = rawB.x; prevOldX = oldB.x; prevFixX = fixB.x;
  }
  return rows;
}

// Note: for head-on kick at t=3, start ball at +0.24 W/s moving left (-0.24) ~44px + 3*0.24*1630/60 = 44 + 19.5 = 63.5 px away
const probeForward = runKickProbe(0, 50);
const probeReversal = runKickProbe(-0.24, 65);

// 2. 20 3v3 matches comparing raw, old_disp, fixed_disp
const matches = [];
for (let mIdx = 0; mIdx < 20; mIdx++) {
  const m = createMatch('3v3', false, 120, makeRng(50001 + mIdx));
  const fixedFn = createFixedDisplayBall();
  const ticks = [];
  while (ticks.length < 1800) {
    const arena = m.arena;
    const prev = { x: arena.ball.x, y: arena.ball.y, tick: arena.tick };
    const prePhase = m.phase;
    m.step();
    const oldB = displayBall(prev, m, DT, physics.DAMPING);
    const fixB = fixedFn(prev, m, DT, physics.DAMPING);
    if (prePhase === 'playing' && m.phase === 'playing') {
      const b = arena.ball;
      const kick = b.lastKickTick === arena.tick ? 1 : 0;
      const pls = arena.players.map(pl => [toCX(pl.x), toCY(pl.y)]);
      ticks.push([toCX(b.x), toCY(b.y), toCX(oldB.x), toCY(oldB.y), toCX(fixB.x), toCY(fixB.y), kick, pls]);
    }
  }
  matches.push(ticks);
}

const outPath = process.argv[2];
fs.writeFileSync(outPath, JSON.stringify({ probeForward, probeReversal, matches }));
"""


def main():
    with tempfile.TemporaryDirectory() as tmp:
        node_file = Path(tmp) / 'run_check.mjs'
        json_file = Path(tmp) / 'out.json'
        # Run node from STUDY_DIR so ./bundled_engine.mjs resolves cleanly
        node_file = STUDY_DIR / '_tmp_fixed_check.mjs'
        node_file.write_text(NODE_SCRIPT, encoding='utf-8')
        try:
            subprocess.run(['node', str(node_file), str(json_file)], cwd=str(STUDY_DIR), check=True)
        finally:
            node_file.unlink(missing_ok=True)
        data = json.loads(json_file.read_text(encoding='utf-8'))

    print('=== CONTROLLED PROBE 1: Forward kick from rest (t=0 is kick tick, px/tick) ===')
    print(pd.DataFrame(data['probeForward']).to_string(index=False))
    print('\n=== CONTROLLED PROBE 2: Head-on reversal kick (-0.24 W/s -> kick right, px/tick) ===')
    print(pd.DataFrame(data['probeReversal']).to_string(index=False))

    # Build series_list for scan_direction_reversals
    streams = {'m8_raw': [], 'm8_old_disp': [], 'm8_fixed_disp': []}
    for m_idx, ticks in enumerate(data['matches']):
        tks = np.arange(len(ticks), dtype=int)
        blks = np.full(len(ticks), m_idx, dtype=int)
        kicks = np.array([r[6] for r in ticks], dtype=int)
        pls = [np.array(r[7], dtype=float) for r in ticks]
        streams['m8_raw'].append((m_idx, tks, blks, np.array([[r[0], r[1]] for r in ticks]), kicks, pls))
        streams['m8_old_disp'].append((m_idx, tks, blks, np.array([[r[2], r[3]] for r in ticks]), kicks, pls))
        streams['m8_fixed_disp'].append((m_idx, tks, blks, np.array([[r[4], r[5]] for r in ticks]), kicks, pls))

    rev_all = []
    for name, slist in streams.items():
        rev_all.extend(mdc.scan_direction_reversals(slist, name))
    rdf = pd.DataFrame(rev_all)

    ref_sum = json.loads((STUDY_DIR / 'direction_summary.json').read_text(encoding='utf-8'))['part1']

    print('\n=== 20-MATCH 3v3 DIRECTION REVERSALS (raw vs old_disp vs fixed_disp vs Ref_Y) ===')
    summary = {'probeForward': data['probeForward'], 'probeReversal': data['probeReversal'], 'reversals': {}}
    for sub_name, fn in [
        ('passive_rev_ge120', lambda d: (d.is_reversal == 1) & (d.sp_post < 0.24)),
        ('kick_rev_ge120', lambda d: (d.is_reversal == 1) & (d.sp_post >= 0.24)),
        ('headon_150_180', lambda d: d.ang_deg >= 150.0),
    ]:
        print(f'\n-- {sub_name} --')
        summary['reversals'][sub_name] = {}
        if sub_name in ('passive_rev_ge120', 'kick_rev_ge120'):
            rref = ref_sum[f'ref_Y_{sub_name}']
            print(f"  ref_Y        : N={rref['n']:3d} t_brake={rref['t_brake_ms']:.1f}ms t_rise={rref['t_rise_ms']:.1f}ms vmin={rref['v_min_ratio']:.3f}")
        for ds in ['m8_raw', 'm8_old_disp', 'm8_fixed_disp']:
            sub = rdf[(rdf.dataset == ds) & fn(rdf)]
            tb = float(sub['t_brake_ms'].median())
            tr = float(sub['t_rise_ms'].median())
            vm = float(sub['v_min_ratio'].median())
            sp = [round(float(sub[f'sp_{k}'].median()), 3) for k in range(-2, 4)]
            print(f"  {ds:13s}: N={len(sub):3d} t_brake={tb:5.1f}ms t_rise={tr:5.1f}ms vmin={vm:.3f} sp[-2..+3]={sp}")
            summary['reversals'][sub_name][ds] = {
                'n': int(len(sub)), 't_brake_ms': tb, 't_rise_ms': tr, 'v_min_ratio': vm, 'sp': sp
            }

    (STUDY_DIR / 'fixed_display_check.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')


if __name__ == '__main__':
    main()
