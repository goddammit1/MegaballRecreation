"""Build an unbiased passive contact corpus from Yn3ZQafecNY (accel_rings*.csv.gz + load_y_clock)
using purely geometric approach & proximity (d_min <= 52 px, v_close >= 0.025 W/s),
explicitly including zero-rebound / sticky contacts and pickups (no departure bias).

Splits strictly by frame into dev (frame < 26000) and holdout (frame >= 26000).
"""
from __future__ import annotations

import json
from pathlib import Path
import sys
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / 'data' / 'stage3'
sys.path.insert(0, str(ROOT / 'player-study' / 'weight-study'))
import analyze_ball_weight as aw  # noqa: E402

W = aw.W
norm = np.linalg.norm


def main():
    y_ticks = aw.load_y_clock()
    _, frames_dict, tracks = aw.load_y_full_tracks(y_ticks)
    # Supplement missing ball positions in frames_dict from ball_Y.csv.gz
    ball_y_recs = aw.load_reference_ball_recordings(y_ticks)['Y']
    by_by_tick = {int(r['tick']): (int(r['frame']), float(r['bx']), float(r['by'])) for _, r in ball_y_recs.iterrows()}
    for tk, (fr, bx, by_) in by_by_tick.items():
        if tk not in frames_dict:
            frames_dict[tk] = {'frame': fr, 'ball': np.array([bx, by_]), 'players': np.empty((0, 3))}
        elif frames_dict[tk]['ball'] is None:
            frames_dict[tk]['ball'] = np.array([bx, by_])

    print(f'Loaded {len(frames_dict)} ticks and {len(tracks)} player tracks from Yn3ZQafecNY.')

    # Candidate extraction matching analyze_ball_weight.py Module 4b,
    # keeping [-5..+8] tick trajectories for simulation & unbiased audit!
    events = []
    used_ticks = []
    for pid, rows in tracks.items():
        if len(rows) < 13:
            continue
        arr = np.array(rows, dtype=float)
        tks = arr[:, 1].astype(int)
        splits = np.flatnonzero(np.diff(tks) > 2) + 1
        for seg in np.split(arr, splits):
            if len(seg) < 13:
                continue
            u_tks = np.arange(int(seg[0, 1]), int(seg[-1, 1]) + 1)
            if len(u_tks) < 14:
                continue
            b_pts = []
            f_pts = []
            valid_b = True
            miss_b = 0
            for tk in u_tks:
                rec = frames_dict.get(int(tk))
                if rec is not None and rec['ball'] is not None:
                    b_pts.append((float(rec['ball'][0]), float(rec['ball'][1])))
                    f_pts.append(int(rec['frame']))
                else:
                    b_pts.append((np.nan, np.nan))
                    f_pts.append(-1)
                    miss_b += 1
            if miss_b > len(u_tks) * 0.25:
                continue
            b_xy_all = np.array(b_pts, dtype=float)
            for ax in range(2):
                ok = np.isfinite(b_xy_all[:, ax])
                if ok.sum() < 10:
                    valid_b = False
                    break
                b_xy_all[:, ax] = np.interp(u_tks, u_tks[ok], b_xy_all[ok, ax])
            if not valid_b:
                continue

            px_all = np.interp(u_tks, seg[:, 1], seg[:, 2])
            py_all = np.interp(u_tks, seg[:, 1], seg[:, 3])
            od_all = np.interp(u_tks, seg[:, 1], seg[:, 6])
            bd_all = np.hypot(b_xy_all[:, 0] - px_all, b_xy_all[:, 1] - py_all)

            for i in range(5, len(u_tks) - 7):
                tk0 = int(u_tks[i])
                f0 = f_pts[i]
                if f0 < 0:
                    continue
                if bd_all[i] > 55.5:
                    continue
                if bd_all[i] > bd_all[i - 3:i + 4].min():
                    continue
                if any(abs(tk0 - u) < 14 for u in used_ticks):
                    continue
                if abs(b_xy_all[i, 0]) > aw.HALF_W - 40 or abs(b_xy_all[i, 1]) > aw.HALF_H - 40:
                    continue
                if od_all[i] < 75.0:
                    continue
                obs_cnt = sum(1 for k in range(i - 5, i + 7) if f_pts[k] >= 0)
                if obs_cnt < 8:
                    continue

                t_win = np.arange(-5, 7) / 60.0
                b_win = b_xy_all[i - 5:i + 7]
                p_win = np.column_stack([px_all[i - 5:i + 7], py_all[i - 5:i + 7]])
                res = aw.measure_contact_window(t_win, b_win, p_win)
                if res is None:
                    continue
                if not (res['dv_ball_mag'] < 0.22 and res['v_sep_out'] <= 0.70 * res['v_close'] + 0.05 and res['vb_out_mag'] < 0.26):
                    continue

                b_m3, b_0, b_p3 = b_xy_all[i - 3], b_xy_all[i], b_xy_all[i + 3]
                p_m3, p_0, p_p3 = p_win[2], p_win[5], p_win[8]
                rel_pre = float(norm((b_0 - p_0) - (b_m3 - p_m3)) / 3.0)
                rel_post = float(norm((b_p3 - p_p3) - (b_0 - p_0)) / 3.0)
                abs_vb_pre = float(norm(b_0 - b_m3) / 3.0)
                abs_vb_post = float(norm(b_p3 - b_0) / 3.0)
                abs_vp_pre = float(norm(p_0 - p_m3) / 3.0)
                abs_vp_post = float(norm(p_p3 - p_0) / 3.0)
                d_p3 = float(bd_all[i + 3])
                d_p5 = float(bd_all[i + 5])
                passes_dep_filter = int(d_p3 - bd_all[i] >= 15.0 and d_p5 - bd_all[i] >= 24.0)

                used_ticks.append(tk0)
                traj = [
                    {
                        'k': k,
                        'bx': round(float(b_xy_all[i + k, 0]), 3),
                        'by': round(float(b_xy_all[i + k, 1]), 3),
                        'px': round(float(px_all[i + k]), 3),
                        'py': round(float(py_all[i + k]), 3),
                    }
                    for k in range(-5, 8)
                ]
                events.append({
                    'event_id': f'y_{f0}',
                    'frame': f0,
                    'tick': tk0,
                    'block': int(f0 // 900),
                    'split': 'dev' if f0 < 26000 else 'holdout',
                    'dmin': round(float(bd_all[i]), 3),
                    'd_p3': round(d_p3, 3),
                    'd_p5': round(d_p5, 3),
                    'other_d': round(float(od_all[i]), 2),
                    'passes_dep_filter': passes_dep_filter,
                    'rel_pre_px': round(rel_pre, 3),
                    'rel_post_px': round(rel_post, 3),
                    'abs_vb_pre_px': round(abs_vb_pre, 3),
                    'abs_vb_post_px': round(abs_vb_post, 3),
                    'abs_vp_pre_px': round(abs_vp_pre, 3),
                    'abs_vp_post_px': round(abs_vp_post, 3),
                    'rebound': int(res['v_sep_out'] > 0.02),
                    **{k: (None if (isinstance(v, float) and not np.isfinite(v)) else (round(float(v), 5) if isinstance(v, float) else v)) for k, v in res.items()},
                    'traj': traj,
                })

    events.sort(key=lambda e: e['frame'])
    df = pd.DataFrame([{k: v for k, v in e.items() if k != 'traj'} for e in events])
    dev_df = df[df['split'] == 'dev']
    hold_df = df[df['split'] == 'holdout']
    dev_df.to_csv(OUT_DIR / 'passive_corpus_dev.csv', index=False)
    hold_df.to_csv(OUT_DIR / 'passive_corpus_holdout.csv', index=False)
    (OUT_DIR / 'passive_corpus_dev.json').write_text(
        json.dumps([e for e in events if e['split'] == 'dev'], indent=2), encoding='utf-8'
    )
    (OUT_DIR / 'passive_corpus_holdout.json').write_text(
        json.dumps([e for e in events if e['split'] == 'holdout'], indent=2), encoding='utf-8'
    )

    print(f'\nTotal unbiased passive contacts: {len(df)} (dev={len(dev_df)}, holdout={len(hold_df)})')
    print(f'Passes departures.py (d+3>=15 & d+5>=24): {df["passes_dep_filter"].sum()} / {len(df)} ({100*df["passes_dep_filter"].mean():.1f}%)')
    for label, sub in [('ALL UNBIASED', df), ('DEV (f<26000)', dev_df), ('DEP-FILTERED SUBSET', df[df['passes_dep_filter'] == 1]), ('NON-DEP SUBSET', df[df['passes_dep_filter'] == 0])]:
        if len(sub) == 0:
            continue
        bop = sub[sub['ball_onto_player'] == 1]
        print(f'\n[{label}] N={len(sub)} (bop={len(bop)}):')
        print(f"  rel_post_px={sub['rel_post_px'].median():.2f}  abs_vb_post_px={sub['abs_vb_post_px'].median():.2f}  abs_vp_post_px={sub['abs_vp_post_px'].median():.2f}")
        print(f"  alpha_ball={sub['alpha_ball'].median():.3f}  alpha_player={sub['alpha_player'].median():.3f}  rebound%={100*sub['rebound'].mean():.1f}%")
        if len(bop):
            print(f"  bop: alpha_ball={bop['alpha_ball'].median():.3f}  e_obs={bop['e_obs'].median():.3f}  rebound%={100*bop['rebound'].mean():.1f}%")


if __name__ == '__main__':
    main()
