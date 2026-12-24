"""Measure ball braking time, momentum-change resistance, dribble cut lag, and player
turn/reversal response rates across Reference recordings and Prototype presets (base, m8_e25).

Read-only with respect to game/prototype code. Outputs CSVs and direction_summary.json
inside player-study/weight-study/.
"""
from __future__ import annotations

import gzip
import json
from pathlib import Path
import sys
import numpy as np
import pandas as pd

STUDY_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(STUDY_DIR))
import analyze_ball_weight as aw

norm = np.linalg.norm
W = aw.W
HALF_W = aw.HALF_W
HALF_H = aw.HALF_H


def build_ref_y_ball_series(ball_rec, y_frames_dict):
    """Unified 60 Hz Ref_Y ball trajectory fusing ball_Y.csv.gz and accel_rings ball."""
    by_map = {}
    for r in ball_rec['Y'].itertuples():
        by_map[int(r.tick)] = (int(r.block), float(r.bx), float(r.by))
    for tk, info in y_frames_dict.items():
        if tk not in by_map and info['ball'] is not None:
            by_map[int(tk)] = (int(info['frame'] // 900), float(info['ball'][0]), float(info['ball'][1]))
    tks = np.array(sorted(by_map.keys()), dtype=int)
    blks = np.array([by_map[t][0] for t in tks], dtype=int)
    xy = np.array([[by_map[t][1], by_map[t][2]] for t in tks], dtype=float)
    return tks, blks, xy


def load_sim_series(sim_matches_list, use_disp=False):
    out = []
    for m_idx, m in enumerate(sim_matches_list):
        arr = m['ticks']
        tks = np.arange(len(arr), dtype=int)
        blks = np.full(len(arr), m_idx, dtype=int)
        xy = np.array([[r[4], r[5]] if use_disp else [r[0], r[1]] for r in arr], dtype=float)
        kicks = np.array([r[6] for r in arr], dtype=int)
        players = [np.array([[p[0], p[1]] for p in r[10]], dtype=float) for r in arr]
        out.append((m_idx, tks, blks, xy, kicks, players))
    return out


# ==============================================================================
# PART 1: BALL DIRECTION REVERSALS & SHARP CUTS (BRAKING TIME & STEP PROFILE)
# ==============================================================================
def scan_direction_reversals(series_list, dataset_name, y_frames_dict=None):
    """series_list: list of (id, tks, blks, xy, kicks_or_None, players_or_None)"""
    events = []
    step_offsets = np.arange(-5, 8)  # -5.5 .. +7.5 (k = -5..7 -> k+0.5? actually k=-6..+7 -> k+0.5)
    k_list = list(range(-6, 8))

    for _, tks, blks, xy, kicks, players in series_list:
        tk_to_idx = {int(t): idx for idx, t in enumerate(tks)}
        # Step speeds along sequence where dt==1
        used_tk = -999
        for i in range(6, len(tks) - 7):
            tk0 = int(tks[i])
            if tk0 - used_tk < 15:
                continue
            bx0, by0 = xy[i]
            if abs(bx0) > HALF_W - 40.0 or abs(by0) > HALF_H - 40.0:
                continue
            # Check pre/post windows centered around tk0
            sel = (tks >= tk0 - 8) & (tks <= tk0 + 8)
            st = tks[sel]
            sxy = xy[sel]
            t_rel = (st - tk0) / 60.0
            pre_m = (t_rel >= -0.135) & (t_rel <= -0.030)
            post_m = (t_rel >= 0.030) & (t_rel <= 0.135)
            if pre_m.sum() < 3 or post_m.sum() < 3:
                continue
            if np.ptp(t_rel[pre_m]) < 0.04 or np.ptp(t_rel[post_m]) < 0.04:
                continue
            _, v_pre, e1 = aw.fit_line(aw.path_exp(t_rel[pre_m], 1.33), sxy[pre_m])
            _, v_post, e2 = aw.fit_line(aw.path_exp(t_rel[post_m], 1.33), sxy[post_m])
            if max(e1, e2) > 2.2:
                continue
            sp_pre = float(norm(v_pre) / W)
            sp_post = float(norm(v_post) / W)
            if sp_pre < 0.06 or sp_post < 0.06:
                continue
            u_old = v_pre / norm(v_pre)
            u_new = v_post / norm(v_post)
            cos_ang = float(np.clip(u_old @ u_new, -1.0, 1.0))
            ang_deg = float(np.degrees(np.arccos(cos_ang)))
            if ang_deg < 60.0:
                continue

            # Center vertex tk0 at minimum local step speed (or closest player contact within ±2 ticks)
            best_tk = tk0
            best_spd = 999.0
            for cand in range(tk0 - 2, tk0 + 3):
                if cand in tk_to_idx and (cand + 1) in tk_to_idx:
                    sp_c = norm(xy[tk_to_idx[cand + 1]] - xy[tk_to_idx[cand]])
                    if sp_c < best_spd:
                        best_spd = sp_c
                        best_tk = cand
            tk0 = best_tk
            if tk0 - used_tk < 15:
                continue
            # Check wall clearance at refined tk0
            if tk0 not in tk_to_idx:
                continue
            i_ref = tk_to_idx[tk0]
            if abs(xy[i_ref, 0]) > HALF_W - 40.0 or abs(xy[i_ref, 1]) > HALF_H - 40.0:
                continue

            # Recompute pre/post cleanly around refined tk0
            sel = (tks >= tk0 - 8) & (tks <= tk0 + 8)
            st = tks[sel]
            sxy = xy[sel]
            t_rel = (st - tk0) / 60.0
            pre_m = (t_rel >= -0.135) & (t_rel <= -0.030)
            post_m = (t_rel >= 0.030) & (t_rel <= 0.135)
            if pre_m.sum() < 3 or post_m.sum() < 3:
                continue
            _, v_pre, e1 = aw.fit_line(aw.path_exp(t_rel[pre_m], 1.33), sxy[pre_m])
            _, v_post, e2 = aw.fit_line(aw.path_exp(t_rel[post_m], 1.33), sxy[post_m])
            if max(e1, e2) > 2.2:
                continue
            sp_pre = float(norm(v_pre) / W)
            sp_post = float(norm(v_post) / W)
            if sp_pre < 0.06 or sp_post < 0.06:
                continue
            u_old = v_pre / norm(v_pre)
            u_new = v_post / norm(v_post)
            ang_deg = float(np.degrees(np.arccos(np.clip(u_old @ u_new, -1.0, 1.0))))
            if ang_deg < 60.0:
                continue

            # Check player proximity & ground-truth kick
            min_pd = 999.0
            if y_frames_dict is not None:
                for dt_k in range(-2, 3):
                    info = y_frames_dict.get(tk0 + dt_k)
                    if info is not None and len(info['players']) > 0:
                        min_pd = min(min_pd, float(norm(info['players'][:, :2] - xy[i_ref], axis=1).min()))
            elif players is not None:
                for dt_k in range(-2, 3):
                    if 0 <= i_ref + dt_k < len(players):
                        min_pd = min(min_pd, float(norm(players[i_ref + dt_k] - xy[i_ref], axis=1).min()))

            gt_kick = int(kicks[max(0, i_ref - 2):min(len(kicks), i_ref + 3)].any()) if kicks is not None else -1

            # Uninterpolated 1-tick step vectors at k = -6..+7 (center at (k + 0.5)/60 s)
            v_old_steps = {}
            v_new_steps = {}
            spd_steps = {}
            for k in k_list:
                if (tk0 + k) in tk_to_idx and (tk0 + k + 1) in tk_to_idx:
                    dv = (xy[tk_to_idx[tk0 + k + 1]] - xy[tk_to_idx[tk0 + k]]) * 60.0 / W
                    v_old_steps[k] = float((dv @ u_old) / sp_pre)
                    v_new_steps[k] = float((dv @ u_new) / sp_post)
                    spd_steps[k] = float(norm(dv) / sp_pre)
                else:
                    v_old_steps[k] = np.nan
                    v_new_steps[k] = np.nan
                    spd_steps[k] = np.nan

            # Per-event timing metrics on step curve (interpolated over available steps in [-5..+6])
            avail_k = [k for k in range(-5, 7) if np.isfinite(v_old_steps[k])]
            if len(avail_k) < 6:
                continue
            ts_s = (np.array(avail_k) + 0.5) * 1000.0 / 60.0
            vo_s = np.array([v_old_steps[k] for k in avail_k])
            vn_s = np.array([v_new_steps[k] for k in avail_k])
            sp_s = np.array([spd_steps[k] for k in avail_k])

            # t_brake_ms: for reversals >= 120 deg, time from crossing below 0.8 to crossing <= 0
            t_brake = np.nan
            if ang_deg >= 120.0:
                t_80 = np.nan
                t_0 = np.nan
                for idx_s in range(len(ts_s) - 1):
                    if np.isnan(t_80) and vo_s[idx_s] >= 0.8 >= vo_s[idx_s + 1] and vo_s[idx_s] > vo_s[idx_s + 1]:
                        frac = (vo_s[idx_s] - 0.8) / (vo_s[idx_s] - vo_s[idx_s + 1])
                        t_80 = ts_s[idx_s] + frac * (ts_s[idx_s + 1] - ts_s[idx_s])
                    if np.isnan(t_0) and vo_s[idx_s] >= 0.0 >= vo_s[idx_s + 1] and vo_s[idx_s] > vo_s[idx_s + 1]:
                        frac = vo_s[idx_s] / (vo_s[idx_s] - vo_s[idx_s + 1])
                        t_0 = ts_s[idx_s] + frac * (ts_s[idx_s + 1] - ts_s[idx_s])
                if np.isfinite(t_80) and np.isfinite(t_0) and t_0 >= t_80:
                    t_brake = float(t_0 - t_80)

            # t_rise_ms: time for v_new to rise from 0.1 to 0.85
            t_10 = np.nan
            t_85 = np.nan
            for idx_s in range(len(ts_s) - 1):
                if np.isnan(t_10) and vn_s[idx_s] <= 0.1 <= vn_s[idx_s + 1] and vn_s[idx_s + 1] > vn_s[idx_s]:
                    frac = (0.1 - vn_s[idx_s]) / (vn_s[idx_s + 1] - vn_s[idx_s])
                    t_10 = ts_s[idx_s] + frac * (ts_s[idx_s + 1] - ts_s[idx_s])
                if np.isnan(t_85) and vn_s[idx_s] <= 0.85 <= vn_s[idx_s + 1] and vn_s[idx_s + 1] > vn_s[idx_s]:
                    frac = (0.85 - vn_s[idx_s]) / (vn_s[idx_s + 1] - vn_s[idx_s])
                    t_85 = ts_s[idx_s] + frac * (ts_s[idx_s + 1] - ts_s[idx_s])
            t_rise = float(t_85 - t_10) if (np.isfinite(t_10) and np.isfinite(t_85) and t_85 >= t_10) else np.nan

            # v_old residual around +50ms (k=2,3) and +100ms (k=5,6)
            v50_vals = [v_old_steps[k] for k in (2, 3) if np.isfinite(v_old_steps[k])]
            v100_vals = [v_old_steps[k] for k in (5, 6) if np.isfinite(v_old_steps[k])]
            v_old_50 = float(np.mean(v50_vals)) if v50_vals else np.nan
            v_old_100 = float(np.mean(v100_vals)) if v100_vals else np.nan
            mid_mask = (np.array(avail_k) >= -3) & (np.array(avail_k) <= 3)
            v_min_ratio = float(np.min(sp_s[mid_mask])) if mid_mask.any() else np.nan

            used_tk = tk0
            row = {
                'dataset': dataset_name,
                'tick': tk0,
                'block': int(blks[i_ref]),
                'ang_deg': ang_deg,
                'is_reversal': int(ang_deg >= 120.0),
                'sp_pre': sp_pre,
                'sp_post': sp_post,
                'speed_ratio': sp_post / sp_pre,
                'min_player_d': float(min_pd),
                'gt_kick': gt_kick,
                't_brake_ms': t_brake,
                't_rise_ms': t_rise,
                'v_old_50ms': float(v_old_50) if np.isfinite(v_old_50) else np.nan,
                'v_old_100ms': float(v_old_100) if np.isfinite(v_old_100) else np.nan,
                'v_min_ratio': v_min_ratio,
            }
            for k in k_list:
                row[f'vo_{k}'] = v_old_steps[k]
                row[f'vn_{k}'] = v_new_steps[k]
                row[f'sp_{k}'] = spd_steps[k]
            events.append(row)
    return events


# ==============================================================================
# PART 2: MOMENTUM RESISTANCE ON KICKS & FAST REDIRECTS
# ==============================================================================
def scan_kick_asymmetry(series_list, pov_data, y_frames_dict):
    rows = []

    def analyze_seq(tks, blks, bxy, pxy_closest_fn, hz, dataset_name, min_jump=0.18):
        out = []
        used = -999
        win = 0.14 if hz == 60.0 else 0.22
        inner = 0.025 if hz == 60.0 else 0.035
        for i in range(3, len(tks) - 3):
            tk0 = int(tks[i])
            if tk0 - used < round(0.30 * hz):
                continue
            if abs(bxy[i, 0]) > HALF_W - 40.0 or abs(bxy[i, 1]) > HALF_H - 40.0:
                continue
            t_rel = (tks - tk0) / hz
            sel = (t_rel >= -win) & (t_rel <= win)
            st = t_rel[sel]
            sxy = bxy[sel]
            pre = (st >= -win) & (st <= -inner)
            post = (st >= inner) & (st <= win)
            if pre.sum() < 3 or post.sum() < 3:
                continue
            if np.ptp(st[pre]) < 0.04 or np.ptp(st[post]) < 0.04:
                continue
            xb, v_in, e1 = aw.fit_line(aw.path_exp(st[pre], 1.33), sxy[pre])
            xb_p, v_out, e2 = aw.fit_line(aw.path_exp(st[post], 1.33), sxy[post])
            if max(e1, e2) > 2.2:
                continue
            dv = norm(v_out - v_in) / W
            if dv < min_jump:
                continue
            p_pos = pxy_closest_fn(i, tk0, xb)
            if p_pos is None:
                continue
            d0 = float(norm(xb - p_pos))
            if d0 > 65.0 or d0 < 15.0:
                continue
            n = (xb - p_pos) / d0
            t_vec = np.array([-n[1], n[0]])
            vin_n = float((v_in @ n) / W)
            vout_n = float((v_out @ n) / W)
            vin_t = float((v_in @ t_vec) / W)
            vout_t = float((v_out @ t_vec) / W)
            dvn = vout_n - vin_n
            if dvn < 0.14:
                continue
            used = tk0
            out.append({
                'dataset': dataset_name,
                'tick': tk0,
                'block': int(blks[i]),
                'd0': d0,
                'dv_mag': float(dv),
                'vin_n': vin_n,
                'vout_n': vout_n,
                'dvn': dvn,
                'vin_t': vin_t,
                'vout_t': vout_t,
                'et': float(vout_t / vin_t) if abs(vin_t) >= 0.05 else np.nan,
                'regime': 'head_on' if vin_n < -0.04 else ('follow' if vin_n > 0.04 else 'neutral'),
            })
        return out

    # Ref Y
    for _, tks, blks, xy, _, _ in series_list['ref_Y']:
        def pfn_y(i, tk0, xb):
            info = y_frames_dict.get(tk0)
            if info is None or len(info['players']) == 0:
                return None
            ds = norm(info['players'][:, :2] - xb, axis=1)
            return info['players'][int(np.argmin(ds)), :2]
        rows.extend(analyze_seq(tks, blks, xy, pfn_y, 60.0, 'ref_Y'))

    # Ref POV (1, g)
    for src, df in pov_data.items():
        tks = df['tick'].to_numpy()
        blks = df['block'].to_numpy()
        bxy = df[['bx', 'by']].to_numpy()
        pxy = df[['px_c', 'py_c']].to_numpy()
        rows.extend(analyze_seq(tks, blks, bxy, lambda i, tk0, xb, p=pxy: p[i], 25.0, f'ref_pov_{src}'))

    # Sim base & m8_e25
    for ds_name in ['base_raw', 'm8_e25_raw']:
        for _, tks, blks, xy, kicks, players in series_list[ds_name]:
            def pfn_sim(i, tk0, xb, pls=players):
                ds = norm(pls[i] - xb, axis=1)
                return pls[i][int(np.argmin(ds))]
            rows.extend(analyze_seq(tks, blks, xy, pfn_sim, 60.0, ds_name))

    return pd.DataFrame(rows)


# ==============================================================================
# PART 3: DRIBBLE CUTS & REVERSALS — BALL ANGULAR LAG & RESIDUAL DRIFT
# ==============================================================================
def scan_dribble_cuts(y_tracks, y_frames_dict, pov_data, sim_dict):
    rows = []

    def analyze_tracks(tracks_iter, hz, ds_name):
        k_pre = round(0.133 * hz)
        k_post_start = round(0.133 * hz)
        k_post_end = round(0.25 * hz)
        for pid, tr_rows in tracks_iter:
            arr = np.array(tr_rows, dtype=float)
            tks = arr[:, 1].astype(int)
            for seg in np.split(arr, np.flatnonzero(np.diff(tks) > 2) + 1):
                if len(seg) < k_pre + k_post_end + 2:
                    continue
                u_tks = np.arange(int(seg[0, 1]), int(seg[-1, 1]) + 1)
                cols = np.column_stack([np.interp(u_tks, seg[:, 1], seg[:, c]) for c in range(seg.shape[1])])
                px, py, bd, od, bx, by, blks = cols[:, 2], cols[:, 3], cols[:, 4], cols[:, 5], cols[:, 6], cols[:, 7], cols[:, 8]
                used = -999
                for i in range(k_pre, len(u_tks) - k_post_end):
                    if i - used < round(0.35 * hz):
                        continue
                    if np.max(bd[i - round(0.10 * hz):i + round(0.20 * hz) + 1]) > 72.0:
                        continue
                    if np.min(od[i - round(0.10 * hz):i + round(0.20 * hz) + 1]) < 95.0:
                        continue
                    vp_pre = np.array([px[i] - px[i - k_pre], py[i] - py[i - k_pre]]) / (k_pre / hz) / W
                    vp_post = np.array([px[i + k_post_end] - px[i + k_post_start], py[i + k_post_end] - py[i + k_post_start]]) / ((k_post_end - k_post_start) / hz) / W
                    sp_pre, sp_post = norm(vp_pre), norm(vp_post)
                    if sp_pre < 0.06 or sp_post < 0.05:
                        continue
                    u_old, u_new = vp_pre / sp_pre, vp_post / sp_post
                    ang = float(np.degrees(np.arccos(np.clip(u_old @ u_new, -1.0, 1.0))))
                    if ang < 45.0:
                        continue
                    used = i
                    # Ball velocity at +67ms ([+33..+100]), +133ms ([+100..+167]), +200ms ([+167..+233])
                    rec = {
                        'dataset': ds_name,
                        'block': int(blks[i]),
                        'ang_deg': ang,
                        'd_max': float(np.max(bd[i:i + round(0.20 * hz) + 1])),
                    }
                    for label, t_a, t_b in [('67', 0.033, 0.10), ('133', 0.10, 0.167), ('200', 0.167, 0.233)]:
                        ia = min(len(u_tks) - 1, i + max(1, round(t_a * hz)))
                        ib = min(len(u_tks) - 1, i + max(2, round(t_b * hz)))
                        if ib <= ia:
                            rec[f'lag_{label}'] = np.nan
                            rec[f'drift_old_{label}'] = np.nan
                        else:
                            vb = np.array([bx[ib] - bx[ia], by[ib] - by[ia]]) / ((ib - ia) / hz) / W
                            if norm(vb) > 0.015:
                                rec[f'lag_{label}'] = float(np.degrees(np.arccos(np.clip((vb / norm(vb)) @ u_new, -1.0, 1.0))))
                            else:
                                rec[f'lag_{label}'] = np.nan
                            rec[f'drift_old_{label}'] = float((vb @ u_old) / sp_pre)
                    rows.append(rec)

    y_tr_list = []
    for pid, r_list in y_tracks.items():
        enr = []
        for f, tk, px, py, tm, bd, od in r_list:
            info = y_frames_dict.get(tk)
            if info is None or info['ball'] is None:
                continue
            enr.append((f, tk, px, py, bd, od, info['ball'][0], info['ball'][1], f // 900))
        if len(enr) >= 24:
            y_tr_list.append((pid, enr))
    analyze_tracks(y_tr_list, 60.0, 'ref_Y')

    for src, df in pov_data.items():
        pov_rows = [(int(r.f), int(r.tick), float(r.px_c), float(r.py_c),
                     float(np.hypot(r.bx - r.px_c, r.by - r.py_c)), 999.0, float(r.bx), float(r.by), int(r.block))
                    for r in df.itertuples()]
        analyze_tracks([(f'pov_{src}', pov_rows)], 25.0, f'ref_pov_{src}')

    for ds_name, matches_list in sim_dict.items():
        sim_tr = []
        for m_idx, m in enumerate(matches_list):
            arr = m['ticks']
            for p_idx in range(6):
                r_p = []
                for tk, row in enumerate(arr):
                    bx, by = row[0], row[1]
                    pls = row[10]
                    px, py = pls[p_idx][0], pls[p_idx][1]
                    od = min(np.hypot(px - pls[j][0], py - pls[j][1]) for j in range(6) if j != p_idx)
                    r_p.append((tk, tk, px, py, np.hypot(bx - px, by - py), od, bx, by, m_idx))
                sim_tr.append((f'{m_idx}_{p_idx}', r_p))
        analyze_tracks(sim_tr, 60.0, ds_name)

    return pd.DataFrame(rows)


# ==============================================================================
# PART 4: PLAYER FREE-RUNNING TURN & REVERSAL RESPONSE RATES
# ==============================================================================
def scan_player_turns(y_tracks, sim_dict):
    grid_k = np.arange(6.0, 45.1, 0.5)
    t_grid = np.arange(-10, 18) / 60.0  # 28 ticks
    onset_grid = np.arange(-5.0, 4.01, 0.25) / 60.0  # 37 onsets
    elapsed = np.maximum(0.0, t_grid[None, None, :] - onset_grid[None, :, None])
    tau = 1.0 / grid_k[:, None, None]
    resp = elapsed + tau * np.expm1(-elapsed / tau)  # (K, O, 28)

    rows = []

    def analyze_player_tracks(tracks_iter, ds_name, err_limit):
        for pid, tr_rows in tracks_iter:
            arr = np.array(tr_rows, dtype=float)
            tks = arr[:, 1].astype(int)
            for seg in np.split(arr, np.flatnonzero(np.diff(tks) > 2) + 1):
                if len(seg) < 28:
                    continue
                u_tks = np.arange(int(seg[0, 1]), int(seg[-1, 1]) + 1)
                cols = np.column_stack([np.interp(u_tks, seg[:, 1], seg[:, c]) for c in range(seg.shape[1])])
                px, py, bd, od, blks = cols[:, 2], cols[:, 3], cols[:, 4], cols[:, 5], cols[:, 6]
                used = -999
                for i in range(10, len(u_tks) - 18):
                    if i - used < 22:
                        continue
                    w_xy = np.column_stack([px[i - 10:i + 18], py[i - 10:i + 18]])
                    if np.min(bd[i - 10:i + 18]) < 100.0 or np.min(od[i - 10:i + 18]) < 80.0:
                        continue
                    if (np.abs(w_xy) > [HALF_W - 55.0, HALF_H - 55.0]).any():
                        continue
                    # Check 8-tick straight pre & 9-tick straight post
                    _, v_pre, e1 = aw.fit_line(t_grid[:8], w_xy[:8])
                    _, v_post, e2 = aw.fit_line(t_grid[-9:], w_xy[-9:])
                    if max(e1, e2) > err_limit:
                        continue
                    sp_pre, sp_post = float(norm(v_pre) / W), float(norm(v_post) / W)
                    if sp_pre < 0.075 or sp_post < 0.075:
                        continue
                    u_old = v_pre / norm(v_pre)
                    u_new = v_post / norm(v_post)
                    ang = float(np.degrees(np.arccos(np.clip(u_old @ u_new, -1.0, 1.0))))
                    if ang < 60.0:
                        continue

                    # 2D vector exponential fit:
                    # p(t) = p0 + v_pre * t + (v_post - v_pre) * resp(k, onset, t)
                    # Eliminate p0 analytically across the fitted window [-5..+12] -> indices 5..23
                    fit_sl = slice(5, 23)
                    dv_vec = v_post - v_pre  # (2,)
                    # Pred without p0: (K, O, 28, 2)
                    pred = (v_pre[None, None, None, :] * t_grid[None, None, :, None] +
                            dv_vec[None, None, None, :] * resp[:, :, :, None])
                    diff = w_xy[None, None, :, :] - pred
                    p0 = diff[:, :, :8, :].mean(axis=2, keepdims=True)  # anchor on pre-asymptote
                    res2 = np.sum((diff - p0) ** 2, axis=-1)  # (K, O, 28)
                    mse = res2[:, :, fit_sl].mean(axis=2)  # (K, O)
                    ik, io = np.unravel_index(np.argmin(mse), mse.shape)
                    if io == 0 or io == len(onset_grid) - 1 or mse[ik, io] > err_limit ** 2 * 2.5:
                        continue

                    # Direct t_stop_ms on reversals >= 135 deg
                    t_stop = np.nan
                    if ang >= 135.0:
                        steps = np.diff(w_xy[5:23], axis=0) * 60.0 / W
                        vo = (steps @ u_old) / sp_pre
                        ts_s = (np.arange(-5, 12) + 0.5) * 1000.0 / 60.0
                        t80 = t0 = np.nan
                        for idx_s in range(len(vo) - 1):
                            if np.isnan(t80) and vo[idx_s] >= 0.8 >= vo[idx_s + 1] and vo[idx_s] > vo[idx_s + 1]:
                                t80 = ts_s[idx_s] + ((vo[idx_s] - 0.8) / (vo[idx_s] - vo[idx_s + 1])) * (ts_s[idx_s + 1] - ts_s[idx_s])
                            if np.isnan(t0) and vo[idx_s] >= 0.0 >= vo[idx_s + 1] and vo[idx_s] > vo[idx_s + 1]:
                                t0 = ts_s[idx_s] + (vo[idx_s] / (vo[idx_s] - vo[idx_s + 1])) * (ts_s[idx_s + 1] - ts_s[idx_s])
                        if np.isfinite(t80) and np.isfinite(t0) and t0 >= t80:
                            t_stop = float(t0 - t80)

                    used = i
                    rows.append({
                        'dataset': ds_name,
                        'block': int(blks[i]),
                        'ang_deg': ang,
                        'kind': 'reverse_135_180' if ang >= 135.0 else 'turn_60_135',
                        'sp_pre': sp_pre,
                        'sp_post': sp_post,
                        'k_fit': float(grid_k[ik]),
                        'rmse_px': float(np.sqrt(mse[ik, io])),
                        't_stop_ms': t_stop,
                    })

    y_list = [(pid, [(f, tk, px, py, bdist if np.isfinite(bdist) else 999.0, odist, f // 900)
                     for f, tk, px, py, tm, bdist, odist in r_list])
              for pid, r_list in y_tracks.items() if len(r_list) >= 28]
    analyze_player_tracks(y_list, 'ref_Y', err_limit=1.2)

    for ds_name, matches_list in sim_dict.items():
        sim_tr = []
        for m_idx, m in enumerate(matches_list):
            arr = m['ticks']
            for p_idx in range(6):
                r_p = []
                for tk, row in enumerate(arr):
                    bx, by = row[0], row[1]
                    pls = row[10]
                    px, py = pls[p_idx][0], pls[p_idx][1]
                    od = min(np.hypot(px - pls[j][0], py - pls[j][1]) for j in range(6) if j != p_idx)
                    r_p.append((tk, tk, px, py, np.hypot(bx - px, by - py), od, m_idx))
                sim_tr.append((f'{m_idx}_{p_idx}', r_p))
        analyze_player_tracks(sim_tr, ds_name, err_limit=0.5)

    return pd.DataFrame(rows)


def main():
    print('Loading Ref tracks and Preset sims (base, m8_e25)...')
    y_ticks = aw.load_y_clock()
    ball_rec = aw.load_reference_ball_recordings(y_ticks)
    _, y_frames_dict, y_tracks = aw.load_y_full_tracks(y_ticks)
    pov_data = aw.load_pov_player_ball()
    with gzip.open(STUDY_DIR / 'preset_sims.json.gz', 'rt', encoding='utf-8') as fh:
        preset_sims = json.load(fh)

    tks_y, blks_y, xy_y = build_ref_y_ball_series(ball_rec, y_frames_dict)
    series_dict = {
        'ref_Y': [(0, tks_y, blks_y, xy_y, None, None)],
        'base_raw': load_sim_series(preset_sims['presets']['base'], use_disp=False),
        'base_disp': load_sim_series(preset_sims['presets']['base'], use_disp=True),
        'm8_e25_raw': load_sim_series(preset_sims['presets']['m8_e25'], use_disp=False),
        'm8_e25_disp': load_sim_series(preset_sims['presets']['m8_e25'], use_disp=True),
    }

    # --- PART 1 ---
    print('\n=== PART 1: Ball Direction Reversals & Sharp Cuts ===')
    rev_rows = []
    for ds_name, slist in series_dict.items():
        rev_rows.extend(scan_direction_reversals(slist, ds_name, y_frames_dict if ds_name == 'ref_Y' else None))
    rev_df = pd.DataFrame(rev_rows)
    rev_df.to_csv(STUDY_DIR / 'direction_reversals.csv', index=False, float_format='%.5f')

    p1_summary = {}
    for ds_name in ['ref_Y', 'base_raw', 'base_disp', 'm8_e25_raw', 'm8_e25_disp']:
        for sub_name, mask in [
            ('all_cuts_ge60', (rev_df['dataset'] == ds_name)),
            ('reversals_ge120', (rev_df['dataset'] == ds_name) & (rev_df['is_reversal'] == 1)),
            ('passive_rev_ge120', (rev_df['dataset'] == ds_name) & (rev_df['is_reversal'] == 1) & (rev_df['sp_post'] < 0.24)),
            ('kick_rev_ge120', (rev_df['dataset'] == ds_name) & (rev_df['is_reversal'] == 1) & (rev_df['sp_post'] >= 0.24)),
        ]:
            sub = rev_df[mask]
            if len(sub) < 5:
                continue
            tb, ci_tb, nb = aw.block_bootstrap_ci(sub.dropna(subset=['t_brake_ms']), 'block', lambda d: np.median(d['t_brake_ms'])) if sub['t_brake_ms'].notna().sum() >= 5 else (np.nan, (np.nan, np.nan), 0)
            tr, ci_tr, _ = aw.block_bootstrap_ci(sub.dropna(subset=['t_rise_ms']), 'block', lambda d: np.median(d['t_rise_ms'])) if sub['t_rise_ms'].notna().sum() >= 5 else (np.nan, (np.nan, np.nan), 0)
            vo50, ci_50, _ = aw.block_bootstrap_ci(sub.dropna(subset=['v_old_50ms']), 'block', lambda d: np.median(d['v_old_50ms']))
            vmin, _, _ = aw.block_bootstrap_ci(sub.dropna(subset=['v_min_ratio']), 'block', lambda d: np.median(d['v_min_ratio']))
            sr, _, nb_all = aw.block_bootstrap_ci(sub, 'block', lambda d: np.median(d['speed_ratio']))
            # Median step profile vo_-4..vo_+5
            prof_vo = {k: round(float(sub[f'vo_{k}'].median()), 3) for k in range(-4, 6)}
            prof_vn = {k: round(float(sub[f'vn_{k}'].median()), 3) for k in range(-4, 6)}
            print(f"  {ds_name:11s} {sub_name:18s}: N={len(sub):3d} (B={nb_all:2d}) t_brake={tb:.1f}ms t_rise={tr:.1f}ms "
                  f"v_old@50={vo50:+.3f} vmin={vmin:.3f} sp_ratio={sr:.3f}")
            p1_summary[f'{ds_name}_{sub_name}'] = {
                'n': int(len(sub)), 'blocks': int(nb_all),
                't_brake_ms': tb, 'ci_t_brake': list(ci_tb),
                't_rise_ms': tr, 'ci_t_rise': list(ci_tr),
                'v_old_50ms': vo50, 'ci_v_old_50ms': list(ci_50),
                'v_min_ratio': vmin, 'speed_ratio': sr,
                'prof_vo': prof_vo, 'prof_vn': prof_vn,
            }

    # --- PART 2 ---
    print('\n=== PART 2: Kick Momentum Asymmetry (v_in_n < 0 vs >= 0 & Tangential) ===')
    kick_df = scan_kick_asymmetry(series_dict, pov_data, y_frames_dict)
    kick_df.to_csv(STUDY_DIR / 'kick_momentum_asymmetry.csv', index=False, float_format='%.5f')
    p2_summary = {}
    for ds_name in ['ref_Y', 'ref_pov_1', 'ref_pov_g', 'base_raw', 'm8_e25_raw']:
        sub = kick_df[kick_df['dataset'] == ds_name]
        if len(sub) < 10:
            continue
        reg_stats = {}
        for reg in ['head_on', 'neutral', 'follow']:
            sr = sub[sub['regime'] == reg]
            if len(sr) >= 5:
                vout_m, ci_vo, nb = aw.block_bootstrap_ci(sr, 'block', lambda d: np.median(d['vout_n']))
                dvn_m, ci_dv, _ = aw.block_bootstrap_ci(sr, 'block', lambda d: np.median(d['dvn']))
                reg_stats[reg] = {'n': int(len(sr)), 'blocks': int(nb), 'vout_n': vout_m, 'ci_vout_n': list(ci_vo), 'dvn': dvn_m, 'ci_dvn': list(ci_dv)}
        neg = sub[sub['vin_n'] < 0]
        pos = sub[sub['vin_n'] >= 0]
        slope_neg = float(np.polyfit(neg['vin_n'], neg['vout_n'], 1)[0]) if len(neg) >= 8 else np.nan
        slope_pos = float(np.polyfit(pos['vin_n'], pos['vout_n'], 1)[0]) if len(pos) >= 8 else np.nan
        obl = sub.dropna(subset=['et'])
        et_med, ci_et, _ = aw.block_bootstrap_ci(obl, 'block', lambda d: np.median(d['et'])) if len(obl) >= 5 else (np.nan, (np.nan, np.nan), 0)
        slope_t = float(np.polyfit(obl['vin_t'], obl['vout_t'], 1)[0]) if len(obl) >= 8 else np.nan
        print(f"  {ds_name:10s} (N={len(sub):3d}): regimes={ {k:(v['n'], round(v['vout_n'],3), round(v['dvn'],3)) for k,v in reg_stats.items()} } "
              f"slope(vin<0)={slope_neg:.3f} slope(vin>=0)={slope_pos:.3f} et_med={et_med:.3f} slope_t={slope_t:.3f}")
        p2_summary[ds_name] = {
            'n': int(len(sub)), 'regimes': reg_stats,
            'slope_neg': slope_neg, 'slope_pos': slope_pos,
            'et_med': et_med, 'ci_et': list(ci_et), 'slope_t': slope_t,
        }

    # --- PART 3 ---
    print('\n=== PART 3: Dribble Cuts & Reversals (Ball Lag & Residual Drift) ===')
    cut_df = scan_dribble_cuts(y_tracks, y_frames_dict, pov_data, {'base_raw': preset_sims['presets']['base'], 'm8_e25_raw': preset_sims['presets']['m8_e25']})
    cut_df.to_csv(STUDY_DIR / 'dribble_cut_lag.csv', index=False, float_format='%.5f')
    p3_summary = {}
    for ds_name in ['ref_Y', 'ref_pov_1', 'ref_pov_g', 'base_raw', 'm8_e25_raw']:
        sub = cut_df[cut_df['dataset'] == ds_name]
        if len(sub) < 5:
            continue
        lag67, ci_l67, nb = aw.block_bootstrap_ci(sub.dropna(subset=['lag_67']), 'block', lambda d: np.median(d['lag_67'])) if sub['lag_67'].notna().sum() >= 5 else (np.nan, (np.nan, np.nan), 0)
        lag133, _, _ = aw.block_bootstrap_ci(sub.dropna(subset=['lag_133']), 'block', lambda d: np.median(d['lag_133'])) if sub['lag_133'].notna().sum() >= 5 else (np.nan, (np.nan, np.nan), 0)
        dr67, ci_d67, _ = aw.block_bootstrap_ci(sub.dropna(subset=['drift_old_67']), 'block', lambda d: np.median(d['drift_old_67'])) if sub['drift_old_67'].notna().sum() >= 5 else (np.nan, (np.nan, np.nan), 0)
        dr133, _, _ = aw.block_bootstrap_ci(sub.dropna(subset=['drift_old_133']), 'block', lambda d: np.median(d['drift_old_133'])) if sub['drift_old_133'].notna().sum() >= 5 else (np.nan, (np.nan, np.nan), 0)
        dmax, _, nb_all = aw.block_bootstrap_ci(sub, 'block', lambda d: np.median(d['d_max']))
        print(f"  {ds_name:10s}: N={len(sub):3d} (B={nb_all:2d}) lag67={lag67:.1f}deg lag133={lag133:.1f}deg "
              f"drift_old@67={dr67:+.3f} @133={dr133:+.3f} d_max={dmax:.1f}")
        p3_summary[ds_name] = {
            'n': int(len(sub)), 'blocks': int(nb_all),
            'lag_67': lag67, 'ci_lag_67': list(ci_l67), 'lag_133': lag133,
            'drift_old_67': dr67, 'ci_drift_old_67': list(ci_d67), 'drift_old_133': dr133, 'd_max': dmax,
        }

    # --- PART 4 ---
    print('\n=== PART 4: Player Free-Running Turn & Reversal Response Rates ===')
    pt_df = scan_player_turns(y_tracks, {'base_raw': preset_sims['presets']['base'], 'm8_e25_raw': preset_sims['presets']['m8_e25']})
    pt_df.to_csv(STUDY_DIR / 'player_turn_rates.csv', index=False, float_format='%.5f')
    p4_summary = {}
    for ds_name in ['ref_Y', 'base_raw', 'm8_e25_raw']:
        for kind in ['turn_60_135', 'reverse_135_180']:
            sub = pt_df[(pt_df['dataset'] == ds_name) & (pt_df['kind'] == kind)]
            if len(sub) < 5:
                continue
            k_med, ci_k, nb = aw.block_bootstrap_ci(sub, 'block', lambda d: np.median(d['k_fit']))
            ts_sub = sub.dropna(subset=['t_stop_ms'])
            ts_med, ci_ts, _ = aw.block_bootstrap_ci(ts_sub, 'block', lambda d: np.median(d['t_stop_ms'])) if len(ts_sub) >= 5 else (np.nan, (np.nan, np.nan), 0)
            print(f"  {ds_name:10s} {kind:15s}: N={len(sub):3d} (B={nb:2d}) med_k={k_med:.2f} s^-1 CI=[{ci_k[0]:.2f},{ci_k[1]:.2f}] "
                  f"t_stop={ts_med:.1f}ms rmse={sub['rmse_px'].median():.3f}px")
            p4_summary[f'{ds_name}_{kind}'] = {
                'n': int(len(sub)), 'blocks': int(nb),
                'med_k': k_med, 'ci_k': list(ci_k),
                't_stop_ms': ts_med, 'ci_t_stop': list(ci_ts),
                'rmse_px': float(sub['rmse_px'].median()),
            }

    with open(STUDY_DIR / 'direction_summary.json', 'w', encoding='utf-8') as fh:
        json.dump({'part1': p1_summary, 'part2': p2_summary, 'part3': p3_summary, 'part4': p4_summary}, fh, indent=2)
    print('\nSaved direction_summary.json and all 4 CSVs to', STUDY_DIR)


if __name__ == '__main__':
    main()
