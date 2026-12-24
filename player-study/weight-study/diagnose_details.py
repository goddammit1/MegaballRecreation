"""Supplemental diagnostics: cluster attrition, ball-study 54 contact kinematics,
wall-bounce EMA/window effects, and POV vs Y dribble/contact comparison."""
import json
from pathlib import Path
import sys
import numpy as np
import pandas as pd

STUDY_DIR = Path(__file__).resolve().parent
ROOT = STUDY_DIR.parents[1]
sys.path.insert(0, str(STUDY_DIR))
sys.path.insert(0, str(ROOT / 'player-study' / 'blind'))

import analyze_ball_weight as aw
import ball_sensitivity as bs

y_ticks = aw.load_y_clock()
_, y_frames_dict, _ = aw.load_y_full_tracks(y_ticks)
tks_sorted = sorted(y_frames_dict.keys())
b_near = []
for tk in tks_sorted:
    info = y_frames_dict[tk]
    if info['ball'] is None or len(info['players']) == 0:
        continue
    ds = np.linalg.norm(info['players'][:, :2] - info['ball'], axis=1)
    j = int(np.argmin(ds))
    if ds[j] <= 55.0:
        b_near.append((tk, ds[j], info['ball'][0], info['ball'][1], info['players'][j, 0], info['players'][j, 1], info['players'][j, 2]))

clusters, cur = [], []
for r in b_near:
    if cur and r[0] - cur[-1][0] > 8:
        clusters.append(cur)
        cur = [r]
    else:
        cur.append(r)
if cur:
    clusters.append(cur)

reasons = {'wall': 0, 'short_ts': 0, 'pre_post_count': 0, 'fit_err': 0, 'd0_range': 0, 'v_close': 0, 'ok': 0}
for cl in clusters:
    best = min(cl, key=lambda r: r[1])
    tk0, dmin, bx0, by0, px0, py0, tm0 = best
    if abs(bx0) > aw.HALF_W - 35 or abs(by0) > aw.HALF_H - 35:
        reasons['wall'] += 1
        continue
    matched_p = {tk0: np.array([px0, py0])}
    for step_dir in [-1, 1]:
        cur_tk = tk0
        cur_p = np.array([px0, py0])
        for dt_s in range(1, 9):
            tk_q = tk0 + step_dir * dt_s
            info = y_frames_dict.get(tk_q)
            if info is None or len(info['players']) == 0:
                continue
            same = info['players'][info['players'][:, 2] == tm0, :2]
            if len(same) == 0:
                continue
            ds = np.linalg.norm(same - cur_p, axis=1)
            j = int(np.argmin(ds))
            if ds[j] / abs(tk_q - cur_tk) <= 7.5:
                cur_p = same[j]
                cur_tk = tk_q
                matched_p[tk_q] = cur_p
    b_pts, p_pts, ts = [], [], []
    for tk_q in range(tk0 - 8, tk0 + 9):
        info = y_frames_dict.get(tk_q)
        if info is None or info['ball'] is None or tk_q not in matched_p:
            continue
        ts.append((tk_q - tk0) / 60.0)
        b_pts.append(info['ball'])
        p_pts.append(matched_p[tk_q])
    if len(ts) < 9:
        reasons['short_ts'] += 1
        continue
    ts = np.array(ts)
    b_pts = np.array(b_pts)
    p_pts = np.array(p_pts)
    pre = (ts >= -0.135) & (ts <= -0.018)
    post = (ts >= 0.018) & (ts <= 0.135)
    if pre.sum() < 3 or post.sum() < 3 or np.ptp(ts[pre]) < 0.03 or np.ptp(ts[post]) < 0.03:
        reasons['pre_post_count'] += 1
        continue
    xb, vb_in, e1 = aw.fit_line(aw.path_exp(ts[pre], 1.33), b_pts[pre])
    _, vb_out, e2 = aw.fit_line(aw.path_exp(ts[post], 1.33), b_pts[post])
    xp, vp_in, e3 = aw.fit_line(ts[pre], p_pts[pre])
    _, vp_out, e4 = aw.fit_line(ts[post], p_pts[post])
    if max(e1, e2, e3, e4) > 2.5:
        reasons['fit_err'] += 1
        continue
    d0 = np.linalg.norm(xb - xp)
    if d0 < 20 or d0 > 70:
        reasons['d0_range'] += 1
        continue
    n = (xb - xp) / d0
    vc = ((vp_in - vb_in) @ n) / aw.W
    if vc < 0.025:
        reasons['v_close'] += 1
        continue
    reasons['ok'] += 1
print('391 cluster breakdown:', reasons)

# Check ball-study 54 contacts (Y, 1, g) kinematics
meta = pd.read_csv(ROOT / 'player-study' / 'events.csv')
meta = meta[meta['type'] == 'ball'].set_index('id')
rec_bs = {src: bs.recording(src) for src in 'Y1g'}
bs_events = [e for src, d in rec_bs.items() for e in bs.pairs(src, d, meta, 'rims')]
bs_kin = []
for ev in bs_events:
    src, frame, key, dmin, closing_px, err, x, v, y, u, b_tr, p_tr = ev
    n_vec = (x - y) / np.linalg.norm(x - y)
    t_post = np.arange(1, 7) / 60.0
    _, vb_out, _ = aw.fit_line(aw.path_exp(t_post, 1.33), b_tr[2:])
    _, vp_out, _ = aw.fit_line(t_post, p_tr[2:])
    vbn_in = (v @ n_vec) / aw.W * np.exp(-1.33 * 2 / 60.0)
    vpn_in = (u @ n_vec) / aw.W
    vbn_out = (vb_out @ n_vec) / aw.W
    vpn_out = (vp_out @ n_vec) / aw.W
    vc = vpn_in - vbn_in
    bs_kin.append({
        'src': src, 'dmin': dmin, 'v_close': vc,
        'alpha_ball': (vbn_out - vbn_in) / vc,
        'alpha_player': -(vpn_out - vpn_in) / vc,
        'e_obs': (vbn_out - vpn_out) / vc,
        'rebound': int((vbn_out - vpn_out) > 0.02),
        'bop': int(abs(vbn_in) > abs(vpn_in) and vbn_in < -0.02),
    })
bk = pd.DataFrame(bs_kin)
print('\nball-study 54 contacts (Y,1,g) kinematics:')
for name, sub in [('all_54', bk), ('Y_26', bk[bk.src == 'Y']), ('1g_28', bk[bk.src != 'Y']),
                  ('bop', bk[bk.bop == 1]), ('pob', bk[bk.bop == 0])]:
    print(f'  {name:8s}: N={len(sub):2d} alpha_b={sub.alpha_ball.median():.3f} '
          f'e_obs={sub.e_obs.median():.3f} alpha_p={sub.alpha_player.median():.3f} '
          f'reb={100*sub.rebound.mean():.1f}% dmin={sub.dmin.median():.2f}')
