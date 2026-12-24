"""Large-sample quantitative study of why the ball feels heavier in the prototype
than in reference recordings across dribbling, wall bounces, and between-player contacts.

Read-only with respect to game/prototype code. Outputs CSVs and summary_metrics.json
inside player-study/weight-study/.
"""
from __future__ import annotations

import gzip
import json
from pathlib import Path
import sys
import numpy as np
import pandas as pd
from scipy.spatial.distance import cdist
from scipy.optimize import minimize

ROOT = Path(__file__).resolve().parents[2]
STUDY_DIR = Path(__file__).resolve().parent
BLIND_DIR = ROOT / 'player-study' / 'blind'
BALL_STUDY_DIR = ROOT / 'player-study' / 'ball-study'
DATA_DIR = ROOT / 'data'

W = 1629.5
HALF_W = W / 2.0
HALF_H = 810.0 * W / 1630.0 / 2.0  # 405.0 * 1629.5 / 1630 = 404.8758...
POV_SCALE = W / 1669.5
RESERVED_FRAMES = np.array([36093, 36524, 38031, 38269, 39057, 39380])
norm = np.linalg.norm


def path_exp(t: np.ndarray | float, k: float) -> np.ndarray | float:
    return -np.expm1(-k * t) / k if k != 0 else t


def fit_line(t: np.ndarray, p: np.ndarray):
    design = np.column_stack([np.ones(len(t)), t])
    coef = np.linalg.lstsq(design, p, rcond=None)[0]
    origin, v = coef[0], coef[1]
    res = np.sqrt(np.mean(np.sum((p - origin - t[:, None] * v) ** 2, axis=1)))
    return origin, v, res


def block_bootstrap_ci(df: pd.DataFrame, block_col: str, stat_fn, n_boot: int = 2000, seed: int = 42):
    """Block-bootstrap 95% CI over independent blocks (15s blocks or match seeds)."""
    if len(df) == 0:
        return np.nan, (np.nan, np.nan), 0
    df = df.reset_index(drop=True)
    point = stat_fn(df)
    groups = [idx.to_numpy() for idx in df.groupby(block_col).groups.values()]
    n_blocks = len(groups)
    if n_blocks < 2:
        return point, (np.nan, np.nan), n_blocks
    rng = np.random.default_rng(seed)
    idx_arr = np.empty(n_blocks, dtype=object)
    for k, g in enumerate(groups):
        idx_arr[k] = g
    draws = []
    # Pre-extract arrays if needed by stat_fn; passing df.iloc is fast enough for N<=3000 when vectorized,
    # or let stat_fn work on indices of numpy arrays if fast. Here N <= 3000, n_boot=2000 is ~1-2s if careful.
    vals_dict = {col: df[col].to_numpy() for col in df.select_dtypes(include=[np.number, bool]).columns}
    for _ in range(n_boot):
        pick = rng.integers(0, n_blocks, size=n_blocks)
        ids = np.concatenate(idx_arr[pick])
        sub = {col: arr[ids] for col, arr in vals_dict.items()}
        draws.append(stat_fn(sub))
    draws = np.asarray(draws, dtype=float)
    valid = draws[np.isfinite(draws)]
    if len(valid) < 20:
        return point, (np.nan, np.nan), n_blocks
    lo, hi = np.quantile(valid, [0.025, 0.975])
    return float(point), (float(lo), float(hi)), n_blocks


def load_y_clock() -> pd.Series:
    files = [DATA_DIR / 'control_clock.csv', *sorted(BLIND_DIR.glob('accel_clock_*.csv'))]
    change = pd.concat([pd.read_csv(f, index_col='frame').change for f in files]).sort_index()
    change = change[~change.index.duplicated(keep='first')]
    rel = change / change.rolling(11, center=True, min_periods=1).median().clip(lower=500)
    ticks = pd.Series(np.where(rel < 0.23, 0, np.where(rel > 1.53, 2, 1)).cumsum(), index=change.index)
    return ticks


def load_reference_ball_recordings(y_ticks: pd.Series):
    rec = {}
    tick_map = y_ticks.to_dict()
    for src in ['Y', '1', 'g']:
        d = pd.read_csv(BALL_STUDY_DIR / f'ball_{src}.csv.gz').query('score >= 0.73').copy()
        d[['cx', 'cy']] = d[['cx', 'cy']].interpolate(limit=2, limit_area='inside')
        d = d.dropna(subset=['cx', 'cy', 'x', 'y']).copy()
        if src == 'Y':
            d = d[d['frame'].isin(tick_map)].copy()
            d['tick'] = d['frame'].map(tick_map).astype(int)
            d['t'] = d['tick'] / 60.0
            d = d[~np.any(np.abs(d['frame'].to_numpy()[:, None] - RESERVED_FRAMES) < 50, axis=1)]
            d = d.drop_duplicates('tick').sort_values('tick')
            scale = 1.0
        else:
            d['tick'] = d['frame'].astype(int)
            d['t'] = d['tick'] / 25.0
            d = d.drop_duplicates('tick').sort_values('tick')
            scale = POV_SCALE
        d['bx'] = (d['x'] - d['cx']) * scale
        d['by'] = (d['y'] - d['cy']) * scale
        d['block'] = d['frame'] // (900 if src == 'Y' else 375)
        rec[src] = d.reset_index(drop=True)
    return rec


def load_y_full_tracks(y_ticks: pd.Series):
    """Reconstruct tick-indexed frames and tracked player trajectories from accel_rings*.csv.gz."""
    tick_dict = y_ticks.to_dict()
    df = pd.concat([pd.read_csv(f) for f in sorted(BLIND_DIR.glob('accel_rings*.csv.gz'))]).sort_values('frame', kind='stable')
    df = df[(df.x.abs() < 815) & (df.y.abs() < 405)].copy()
    df = df[df['frame'].isin(tick_dict)].copy()
    df['tick'] = df['frame'].map(tick_dict).astype(int)
    # Exclude reserved frames
    fvals = df['frame'].to_numpy()
    df = df[~np.any(np.abs(fvals[:, None] - RESERVED_FRAMES) < 50, axis=1)].copy()

    # Build per-tick lookup AND track players identically to accel_fit.py
    live = {}
    tracks = {}  # pid -> list of (frame, tick, x, y, team, ball_dist, nearest_other_dist)
    ball_rows = []
    frames_dict = {}  # tick -> {'frame': int, 'ball': (x,y) or None, 'players': np.ndarray (K,3) [x,y,team]}

    serial = 0
    last_tick = -1
    prev_frame = -100
    arr = df[['frame', 'tick', 'team', 'x', 'y']].to_numpy()
    # Group by frame
    splits = np.flatnonzero(np.diff(arr[:, 0])) + 1
    for g in np.split(arr, splits):
        f = int(g[0, 0])
        tk = int(g[0, 1])
        if tk == last_tick:
            continue
        last_tick = tk
        if f - prev_frame > 5:
            live = {}
        prev_frame = f
        ball = g[g[:, 2] == 0, 3:5]
        bxy = ball[0] if len(ball) else None
        if bxy is not None:
            ball_rows.append((f, tk, float(bxy[0]), float(bxy[1])))
        ps = g[g[:, 2] != 0][:, [3, 4, 2]]  # x, y, team
        frames_dict[tk] = {'frame': f, 'ball': bxy, 'players': ps}
        if not len(ps):
            continue
        ds = cdist(ps[:, :2], ps[:, :2])
        np.fill_diagonal(ds, 999.0)
        live = {k: v for k, v in live.items() if tk - v[0] <= 4}
        for j, (px, py, tm) in enumerate(ps):
            best_d, best_k = min(
                ((np.hypot(px - u, py - v) / (tk - t0), k)
                 for k, (t0, u, v, s) in live.items() if t0 < tk and s == tm),
                default=(99.0, 0),
            )
            if best_d > 7.0:
                serial += 1
                best_k = serial
                tracks[best_k] = []
            live[best_k] = (tk, float(px), float(py), int(tm))
            bdist = float(norm(bxy - [px, py])) if bxy is not None else np.nan
            tracks[best_k].append((f, tk, float(px), float(py), int(tm), bdist, float(ds[j].min())))

    ball_df = pd.DataFrame(ball_rows, columns=['frame', 'tick', 'bx', 'by'])
    return ball_df, frames_dict, tracks


def load_pov_player_ball():
    out = {}
    for src, fname in [('1', 'power_11050.csv'), ('g', 'power_g500.csv')]:
        d = pd.read_csv(DATA_DIR / fname).query('q >= 0.75').dropna(subset=['cx', 'cy', 'px', 'py', 'x', 'y']).copy()
        d = d.sort_values('f').drop_duplicates('f').reset_index(drop=True)
        d['bx'] = (d['x'] - d['cx']) * POV_SCALE
        d['by'] = (d['y'] - d['cy']) * POV_SCALE
        d['px_c'] = (d['px'] - d['cx']) * POV_SCALE
        d['py_c'] = (d['py'] - d['cy']) * POV_SCALE
        d['t'] = d['f'] / 25.0
        d['tick'] = d['f'].astype(int)
        d['block'] = d['f'] // 375
        out[src] = d
    return out


def load_sim_data():
    with gzip.open(STUDY_DIR / 'sim_matches.json.gz', 'rt', encoding='utf-8') as fh:
        sim_matches = json.load(fh)
    with open(STUDY_DIR / 'sim_probes.json', 'r', encoding='utf-8') as fh:
        sim_probes = json.load(fh)
    return sim_matches, sim_probes


# ==============================================================================
# MODULE 1: FREE-FLIGHT DRAG k(v) & FULL-MATCH SPEED DISTRIBUTION
# ==============================================================================
def run_module1(ball_rec, y_frames_dict, sim_matches):
    print('\n=== MODULE 1: Free-Flight Drag & Ball Speed Distribution ===')
    rows = []

    # Helper to check nearest player in Y on ticks [t0..t1]
    def min_player_dist_y(ticks_arr, bx_arr, by_arr):
        md = 999.0
        for tk, bx, by in zip(ticks_arr, bx_arr, by_arr):
            info = y_frames_dict.get(int(tk))
            if info is None or len(info['players']) == 0:
                continue
            d = norm(info['players'][:, :2] - np.array([bx, by]), axis=1).min()
            if d < md:
                md = d
        return md

    def scan_free_flights(src, ticks_arr, t_arr, xy_arr, blocks_arr, hz, isolated_check=None,
                          player_check_fn=None, wall_margin=35.0):
        out = []
        for dur in [0.25, 0.35, 0.50]:
            half = round(hz * dur / 2.0)
            end_idx = -1
            for i in range(len(ticks_arr)):
                if i < end_idx:
                    continue
                t0 = ticks_arr[i]
                mid, j = np.searchsorted(ticks_arr, [t0 + half, t0 + 2 * half])
                if j >= len(ticks_arr):
                    break
                if ticks_arr[mid] != t0 + half or ticks_arr[j] != t0 + 2 * half:
                    continue
                if np.diff(ticks_arr[i:j + 1]).max() > 2:
                    continue
                p = xy_arr[i:j + 1]
                # Wall clearance check: keep away from borders (|x| < 814.75 - 35, |y| < 404.88 - 35)
                if (np.abs(p) > [HALF_W - wall_margin, HALF_H - wall_margin]).any():
                    continue
                a = xy_arr[mid] - xy_arr[i]
                b = xy_arr[j] - xy_arr[mid]
                na, nb = norm(a), norm(b)
                if min(na, nb) < 6.0:  # allow slow balls too! (min 6 px per half-window)
                    continue
                cos_ab = (a @ b) / (na * nb)
                if cos_ab < 0.996:
                    continue
                k_emp = float(np.log(na / nb) * hz / half)
                time = (ticks_arr[i:j + 1] - t0) / hz
                _, v0, err = fit_line(path_exp(time, 1.33), p)
                if err > 1.5:
                    continue
                speed0 = float(norm(v0) / W)
                if speed0 < 0.03:
                    continue
                if player_check_fn is not None:
                    mpd = player_check_fn(i, j, ticks_arr, xy_arr)
                    if mpd < 80.0:
                        continue
                else:
                    mpd = np.nan
                out.append({
                    'dataset': src,
                    'dur': dur,
                    'tick': int(t0),
                    'block': int(blocks_arr[i]),
                    'k_emp': k_emp,
                    'v0': speed0,
                    'err_133': float(err),
                    'disp1': float(na),
                    'disp2': float(nb),
                    'h': float(half / hz),
                    'min_player_d': float(mpd),
                })
                end_idx = j + 1
        return out

    # Reference Y, 1, g
    for src, df in ball_rec.items():
        hz = 60.0 if src == 'Y' else 25.0
        ticks_arr = df['tick'].to_numpy()
        t_arr = df['t'].to_numpy()
        xy_arr = df[['bx', 'by']].to_numpy()
        blocks_arr = df['block'].to_numpy()
        pfn = (lambda i, j, tks, xy: min_player_dist_y(tks[i:j + 1], xy[i:j + 1, 0], xy[i:j + 1, 1])) if src == 'Y' else None
        rows.extend(scan_free_flights(f'ref_{src}', ticks_arr, t_arr, xy_arr, blocks_arr, hz, player_check_fn=pfn))

    # Prototype 3v3 raw and displayBall
    sim_speeds = []
    for m_idx, m in enumerate(sim_matches['matches']):
        tk = np.arange(len(m['ticks']), dtype=int)
        arr = m['ticks']
        bx = np.array([r[0] for r in arr])
        by = np.array([r[1] for r in arr])
        bvx = np.array([r[2] for r in arr])
        bvy = np.array([r[3] for r in arr])
        sbx = np.array([r[4] for r in arr])
        sby = np.array([r[5] for r in arr])
        players_xyz = [np.array([[p[0], p[1]] for p in r[10]]) for r in arr]
        sim_speeds.extend(np.hypot(bvx, bvy).tolist())

        def sim_pcheck(i, j, tks, xy, pxyz=players_xyz):
            md = 999.0
            for idx_k in range(i, j + 1):
                d = norm(pxyz[idx_k] - xy[idx_k], axis=1).min()
                if d < md:
                    md = d
            return md

        blocks_arr = np.full(len(tk), m_idx, dtype=int)
        if m_idx < 30:  # 30 matches = 54,000 ticks for fast comparable scanning
            rows.extend(scan_free_flights('sim_raw', tk, tk / 60.0, np.column_stack([bx, by]), blocks_arr, 60.0, player_check_fn=sim_pcheck))
            rows.extend(scan_free_flights('sim_disp', tk, tk / 60.0, np.column_stack([sbx, sby]), blocks_arr, 60.0, player_check_fn=sim_pcheck))

    flight_df = pd.DataFrame(rows)
    flight_df.to_csv(STUDY_DIR / 'flight_drag.csv', index=False, float_format='%.6f')

    # Print summary stratified by speed bin and dataset
    bins = [0.04, 0.10, 0.16, 0.24, 0.34, 2.0]
    flight_df['v_bin'] = pd.cut(flight_df['v0'], bins=bins)
    summary_m1 = {}
    for ds in ['ref_Y', 'ref_1', 'ref_g', 'sim_raw', 'sim_disp']:
        sub = flight_df[(flight_df['dataset'] == ds) & (flight_df['dur'] == 0.35)]
        med, ci, nb = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['k_emp']))
        print(f"  {ds} (dur=0.35s): N={len(sub)}, blocks={nb}, median_k={med:.4f} CI=[{ci[0]:.4f}, {ci[1]:.4f}]")
        by_bin = {}
        for vb, grp in sub.groupby('v_bin', observed=True):
            if len(grp) >= 5:
                m_b, ci_b, nb_b = block_bootstrap_ci(grp, 'block', lambda d: np.median(d['k_emp']))
                by_bin[str(vb)] = {'n': len(grp), 'median_k': round(m_b, 4), 'ci': [round(ci_b[0], 4), round(ci_b[1], 4)]}
        print(f"    by speed bin: {by_bin}")
        summary_m1[ds] = {'n': int(len(sub)), 'blocks': int(nb), 'median_k': med, 'ci': list(ci), 'by_bin': by_bin}

    # Test drag laws (linear vs linear+quadratic vs linear+constant rolling) on ref_Y 0.35s windows
    # Predict displacement ratio nb/na = exp(-k*h) vs ODE integration
    sub_y = flight_df[(flight_df['dataset'] == 'ref_Y') & (flight_df['dur'] == 0.35)].copy()
    v0_px = sub_y['v0'].to_numpy() * W
    h_arr = sub_y['h'].to_numpy()
    ratio_obs = (sub_y['disp2'] / sub_y['disp1']).to_numpy()

    def loss_models(params, v0_in, h_in, r_obs, kind):
        if kind == 'lin':
            k1 = params[0]
            pred = np.exp(-k1 * h_in)
        elif kind == 'quad':
            k1, k2 = params  # dv/dt = -k1*v - k2*(v/W)*v
            # Midpoint speed approx for small h
            vm = v0_in * np.exp(-k1 * h_in * 0.5)
            pred = np.exp(-(k1 + k2 * (vm / W)) * h_in)
        else:  # const rolling: dv/dt = -k1*v - c0*W
            k1, c0 = params
            vm = np.maximum(1e-3, v0_in * np.exp(-k1 * h_in * 0.5))
            pred = np.exp(-(k1 + (c0 * W) / vm) * h_in)
        return np.mean((r_obs - pred) ** 2)

    drag_cv = {}
    blocks_y = sub_y['block'].to_numpy()
    uniq_b = np.unique(blocks_y)
    # 5-fold block CV
    fold_ids = np.arange(len(uniq_b)) % 5
    b_to_fold = dict(zip(uniq_b, fold_ids))
    folds = np.array([b_to_fold[b] for b in blocks_y])
    for kind, x0, bnds in [
        ('lin_fixed133', [1.33], None),
        ('lin_fit', [1.33], [(0.2, 4.0)]),
        ('quad_fit', [1.33, 0.0], [(0.2, 4.0), (-3.0, 5.0)]),
        ('const_fit', [1.33, 0.0], [(0.2, 4.0), (-0.1, 0.3)]),
    ]:
        errs = []
        fitted_params = []
        for f in range(5):
            tr = folds != f
            te = folds == f
            if kind == 'lin_fixed133':
                p_opt = [1.33]
                mse = loss_models(p_opt, v0_px[te], h_arr[te], ratio_obs[te], 'lin')
            else:
                kbase = 'lin' if kind == 'lin_fit' else ('quad' if kind == 'quad_fit' else 'const')
                res = minimize(loss_models, x0, args=(v0_px[tr], h_arr[tr], ratio_obs[tr], kbase), bounds=bnds)
                p_opt = res.x.tolist()
                mse = loss_models(p_opt, v0_px[te], h_arr[te], ratio_obs[te], kbase)
            errs.append(np.sqrt(mse))
            fitted_params.append(p_opt)
        drag_cv[kind] = {
            'cv_rmse_ratio': round(float(np.mean(errs)), 5),
            'mean_params': np.round(np.mean(fitted_params, axis=0), 4).tolist(),
        }
    print('  Drag model 5-fold block CV (ratio RMSE):', drag_cv)
    summary_m1['drag_cv'] = drag_cv

    # Overall match ball speed distribution: Reference Y vs Prototype 3v3
    y_ball = ball_rec['Y']
    dt_y = np.diff(y_ball['tick'])
    spd_y = np.hypot(np.diff(y_ball['bx']), np.diff(y_ball['by'])) / (dt_y / 60.0) / W
    spd_y = spd_y[(dt_y >= 1) & (dt_y <= 2) & (spd_y < 1.2)]
    spd_sim = np.array(sim_speeds)
    dist_cmp = {
        'ref_Y': {
            'n': int(len(spd_y)),
            'q': np.round(np.quantile(spd_y, [0.1, 0.25, 0.5, 0.75, 0.9, 0.95]), 4).tolist(),
            'frac_gt_005': round(float((spd_y > 0.05).mean()), 4),
            'frac_gt_015': round(float((spd_y > 0.15).mean()), 4),
            'frac_gt_025': round(float((spd_y > 0.25).mean()), 4),
        },
        'sim_3v3': {
            'n': int(len(spd_sim)),
            'q': np.round(np.quantile(spd_sim, [0.1, 0.25, 0.5, 0.75, 0.9, 0.95]), 4).tolist(),
            'frac_gt_005': round(float((spd_sim > 0.05).mean()), 4),
            'frac_gt_015': round(float((spd_sim > 0.15).mean()), 4),
            'frac_gt_025': round(float((spd_sim > 0.25).mean()), 4),
        },
    }
    print('  Full-match ball speed dist:', dist_cmp)
    summary_m1['speed_dist'] = dist_cmp
    return summary_m1


# ==============================================================================
# MODULE 2: WALL BOUNCES & PROBE 2 CALIBRATION
# ==============================================================================
def extract_wall_events(ticks_arr, xy_arr, blocks_arr, hz, src_name, y_frames_dict=None, sim_players=None,
                        outer=0.20, inner=0.067, k_drag=1.33, end_inset=19.0, side_inset=22.6):
    events = []
    for axis, half in enumerate([HALF_W, HALF_H]):
        inward = half - np.abs(xy_arr[:, axis])
        other_inward = (HALF_H if axis == 0 else HALF_W) - np.abs(xy_arr[:, 1 - axis])
        span = round(outer * hz)
        skip = max(1, round(inner * hz))
        used_tick = -999
        for i in np.flatnonzero(inward < 44.0):
            tk = int(ticks_arr[i])
            if tk - used_tick < round(0.25 * hz):
                continue
            if i < 2 or i + 2 >= len(ticks_arr):
                continue
            # Local minimum of inward distance, away from goal mouth and corners
            if inward[i] > np.min(inward[max(0, i - 2):min(len(inward), i + 3)]):
                continue
            if axis == 0 and abs(xy_arr[i, 1]) < 170.0:  # outside goal mouth + post clearance
                continue
            if other_inward[i] < 45.0:  # exclude corners
                continue
            t_all = (ticks_arr - tk) / hz
            sl_mask = (t_all >= -outer - 1e-6) & (t_all <= outer + 1e-6)
            sl_idx = np.flatnonzero(sl_mask)
            if len(sl_idx) < 6:
                continue
            t = t_all[sl_idx]
            pre_m = (t >= -outer - 1e-6) & (t <= -inner + 1e-6)
            post_m = (t >= inner - 1e-6) & (t <= outer + 1e-6)
            if min(pre_m.sum(), post_m.sum()) < 3:
                continue
            if np.ptp(t[pre_m]) < 0.06 or np.ptp(t[post_m]) < 0.06:
                continue
            if np.diff(t).max() > 0.085:
                continue
            # Player isolation check
            min_pd = 999.0
            if y_frames_dict is not None:
                for idx_k in sl_idx:
                    info = y_frames_dict.get(int(ticks_arr[idx_k]))
                    if info is not None and len(info['players']) > 0:
                        d = norm(info['players'][:, :2] - xy_arr[idx_k], axis=1).min()
                        if d < min_pd:
                            min_pd = d
            elif sim_players is not None:
                for idx_k in sl_idx:
                    d = norm(sim_players[int(ticks_arr[idx_k])] - xy_arr[idx_k], axis=1).min()
                    if d < min_pd:
                        min_pd = d
            p = np.column_stack([inward[sl_idx], xy_arr[sl_idx, 1 - axis]])
            u = path_exp(t, k_drag)
            a, v, e_pre = fit_line(u[pre_m], p[pre_m])
            b, w, e_post = fit_line(u[post_m], p[post_m])
            if max(e_pre, e_post) > 2.25:
                continue
            if v[0] > -0.04 * W or w[0] < 0.02 * W:
                continue
            join = (b[0] - a[0]) / (v[0] - w[0])
            hit = a + join * v
            gap = abs(hit[1] - b[1] - join * w[1])
            if abs(join) > 0.075 or gap > 6.0 or not (0.0 < hit[0] < 44.0):
                continue
            used_tick = tk
            vn_in = -v[0] / W * (1.0 - k_drag * join)
            vn_out = w[0] / W * (1.0 - k_drag * join)
            vt_in = v[1] / W * (1.0 - k_drag * join)
            vt_out = w[1] / W * (1.0 - k_drag * join)
            e_n_est = vn_out / vn_in
            e_t_est = vt_out / vt_in if abs(vt_in) > 0.03 else np.nan
            speed_in = float(np.hypot(vn_in, vt_in))
            speed_out = float(np.hypot(vn_out, vt_out))
            # Model-free displacement ratio at symmetric windows around t=0 (if points exist)
            # Linearly interpolate inward displacement from hit[0] at ±50ms and ±120ms
            inw_pre = np.interp(-0.10, t, p[:, 0]) - np.interp(-0.033, t, p[:, 0])
            inw_post = np.interp(0.10, t, p[:, 0]) - np.interp(0.033, t, p[:, 0])
            mf_ratio = inw_post / max(1e-6, inw_pre)
            events.append({
                'dataset': src_name,
                'axis': axis,  # 0=end, 1=side
                'tick': tk,
                'block': int(blocks_arr[i]),
                'inner': inner,
                'outer': outer,
                'k_used': k_drag,
                'inset_est': float(hit[0]),
                'vn_in': float(vn_in),
                'vn_out': float(vn_out),
                'vt_in': float(vt_in),
                'vt_out': float(vt_out),
                'e_n': float(e_n_est),
                'e_t': float(e_t_est),
                'speed_ret': float(speed_out / speed_in),
                'angle_deg': float(np.degrees(np.arctan2(abs(vt_in), vn_in))),
                'mf_ratio': float(mf_ratio),
                'min_player_d': float(min_pd),
                'fit_err': float(max(e_pre, e_post)),
            })
    return events


def run_module2(ball_rec, y_frames_dict, sim_matches, sim_probes):
    print('\n=== MODULE 2: Wall Bounces & Probe 2 Calibration ===')
    windows = [(0.033, 0.167), (0.067, 0.20), (0.100, 0.25), (0.133, 0.30)]

    # 2a. Probe 2 calibration
    cal_rows = []
    for key, evs in sim_probes['probe2'].items():
        # key e.g. 'e77_k133'
        parts = key.split('_')
        true_e = int(parts[0][1:]) / 100.0
        true_k = int(parts[1][1:]) / 100.0
        for variant in ['clean', 'disp', 'noisy', 'smooth']:
            for inner, outer in windows:
                ratios = []
                insets = []
                ets = []
                for ev in evs:
                    traj = np.array(ev[variant])
                    # traj has y = wallInset + ... (in px from 0, so inward = traj[:,1])
                    inw = traj[:, 1]
                    t = (np.arange(len(traj)) - 30 - ev['phase']) / 60.0  # approx tick center at 30
                    # Use tick-relative time as real extractor does (unknown phase -> centered at argmin)
                    j = int(np.argmin(inw[:40]))
                    t_unk = (np.arange(len(traj)) - j) / 60.0
                    pre = (t_unk >= -outer - 1e-6) & (t_unk <= -inner + 1e-6)
                    post = (t_unk >= inner - 1e-6) & (t_unk <= outer + 1e-6)
                    p = np.column_stack([inw, traj[:, 0]])
                    u = path_exp(t_unk, 1.33)  # estimator assumes k=1.33
                    a, v, _ = fit_line(u[pre], p[pre])
                    b, w, _ = fit_line(u[post], p[post])
                    if v[0] < -1e-3 and w[0] > 1e-3 and (v[0] - w[0]) != 0:
                        join = (b[0] - a[0]) / (v[0] - w[0])
                        hit = a + join * v
                        # Evaluate slopes at actual bounce time t = join
                        # v(t) = v0 * exp(-k*t) -> ratio w(join)/v(join) = -w[0]/v[0] because same exp factor!
                        ratios.append(-w[0] / v[0])
                        insets.append(hit[0])
                        if abs(v[1]) > 0.04 * W:
                            ets.append(w[1] / v[1])
                cal_rows.append({
                    'case': key, 'true_e': true_e, 'true_k': true_k,
                    'variant': variant, 'inner': inner, 'outer': outer,
                    'n': len(ratios),
                    'med_en': float(np.median(ratios)),
                    'mean_en': float(np.mean(ratios)),
                    'slope_en': float(np.nan),
                    'med_inset': float(np.median(insets)),
                    'med_et': float(np.median(ets)) if ets else np.nan,
                })
    cal_df = pd.DataFrame(cal_rows)
    cal_df.to_csv(STUDY_DIR / 'wall_calibration.csv', index=False, float_format='%.5f')
    print('  Probe 2 calibration (clean vs disp vs noisy vs smooth for e77_k133, e77_k110, e68_k133):')
    print(cal_df[cal_df['case'].isin(['e77_k133', 'e77_k110', 'e68_k133'])][
        ['case', 'variant', 'inner', 'outer', 'med_en', 'med_inset', 'med_et']
    ].to_string(index=False))

    # 2b. Reference & Prototype Wall Bounces across all 4 shoulder windows
    all_events = []
    for inner, outer in windows:
        for src, df in ball_rec.items():
            hz = 60.0 if src == 'Y' else 25.0
            yfd = y_frames_dict if src == 'Y' else None
            evs = extract_wall_events(
                df['tick'].to_numpy(), df[['bx', 'by']].to_numpy(), df['block'].to_numpy(),
                hz, f'ref_{src}', y_frames_dict=yfd, inner=inner, outer=outer, k_drag=1.33
            )
            all_events.extend(evs)
        # Prototype 3v3 raw and displayBall
        for m_idx, m in enumerate(sim_matches['matches'][:30]):
            arr = m['ticks']
            tk = np.arange(len(arr), dtype=int)
            raw_xy = np.array([[r[0], r[1]] for r in arr])
            disp_xy = np.array([[r[4], r[5]] for r in arr])
            p_xy = [np.array([[p[0], p[1]] for p in r[10]]) for r in arr]
            blk = np.full(len(tk), m_idx, dtype=int)
            all_events.extend(extract_wall_events(tk, raw_xy, blk, 60.0, 'sim_raw', sim_players=p_xy, inner=inner, outer=outer))
            all_events.extend(extract_wall_events(tk, disp_xy, blk, 60.0, 'sim_disp', sim_players=p_xy, inner=inner, outer=outer))

    wdf = pd.DataFrame(all_events)
    wdf.to_csv(STUDY_DIR / 'wall_bounces.csv', index=False, float_format='%.6f')

    # Isolated filter: for ref_Y & sim, require min_player_d >= 85 and |e_t - 1| < 0.08 or nan;
    # for ref_1/g (no full player tracks), use fit_err<=1.2 and small tangential jump
    summary_m2 = {'windows': {}}
    for (inner, outer) in windows:
        wsub = wdf[np.isclose(wdf['inner'], inner)].copy()
        iso_mask = ((wsub['dataset'].isin(['ref_Y', 'sim_raw', 'sim_disp']) & (wsub['min_player_d'] >= 85.0)) |
                    (wsub['dataset'].isin(['ref_1', 'ref_g']) & (wsub['fit_err'] <= 1.5))) & (wsub['e_t'].isna() | (np.abs(wsub['e_t'] - 1.0) < 0.08))
        wiso = wsub[iso_mask]
        print(f"\n  Window {inner*1000:.0f}-{outer*1000:.0f} ms (isolated):")
        win_key = f'{int(round(inner*1000))}_{int(round(outer*1000))}'
        summary_m2['windows'][win_key] = {}
        for grp_name, mask_fn in [
            ('ref_all', lambda d: d['dataset'].str.startswith('ref_')),
            ('ref_Y', lambda d: d['dataset'] == 'ref_Y'),
            ('sim_raw', lambda d: d['dataset'] == 'sim_raw'),
            ('sim_disp', lambda d: d['dataset'] == 'sim_disp'),
        ]:
            dgrp = wiso[mask_fn(wiso)]
            for axis, ax_name in [(0, 'end'), (1, 'side')]:
                da = dgrp[dgrp['axis'] == axis]
                if len(da) == 0:
                    continue
                med_en, ci_en, nb = block_bootstrap_ci(da.assign(blk=da['dataset'] + '_' + da['block'].astype(str)),
                                                       'blk', lambda x: np.median(x['e_n']))
                med_mf, _, _ = block_bootstrap_ci(da.assign(blk=da['dataset'] + '_' + da['block'].astype(str)),
                                                  'blk', lambda x: np.median(x['mf_ratio']))
                med_ins = float(da['inset_est'].median())
                print(f"    {grp_name:8s} {ax_name:4s}: N={len(da):3d} (B={nb:2d}) med_e_n={med_en:.4f} CI=[{ci_en[0]:.4f},{ci_en[1]:.4f}] mf_ratio={med_mf:.4f} inset={med_ins:.2f}")
                summary_m2['windows'][win_key][f'{grp_name}_{ax_name}'] = {
                    'n': int(len(da)), 'blocks': int(nb), 'med_en': med_en, 'ci_en': list(ci_en),
                    'mf_ratio': med_mf, 'med_inset': med_ins,
                }

    # Stratify Ref all (67-200ms) by incoming normal speed & impact angle
    w67 = wdf[np.isclose(wdf['inner'], 0.067) & wdf['dataset'].str.startswith('ref_')].copy()
    w67_iso = w67[((w67['dataset'] == 'ref_Y') & (w67['min_player_d'] >= 85.0)) | (w67['dataset'].isin(['ref_1', 'ref_g']) & (w67['fit_err'] <= 1.5))]
    w67_iso = w67_iso[w67_iso['e_t'].isna() | (np.abs(w67_iso['e_t'] - 1.0) < 0.08)].copy()
    w67_iso['vn_bin'] = pd.cut(w67_iso['vn_in'], [0.0, 0.12, 0.22, 1.0])
    w67_iso['ang_bin'] = pd.cut(w67_iso['angle_deg'], [0.0, 30.0, 60.0, 90.0])
    print('\n  Ref isolated (67-200ms) by axis & vn_in:')
    for (ax, vb), g in w67_iso.groupby(['axis', 'vn_bin'], observed=True):
        print(f"    axis={ax} vn={vb}: N={len(g)}, med_en={g['e_n'].median():.4f}, inset={g['inset_est'].median():.2f}")
    print('  Ref isolated (67-200ms) by axis & angle_deg:')
    for (ax, ab), g in w67_iso.groupby(['axis', 'ang_bin'], observed=True):
        print(f"    axis={ax} ang={ab}: N={len(g)}, med_en={g['e_n'].median():.4f}, med_et={g['e_t'].median():.4f}")

    # Near-wall pinning / constrainBall deadening audit in Prototype 3v3 vs Ref Y
    total_wall = sum(r[7] for m in sim_matches['matches'] for r in m['ticks'])
    total_pin = sum(r[8] for m in sim_matches['matches'] for r in m['ticks'])
    # Near-wall ball ticks (gap <= 24 px, outside goal mouth) & exit speed comparison
    near_wall_sim = []
    for m in sim_matches['matches']:
        arr = m['ticks']
        for idx in range(2, len(arr) - 6):
            bx, by, bvx, bvy = arr[idx][:4]
            gx = HALF_W - abs(bx)
            gy = HALF_H - abs(by)
            near_end = gx <= 23.0 and abs(by) > 170.0
            near_side = gy <= 26.0
            if not (near_end or near_side):
                continue
            p_arr = np.array([[p[0], p[1]] for p in arr[idx][10]])
            pd_min = norm(p_arr - [bx, by], axis=1).min()
            spd_post = np.hypot(arr[idx + 3][2], arr[idx + 3][3])
            near_wall_sim.append((1 if pd_min < 80 else 0, spd_post, arr[idx][8]))

    nw_sim_df = pd.DataFrame(near_wall_sim, columns=['near_player', 'spd_post50', 'pinned'])
    # Same for Ref Y
    near_wall_y = []
    for tk, info in sorted(y_frames_dict.items()):
        bxy = info['ball']
        if bxy is None or len(info['players']) == 0:
            continue
        bx, by = bxy
        gx = HALF_W - abs(bx)
        gy = HALF_H - abs(by)
        if not ((gx <= 23.0 and abs(by) > 170.0) or gy <= 26.0):
            continue
        info_p3 = y_frames_dict.get(tk + 3)
        if info_p3 is None or info_p3['ball'] is None:
            continue
        info_p6 = y_frames_dict.get(tk + 6)
        if info_p6 is None or info_p6['ball'] is None:
            continue
        pd_min = norm(info['players'][:, :2] - bxy, axis=1).min()
        spd_post = norm(info_p6['ball'] - info_p3['ball']) * 20.0 / W
        near_wall_y.append((1 if pd_min < 80 else 0, spd_post))
    nw_y_df = pd.DataFrame(near_wall_y, columns=['near_player', 'spd_post50'])

    wall_pin_stats = {
        'sim_wall_bounces': int(total_wall),
        'sim_wall_pins': int(total_pin),
        'sim_pin_pct_of_encounters': round(100.0 * total_pin / max(1, total_wall + total_pin), 2),
        'sim_near_wall_ticks_total': int(len(nw_sim_df)),
        'sim_near_wall_player_close_med_spd50': round(float(nw_sim_df[nw_sim_df['near_player'] == 1]['spd_post50'].median()), 4),
        'sim_near_wall_player_close_frac_dead': round(float((nw_sim_df[nw_sim_df['near_player'] == 1]['spd_post50'] < 0.03).mean()), 4),
        'ref_Y_near_wall_ticks_total': int(len(nw_y_df)),
        'ref_Y_near_wall_player_close_med_spd50': round(float(nw_y_df[nw_y_df['near_player'] == 1]['spd_post50'].median()), 4),
        'ref_Y_near_wall_player_close_frac_dead': round(float((nw_y_df[nw_y_df['near_player'] == 1]['spd_post50'] < 0.03).mean()), 4),
    }
    print('  Near-wall pinning & player-near-wall exit speed:', wall_pin_stats)
    summary_m2['wall_pin'] = wall_pin_stats
    return summary_m2


# ==============================================================================
# MODULE 3: DRIBBLING / CARRYING (PICKUPS, STEADY CARRY, TURNS, PROBE 1)
# ==============================================================================
def run_module3(y_frames_dict, y_tracks, pov_data, sim_matches, sim_probes):
    print('\n=== MODULE 3: Dribbling / Carrying ===')

    # 3a. Dribble Pickups: player approaches slow ball (<0.08 field/s), enters <=55 px,
    # stays within 75 px for >=150ms, no other player <100 px, not a hard kick (vb_post < 0.24)
    def extract_pickups(tracks_iter, get_frame_players_fn, hz, dataset_name, max_events=5000):
        pickups = []
        for pid, rows in tracks_iter:
            # rows: list of (frame, tick, px, py, bdist, other_dist, bx, by, block)
            if len(rows) < round(0.35 * hz):
                continue
            arr = np.array(rows, dtype=float)
            tks = arr[:, 1].astype(int)
            # Split contiguous segments (allow gap <= 2 ticks)
            splits = np.flatnonzero(np.diff(tks) > 2) + 1
            for seg in np.split(arr, splits):
                if len(seg) < round(0.35 * hz):
                    continue
                # Interpolate onto uniform tick grid
                u_tks = np.arange(int(seg[0, 1]), int(seg[-1, 1]) + 1)
                cols = np.column_stack([np.interp(u_tks, seg[:, 1], seg[:, c]) for c in range(seg.shape[1])])
                bd = cols[:, 4]
                od = cols[:, 5]
                px, py = cols[:, 2], cols[:, 3]
                bx, by = cols[:, 6], cols[:, 7]
                pre_n = round(0.10 * hz)
                post_n = round(0.15 * hz)
                used = -999
                for i in range(pre_n, len(u_tks) - post_n):
                    if i - used < round(0.40 * hz):
                        continue
                    # First entry into <= 55 px from > 56 px
                    if not (bd[i] <= 55.0 and bd[i - 1] > 56.0):
                        continue
                    if np.min(od[i - pre_n:i + post_n + 1]) < 100.0:
                        continue
                    # Wall clearance
                    if (np.abs([bx[i], by[i]]) > [HALF_W - 40, HALF_H - 40]).any():
                        continue
                    # Stay within 75 px for +150ms
                    if np.max(bd[i:i + post_n + 1]) > 75.0:
                        continue
                    # Pre-contact velocities (-100..-33ms)
                    k_pre1 = max(0, i - round(0.10 * hz))
                    k_pre2 = max(0, i - round(0.033 * hz))
                    if k_pre2 <= k_pre1:
                        k_pre2 = i - 1
                    dt_pre = (k_pre2 - k_pre1) / hz
                    vp_pre = norm([px[k_pre2] - px[k_pre1], py[k_pre2] - py[k_pre1]]) / dt_pre / W
                    vb_pre = norm([bx[k_pre2] - bx[k_pre1], by[k_pre2] - by[k_pre1]]) / dt_pre / W
                    if vp_pre < 0.06 or vb_pre > 0.08:
                        continue
                    # At contact (0..+50ms) and post (+50..+150ms)
                    k_c1 = i
                    k_c2 = i + max(1, round(0.05 * hz))
                    k_p1 = k_c2
                    k_p2 = i + post_n
                    vp_c = norm([px[k_c2] - px[k_c1], py[k_c2] - py[k_c1]]) / ((k_c2 - k_c1) / hz) / W
                    vp_post = norm([px[k_p2] - px[k_p1], py[k_p2] - py[k_p1]]) / ((k_p2 - k_p1) / hz) / W
                    vb_post = norm([bx[k_p2] - bx[k_p1], by[k_p2] - by[k_p1]]) / ((k_p2 - k_p1) / hz) / W
                    if vb_post > 0.24:
                        continue
                    used = i
                    pickups.append({
                        'dataset': dataset_name,
                        'tick': int(u_tks[i]),
                        'block': int(cols[i, 8]),
                        'vp_pre': float(vp_pre),
                        'vb_pre': float(vb_pre),
                        'vp_contact': float(vp_c),
                        'vp_post': float(vp_post),
                        'vb_post': float(vb_post),
                        'slowdown_contact_pct': float(100.0 * (vp_c - vp_pre) / vp_pre),
                        'slowdown_post_pct': float(100.0 * (vp_post - vp_pre) / vp_pre),
                        'vb_vp_post': float(vb_post / max(1e-4, vp_post)),
                        'd0': float(bd[i]),
                        'd50': float(bd[k_c2]),
                        'd100': float(bd[i + round(0.10 * hz)]),
                        'd150': float(bd[k_p2]),
                    })
                    if len(pickups) >= max_events:
                        return pickups
        return pickups

    # Prepare Y track iterator with ball coords attached
    y_pickup_tracks = []
    for pid, rows in y_tracks.items():
        enriched = []
        for f, tk, px, py, tm, bdist, odist in rows:
            info = y_frames_dict.get(tk)
            if info is None or info['ball'] is None:
                continue
            bx, by = info['ball']
            enriched.append((f, tk, px, py, bdist, odist, bx, by, f // 900))
        if len(enriched) >= 22:
            y_pickup_tracks.append((pid, enriched))

    # Prepare Sim track iterator (first 30 matches)
    sim_pickup_tracks_raw = []
    sim_pickup_tracks_disp = []
    for m_idx, m in enumerate(sim_matches['matches'][:30]):
        arr = m['ticks']
        for p_idx in range(6):
            r_raw, r_disp = [], []
            for tk, row in enumerate(arr):
                bx, by = row[0], row[1]
                sbx, sby = row[4], row[5]
                pls = row[10]
                px, py = pls[p_idx][0], pls[p_idx][1]
                odist = min(np.hypot(px - pls[j][0], py - pls[j][1]) for j in range(6) if j != p_idx)
                r_raw.append((tk, tk, px, py, np.hypot(bx - px, by - py), odist, bx, by, m_idx))
                r_disp.append((tk, tk, px, py, np.hypot(sbx - px, sby - py), odist, sbx, sby, m_idx))
            sim_pickup_tracks_raw.append((f'{m_idx}_{p_idx}', r_raw))
            sim_pickup_tracks_disp.append((f'{m_idx}_{p_idx}', r_disp))

    pick_y = extract_pickups(y_pickup_tracks, None, 60.0, 'ref_Y')
    pick_sim_raw = extract_pickups(sim_pickup_tracks_raw, None, 60.0, 'sim_raw')
    pick_sim_disp = extract_pickups(sim_pickup_tracks_disp, None, 60.0, 'sim_disp')
    pick_df = pd.DataFrame(pick_y + pick_sim_raw + pick_sim_disp)
    pick_df.to_csv(STUDY_DIR / 'dribble_pickups.csv', index=False, float_format='%.5f')

    summary_m3 = {'pickups': {}, 'steady': {}, 'turns': {}}
    print('  3a. Dribble pickups (player onto slow ball <0.08):')
    for ds in ['ref_Y', 'sim_raw', 'sim_disp']:
        sub = pick_df[pick_df['dataset'] == ds]
        if len(sub) == 0:
            continue
        sc, ci_sc, nb = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['slowdown_contact_pct']))
        sp, ci_sp, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['slowdown_post_pct']))
        vr, ci_vr, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['vb_vp_post']))
        d50, ci_d50, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['d50']))
        d100, _, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['d100']))
        d150, _, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['d150']))
        print(f"    {ds:8s}: N={len(sub):4d} (B={nb:2d}) slowdown_0-50ms={sc:+.2f}% CI=[{ci_sc[0]:+.2f},{ci_sc[1]:+.2f}] "
              f"slowdown_50-150ms={sp:+.2f}% vb/vp={vr:.3f} d(0/50/100/150)=({sub['d0'].median():.1f}/{d50:.1f}/{d100:.1f}/{d150:.1f})")
        summary_m3['pickups'][ds] = {
            'n': int(len(sub)), 'blocks': int(nb),
            'slowdown_contact_pct': sc, 'ci_slowdown_contact': list(ci_sc),
            'slowdown_post_pct': sp, 'ci_slowdown_post': list(ci_sp),
            'vb_vp_post': vr, 'ci_vb_vp': list(ci_vr),
            'd0_med': float(sub['d0'].median()), 'd50_med': d50, 'd100_med': d100, 'd150_med': d150,
        }

    # 3b. Steady Dribbling (>=0.35s, d<=68 px, isolated od>=100 px) & Within-Track Paired v_carry/v_free
    steady_rows = []
    turn_rows = []

    def analyze_steady_and_turns(tracks_iter, hz, dataset_name):
        min_len = round(0.35 * hz)
        step_win = round(0.30 * hz)
        for pid, rows in tracks_iter:
            arr = np.array(rows, dtype=float)
            tks = arr[:, 1].astype(int)
            splits = np.flatnonzero(np.diff(tks) > 2) + 1
            for seg in np.split(arr, splits):
                if len(seg) < min_len:
                    continue
                u_tks = np.arange(int(seg[0, 1]), int(seg[-1, 1]) + 1)
                cols = np.column_stack([np.interp(u_tks, seg[:, 1], seg[:, c]) for c in range(seg.shape[1])])
                px, py, bd, od, bx, by = cols[:, 2], cols[:, 3], cols[:, 4], cols[:, 5], cols[:, 6], cols[:, 7]
                blks = cols[:, 8]

                # Compute instantaneous segment speeds over 5 frames (~83ms at 60Hz, 120ms at 25Hz)
                k_sp = max(2, round(0.08 * hz))
                if len(u_tks) <= 2 * k_sp:
                    continue
                vp_vec = np.column_stack([px[k_sp:] - px[:-k_sp], py[k_sp:] - py[:-k_sp]]) / (k_sp / hz) / W
                vb_vec = np.column_stack([bx[k_sp:] - bx[:-k_sp], by[k_sp:] - by[:-k_sp]]) / (k_sp / hz) / W
                vp_spd = norm(vp_vec, axis=1)
                vb_spd = norm(vb_vec, axis=1)
                bd_mid = bd[k_sp // 2:k_sp // 2 + len(vp_spd)]
                od_mid = od[k_sp // 2:k_sp // 2 + len(vp_spd)]
                blk_mid = blks[k_sp // 2:k_sp // 2 + len(vp_spd)]

                # Free running speed for this same track segment (bd > 110, od > 90, vp_spd > 0.06)
                free_mask = (bd_mid > 110.0) & (od_mid > 90.0) & (vp_spd > 0.06)
                v_free_track = float(np.median(vp_spd[free_mask])) if free_mask.sum() >= 4 else np.nan

                # Steady carry runs: bd_mid <= 68, od_mid >= 100, vp_spd > 0.05
                carry_mask = (bd_mid <= 68.0) & (od_mid >= 100.0) & (vp_spd > 0.05)
                c_idx = np.flatnonzero(carry_mask)
                if len(c_idx) >= min_len:
                    for cseg in np.split(c_idx, np.flatnonzero(np.diff(c_idx) > 1) + 1):
                        if len(cseg) < min_len:
                            continue
                        # Non-overlapping windows of min_len
                        for start in range(0, len(cseg) - min_len + 1, min_len):
                            sl = cseg[start:start + min_len]
                            vp_med = float(np.median(vp_spd[sl]))
                            vb_med = float(np.median(vb_spd[sl]))
                            d_med = float(np.median(bd_mid[sl]))
                            d_std = float(np.std(bd_mid[sl]))
                            d_p90 = float(np.quantile(bd_mid[sl], 0.90))
                            # Alignment of player-to-ball vector vs player velocity
                            i0 = sl[0] + k_sp // 2
                            i1 = sl[-1] + k_sp // 2
                            p_disp = np.array([px[i1] - px[i0], py[i1] - py[i0]])
                            b_disp = np.array([bx[i1] - bx[i0], by[i1] - by[i0]])
                            drift = norm(p_disp - b_disp)
                            steady_rows.append({
                                'dataset': dataset_name,
                                'block': int(blk_mid[sl[0]]),
                                'vp_med': vp_med,
                                'vb_med': vb_med,
                                'vb_vp': float(vb_med / vp_med),
                                'v_free_track': v_free_track,
                                'v_carry_over_free': float(vp_med / v_free_track) if np.isfinite(v_free_track) else np.nan,
                                'd_med': d_med,
                                'd_std': d_std,
                                'd_p90': d_p90,
                                'rel_drift_px': float(drift),
                            })

                # Dribble turns vs free turns (over step_win = 0.30s)
                for i in range(0, len(vp_spd) - step_win, max(2, step_win // 2)):
                    v1, v2 = vp_vec[i], vp_vec[i + step_win]
                    s1, s2 = norm(v1), norm(v2)
                    if s1 < 0.07 or s2 < 0.04:
                        continue
                    cos_t = np.clip((v1 @ v2) / (s1 * s2), -1.0, 1.0)
                    ang = float(np.degrees(np.arccos(cos_t)))
                    if ang < 30.0 or ang > 150.0:
                        continue
                    if np.min(od_mid[i:i + step_win + 1]) < 95.0:
                        continue
                    b_sub = bd_mid[i:i + step_win + 1]
                    if np.max(b_sub) <= 72.0:
                        kind = 'carry_turn'
                    elif np.min(b_sub) > 110.0:
                        kind = 'free_turn'
                    else:
                        continue
                    turn_rows.append({
                        'dataset': dataset_name,
                        'kind': kind,
                        'block': int(blk_mid[i]),
                        'ang_deg': ang,
                        's1': float(s1),
                        's2': float(s2),
                        'retention': float(s2 / s1),
                    })

    analyze_steady_and_turns(y_pickup_tracks, 60.0, 'ref_Y')
    # Add POV 25 Hz tracks (treating each pov file as a continuous player track; odist set to 999 since opponents not tracked)
    for src, df in pov_data.items():
        pov_rows = [(int(r.f), int(r.tick), float(r.px_c), float(r.py_c),
                     float(np.hypot(r.bx - r.px_c, r.by - r.py_c)), 999.0, float(r.bx), float(r.by), int(r.block))
                    for r in df.itertuples()]
        analyze_steady_and_turns([(f'pov_{src}', pov_rows)], 25.0, f'ref_pov_{src}')

    analyze_steady_and_turns(sim_pickup_tracks_raw, 60.0, 'sim_raw')
    analyze_steady_and_turns(sim_pickup_tracks_disp, 60.0, 'sim_disp')

    steady_df = pd.DataFrame(steady_rows)
    steady_df.to_csv(STUDY_DIR / 'dribble_steady.csv', index=False, float_format='%.5f')
    turns_df = pd.DataFrame(turn_rows)
    turns_df.to_csv(STUDY_DIR / 'dribble_turns.csv', index=False, float_format='%.5f')

    print('  3b. Steady dribbling & within-track v_carry/v_free:')
    for ds in ['ref_Y', 'ref_pov_1', 'ref_pov_g', 'sim_raw', 'sim_disp']:
        sub = steady_df[steady_df['dataset'] == ds]
        if len(sub) == 0:
            continue
        paired = sub.dropna(subset=['v_carry_over_free'])
        vr, ci_vr, nb = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['vb_vp']))
        dm, ci_dm, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['d_med']))
        ds_std, _, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['d_std']))
        vc, ci_vc, nb_p = block_bootstrap_ci(paired, 'block', lambda d: np.median(d['v_carry_over_free'])) if len(paired) >= 5 else (np.nan, (np.nan, np.nan), 0)
        print(f"    {ds:10s}: N={len(sub):4d} (B={nb:2d}) vp_med={sub['vp_med'].median():.4f} vb/vp={vr:.4f} "
              f"d_med={dm:.2f} (p90={sub['d_p90'].median():.2f}, std={ds_std:.2f}) "
              f"paired v_carry/v_free={vc:.4f} (N={len(paired)}, CI=[{ci_vc[0]:.4f},{ci_vc[1]:.4f}])")
        summary_m3['steady'][ds] = {
            'n': int(len(sub)), 'blocks': int(nb), 'vp_med': float(sub['vp_med'].median()),
            'vb_vp': vr, 'd_med': dm, 'd_p90': float(sub['d_p90'].median()), 'd_std': ds_std,
            'paired_n': int(len(paired)), 'v_carry_over_free': vc, 'ci_v_carry_over_free': list(ci_vc),
        }

    print('  3b-turns. Dribble turns vs free turns (30-150 deg over 0.30s):')
    for ds in ['ref_Y', 'sim_raw']:
        for kind in ['carry_turn', 'free_turn']:
            sub = turns_df[(turns_df['dataset'] == ds) & (turns_df['kind'] == kind)]
            if len(sub) < 5:
                continue
            ret, ci_r, nb = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['retention']))
            print(f"    {ds:8s} {kind:10s}: N={len(sub):4d} (B={nb:2d}) med_retention={ret:.4f} CI=[{ci_r[0]:.4f},{ci_r[1]:.4f}]")
            summary_m3['turns'][f'{ds}_{kind}'] = {'n': int(len(sub)), 'blocks': int(nb), 'retention': ret, 'ci': list(ci_r)}

    # 3c. Prototype carrying pre-contact zone audit (45.5 < d <= 62 px) + Probe 1 decomposition
    carry_total = 0
    carry_precontact = 0
    for m in sim_matches['matches']:
        for r in m['ticks']:
            bx, by = r[0], r[1]
            for p in r[10]:
                if p[4] == 1:
                    carry_total += 1
                    d = np.hypot(bx - p[0], by - p[1])
                    if d > 45.6:
                        carry_precontact += 1
    precontact_pct = 100.0 * carry_precontact / max(1, carry_total)

    p1 = sim_probes['probe1']
    # Extract exact Probe 1 numbers
    def probe_summary(rows):
        dfp = pd.DataFrame(rows)
        # First contact tick where ball velocity > 0.005
        hit_idx = dfp[dfp['bv'] > 0.005].index
        t0 = int(hit_idx[0]) if len(hit_idx) else 0
        pre_pv = float(dfp.loc[max(0, t0 - 1), 'pv'])
        hit_pv = float(dfp.loc[t0, 'pv'])
        p3_pv = float(dfp.loc[min(len(dfp) - 1, t0 + 3), 'pv'])
        end_pv = float(dfp['pv'].iloc[-1])
        end_bv = float(dfp['bv'].iloc[-1])
        end_d = float(dfp['d'].iloc[-1])
        return {
            't_contact': t0, 'pre_pv': round(pre_pv, 5), 'hit_pv': round(hit_pv, 5),
            'drop_pct': round(100.0 * (hit_pv - pre_pv) / max(1e-6, pre_pv), 2),
            'p50ms_pv': round(p3_pv, 5), 'end_pv': round(end_pv, 5), 'end_bv': round(end_bv, 5),
            'end_d': round(end_d, 2),
        }

    p1_stats = {
        'carry_precontact_pct': round(precontact_pct, 2),
        'carry_total_ticks': int(carry_total),
        '1a_start_run': probe_summary(p1['1a_start_run']),
        '1a_start_sprint': probe_summary(p1['1a_start_sprint']),
        '1b_approach_run': probe_summary(p1['1b_approach_run']),
        '1b_approach_sprint': probe_summary(p1['1b_approach_sprint']),
        'counterfactual_compare': {},
    }
    for key in ['M2_e0_cap1', 'M2_e0_cap0', 'M4_e0_cap1', 'M6_e0_cap1', 'M6_e0_cap0',
                'M6_e30_cap0', 'M10_e0_cap0', 'M10_e30_cap0']:
        p1_stats['counterfactual_compare'][key] = probe_summary(p1['1d_counterfactual'][key]['approach_run'])
    print('  3c. Prototype carrying pre-contact pct:', precontact_pct, '%')
    print('  Probe 1b approach_run:', p1_stats['1b_approach_run'])
    print('  Probe 1b approach_sprint:', p1_stats['1b_approach_sprint'])
    print('  Counterfactuals:', p1_stats['counterfactual_compare'])
    summary_m3['probe1'] = p1_stats
    return summary_m3


# ==============================================================================
# MODULE 4: BETWEEN PLAYERS (CONTACTS, PROBE 3 CALIBRATION, JOINT (M,e,R) FIT)
# ==============================================================================
def measure_contact_window(t, b_xy, p_xy, k_drag=1.33, pre_hi=-0.018, post_lo=0.018, win=0.11):
    """Fit pre and post asymptotes around t=0 and extract normal/tangential kinematic measures."""
    pre = (t >= -win) & (t <= pre_hi)
    post = (t >= post_lo) & (t <= win)
    if pre.sum() < 3 or post.sum() < 3:
        return None
    if np.ptp(t[pre]) < 0.03 or np.ptp(t[post]) < 0.03:
        return None
    # Fit ball with exponential decay k_drag, player with linear over short ~80ms windows
    xb, vb_in, eb_pre = fit_line(path_exp(t[pre], k_drag), b_xy[pre])
    xb_p, vb_out, eb_post = fit_line(path_exp(t[post], k_drag), b_xy[post])
    xp, vp_in, ep_pre = fit_line(t[pre], p_xy[pre])
    xp_p, vp_out, ep_post = fit_line(t[post], p_xy[post])
    if max(eb_pre, eb_post, ep_pre, ep_post) > 2.5:
        return None
    # Normal from player to ball at predicted t=0
    sep_vec = xb - xp
    d0 = norm(sep_vec)
    if d0 < 20.0 or d0 > 70.0:
        return None
    n = sep_vec / d0
    tan = np.array([-n[1], n[0]])
    # Velocities in field-widths/s
    vbn_in, vbt_in = float((vb_in @ n) / W), float((vb_in @ tan) / W)
    vbn_out, vbt_out = float((vb_out @ n) / W), float((vb_out @ tan) / W)
    vpn_in, vpt_in = float((vp_in @ n) / W), float((vp_in @ tan) / W)
    vpn_out, vpt_out = float((vp_out @ n) / W), float((vp_out @ tan) / W)

    v_close = vpn_in - vbn_in  # positive if closing
    if v_close < 0.025:
        return None
    dv_bn = vbn_out - vbn_in
    dv_pn = vpn_out - vpn_in
    v_sep_out = vbn_out - vpn_out
    dv_ball_mag = float(np.hypot(vb_out[0] - vb_in[0], vb_out[1] - vb_in[1]) / W)
    vb_in_mag = float(norm(vb_in) / W)
    vb_out_mag = float(norm(vb_out) / W)
    vp_in_mag = float(norm(vp_in) / W)
    vp_out_mag = float(norm(vp_out) / W)
    return {
        'v_close': float(v_close),
        'alpha_ball': float(dv_bn / v_close),
        'alpha_player': float(-dv_pn / v_close),
        'e_obs': float(v_sep_out / v_close),
        'dv_bn': float(dv_bn),
        'dv_pn': float(dv_pn),
        'dv_ball_mag': dv_ball_mag,
        'v_sep_out': float(v_sep_out),
        'vb_in_mag': vb_in_mag,
        'vb_out_mag': vb_out_mag,
        'vp_in_mag': vp_in_mag,
        'vp_out_mag': vp_out_mag,
        'vbn_in': vbn_in, 'vbn_out': vbn_out,
        'vpn_in': vpn_in, 'vpn_out': vpn_out,
        'et_ball': float(vbt_out / vbt_in) if abs(vbt_in) > 0.03 else np.nan,
        'ball_onto_player': int(abs(vbn_in) > abs(vpn_in) and vbn_in < -0.02),
    }


def run_module4(y_frames_dict, y_tracks, sim_matches, sim_probes):
    print('\n=== MODULE 4: Between Players (Contacts, Probe 3 Calibration, Joint (M,e,R) Fit) ===')

    # 4a. Probe 3 estimator calibration
    p3_rows = []
    t_p3 = (np.arange(25) - 12) / 60.0
    for key, evs in sim_probes['probe3'].items():
        M_true = float(key.split('_')[0][1:])
        e_true = int(key.split('_')[1][1:]) / 100.0
        for bop_flag in [1, 0]:
            sub_res = []
            for ev in evs:
                if ev['ballOntoPlayer'] != bop_flag:
                    continue
                tr = np.array(ev['traj'])
                m = measure_contact_window(t_p3, tr[:, :2], tr[:, 2:4])
                if m is not None:
                    sub_res.append(m)
            if len(sub_res) >= 10:
                df_s = pd.DataFrame(sub_res)
                ab_med = float(df_s['alpha_ball'].median())
                eo_med = float(df_s['e_obs'].median())
                ap_med = float(df_s['alpha_player'].median())
                theory_ab = (1.0 + e_true) * M_true / (M_true + 1.0)
                theory_ap = (1.0 + e_true) / (M_true + 1.0)
                p3_rows.append({
                    'M': M_true, 'e': e_true, 'ball_onto_player': bop_flag, 'n': len(df_s),
                    'theory_alpha_b': theory_ab, 'obs_alpha_b': ab_med,
                    'theory_e': e_true, 'obs_e': eo_med,
                    'theory_alpha_p': theory_ap, 'obs_alpha_p': ap_med,
                })
    p3_df = pd.DataFrame(p3_rows)
    p3_df.to_csv(STUDY_DIR / 'probe3_calibration.csv', index=False, float_format='%.4f')
    print('  Probe 3 calibration (ball-onto-player, sample M=2,4,6,10):')
    print(p3_df[(p3_df['ball_onto_player'] == 1) & (p3_df['M'].isin([2, 4, 6, 10])) & (p3_df['e'].isin([0, 0.2, 0.3, 0.4]))][
        ['M', 'e', 'theory_alpha_b', 'obs_alpha_b', 'obs_e', 'theory_alpha_p', 'obs_alpha_p']
    ].to_string(index=False))

    # 4b. Extract large-sample player-ball contacts from Ref Y & Sim 3v3
    def extract_contacts(tracks_list, frames_lookup, hz, dataset_name, max_n=6000):
        contacts = []
        used_ticks = []
        for pid, rows in tracks_list:
            arr = np.array(rows, dtype=float)
            tks = arr[:, 1].astype(int)
            splits = np.flatnonzero(np.diff(tks) > 2) + 1
            for seg in np.split(arr, splits):
                if len(seg) < 13:
                    continue
                u_tks = np.arange(int(seg[0, 1]), int(seg[-1, 1]) + 1)
                cols = np.column_stack([np.interp(u_tks, seg[:, 1], seg[:, c]) for c in range(seg.shape[1])])
                bd = cols[:, 4]
                od = cols[:, 5]
                px, py, bx, by = cols[:, 2], cols[:, 3], cols[:, 6], cols[:, 7]
                blks = cols[:, 8]
                # Find local minima of bd <= 55
                for i in range(6, len(u_tks) - 6):
                    if bd[i] > 55.0:
                        continue
                    if bd[i] > np.min(bd[i - 3:i + 4]):
                        continue
                    tk = int(u_tks[i])
                    if any(abs(tk - ut) < 12 for ut in used_ticks[-10:]):
                        continue
                    if (np.abs([bx[i], by[i]]) > [HALF_W - 35, HALF_H - 35]).any():
                        continue
                    # Also check if any other player is closer than 55 px during ±6 ticks (crowd check)
                    n_close140 = int(cols[i, 9]) if cols.shape[1] > 9 else (1 if od[i] < 140 else 0)
                    t_win = (u_tks[i - 6:i + 7] - tk) / hz
                    m = measure_contact_window(t_win, np.column_stack([bx[i - 6:i + 7], by[i - 6:i + 7]]),
                                               np.column_stack([px[i - 6:i + 7], py[i - 6:i + 7]]))
                    if m is None:
                        continue
                    # Additional ground-truth kick flag if sim
                    gt_kick = int(cols[i, 10]) if cols.shape[1] > 10 else -1
                    used_ticks.append(tk)
                    # Record raw trajectories [-6..+6] around minimum for replay
                    rel_d_pre3 = float(bd[i - 3])
                    rel_d_post3 = float(bd[i + 3])
                    rel_d_post6 = float(bd[i + 6])
                    contacts.append({
                        'dataset': dataset_name,
                        'tick': tk,
                        'block': int(blks[i]),
                        'dmin': float(bd[i]),
                        'other_d': float(od[i]),
                        'crowd140': int(od[i] < 140.0),
                        'gt_kick': gt_kick,
                        'd_post6': rel_d_post6,
                        **m,
                        '_bx': bx[i - 6:i + 7].tolist(),
                        '_by': by[i - 6:i + 7].tolist(),
                        '_px': px[i - 6:i + 7].tolist(),
                        '_py': py[i - 6:i + 7].tolist(),
                    })
                    if len(contacts) >= max_n:
                        return contacts
        return contacts

    # Prepare Ref Y tracks with crowd count
    y_c_tracks = []
    for pid, rows in y_tracks.items():
        enriched = []
        for f, tk, px, py, tm, bdist, odist in rows:
            info = y_frames_dict.get(tk)
            if info is None or info['ball'] is None:
                continue
            bx, by = info['ball']
            n140 = int((norm(info['players'][:, :2] - [bx, by], axis=1) <= 140.0).sum()) if len(info['players']) else 1
            enriched.append((f, tk, px, py, bdist, odist, bx, by, f // 900, n140))
        if len(enriched) >= 13:
            y_c_tracks.append((pid, enriched))

    sim_c_tracks_raw = []
    sim_c_tracks_disp = []
    for m_idx, m in enumerate(sim_matches['matches'][:30]):
        arr = m['ticks']
        for p_idx in range(6):
            rr, rd = [], []
            for tk, row in enumerate(arr):
                bx, by, sbx, sby, kick_f = row[0], row[1], row[4], row[5], row[6]
                pls = row[10]
                px, py = pls[p_idx][0], pls[p_idx][1]
                dists = [np.hypot(px - pls[j][0], py - pls[j][1]) for j in range(6) if j != p_idx]
                odist = min(dists)
                n140 = sum(1 for p in pls if np.hypot(bx - p[0], by - p[1]) <= 140.0)
                # Check if kick occurred within ±2 ticks of tk
                k_near = 1 if any(arr[k][6] == 1 for k in range(max(0, tk - 2), min(len(arr), tk + 3))) else 0
                rr.append((tk, tk, px, py, np.hypot(bx - px, by - py), odist, bx, by, m_idx, n140, k_near))
                rd.append((tk, tk, px, py, np.hypot(sbx - px, sby - py), odist, sbx, sby, m_idx, n140, k_near))
            sim_c_tracks_raw.append((f'{m_idx}_{p_idx}', rr))
            sim_c_tracks_disp.append((f'{m_idx}_{p_idx}', rd))

    cy_list = extract_contacts(y_c_tracks, y_frames_dict, 60.0, 'ref_Y')
    csim_raw = extract_contacts(sim_c_tracks_raw, None, 60.0, 'sim_raw')
    csim_disp = extract_contacts(sim_c_tracks_disp, None, 60.0, 'sim_disp')

    cdf_all = pd.DataFrame([{k: v for k, v in c.items() if not k.startswith('_')} for c in (cy_list + csim_raw + csim_disp)])
    cdf_all.to_csv(STUDY_DIR / 'contacts_large.csv', index=False, float_format='%.5f')

    # Validate passive filter on sim_raw ground truth gt_kick
    sim_only = cdf_all[cdf_all['dataset'] == 'sim_raw'].copy()
    # Passive filter: dv_ball_mag < 0.22 and v_sep_out <= 0.70 * v_close + 0.05 and vb_out_mag < 0.26
    passive_pred = (sim_only['dv_ball_mag'] < 0.22) & (sim_only['v_sep_out'] <= 0.70 * sim_only['v_close'] + 0.05) & (sim_only['vb_out_mag'] < 0.26)
    tp = int((passive_pred & (sim_only['gt_kick'] == 0)).sum())
    fp = int((passive_pred & (sim_only['gt_kick'] == 1)).sum())
    fn = int((~passive_pred & (sim_only['gt_kick'] == 0)).sum())
    prec = tp / max(1, tp + fp)
    rec = tp / max(1, tp + fn)
    print(f"  Passive filter validation on sim_raw (N={len(sim_only)}, gt_passive={(sim_only['gt_kick']==0).sum()}): precision={prec:.3f}, recall={rec:.3f}")

    summary_m4 = {'passive_filter_val': {'precision': round(prec, 4), 'recall': round(rec, 4)}, 'kinematics': {}, 'between_players': {}}

    def add_passive_col(d):
        return (d['dv_ball_mag'] < 0.22) & (d['v_sep_out'] <= 0.70 * d['v_close'] + 0.05) & (d['vb_out_mag'] < 0.26)

    cdf_all['is_passive'] = add_passive_col(cdf_all)
    cdf_all['rebound_flag'] = cdf_all['v_sep_out'] > 0.02

    print('\n  Contact kinematics (Passive isolated: other_d >= 95 px, is_passive):')
    for ds in ['ref_Y', 'sim_raw', 'sim_disp']:
        for sub_label, mask_expr in [
            ('passive_iso_all', (cdf_all['dataset'] == ds) & cdf_all['is_passive'] & (cdf_all['other_d'] >= 95.0)),
            ('passive_ball_onto_player', (cdf_all['dataset'] == ds) & cdf_all['is_passive'] & (cdf_all['other_d'] >= 95.0) & (cdf_all['ball_onto_player'] == 1)),
            ('passive_player_onto_ball', (cdf_all['dataset'] == ds) & cdf_all['is_passive'] & (cdf_all['other_d'] >= 95.0) & (cdf_all['ball_onto_player'] == 0)),
            ('all_contacts_crowd', (cdf_all['dataset'] == ds) & (cdf_all['crowd140'] == 1)),
        ]:
            sub = cdf_all[mask_expr]
            if len(sub) < 10:
                continue
            ab, ci_ab, nb = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['alpha_ball']))
            eo, ci_eo, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['e_obs']))
            ap, ci_ap, _ = block_bootstrap_ci(sub, 'block', lambda d: np.median(d['alpha_player']))
            reb, ci_reb, _ = block_bootstrap_ci(sub, 'block', lambda d: np.mean(d['rebound_flag']))
            print(f"    {ds:8s} {sub_label:25s}: N={len(sub):4d} (B={nb:2d}) alpha_b={ab:.3f} CI=[{ci_ab[0]:.3f},{ci_ab[1]:.3f}] "
                  f"e_obs={eo:.3f} CI=[{ci_eo[0]:.3f},{ci_eo[1]:.3f}] alpha_p={ap:.3f} rebound%={100*reb:.1f}% dmin={sub['dmin'].median():.2f}")
            summary_m4['kinematics'][f'{ds}_{sub_label}'] = {
                'n': int(len(sub)), 'blocks': int(nb),
                'alpha_ball': ab, 'ci_alpha_ball': list(ci_ab),
                'e_obs': eo, 'ci_e_obs': list(ci_eo),
                'alpha_player': ap, 'ci_alpha_player': list(ci_ap),
                'rebound_frac': reb, 'ci_rebound': list(ci_reb),
                'dmin_med': float(sub['dmin'].median()),
                'et_med': float(sub['et_ball'].median()),
            }

    # 4c. Between-player dynamics: pass chains, crowd speeds, dead/trapped ball ticks
    def compute_between_player_metrics(frames_iter, dataset_name):
        dead_crowd_ticks = 0
        total_crowd_ticks = 0
        crowd_speeds = []
        switches = []  # player A -> player B transfers within <=48 ticks (0.8s)
        last_owner = None  # (pid, tick, bx, by)
        prev_ball = None
        for tk, f_block, bxy, players_xy, pid_list in frames_iter:
            if bxy is None or len(players_xy) == 0:
                continue
            ds = norm(players_xy - bxy, axis=1)
            n70 = int((ds <= 70.0).sum())
            n140 = int((ds <= 140.0).sum())
            spd = np.nan
            if prev_ball is not None and tk - prev_ball[0] in (1, 2):
                spd = float(norm(bxy - prev_ball[1]) * 60.0 / (tk - prev_ball[0]) / W)
                if n140 >= 2 and spd < 1.2:
                    crowd_speeds.append((f_block, spd))
                if n70 >= 2:
                    total_crowd_ticks += 1
                    if spd < 0.05:
                        dead_crowd_ticks += 1
            prev_ball = (tk, bxy)

            j_min = int(np.argmin(ds))
            if ds[j_min] <= 55.0:
                cur_pid = pid_list[j_min]
                if last_owner is not None and last_owner[0] != cur_pid and 3 <= (tk - last_owner[1]) <= 48:
                    dist_pass = float(norm(bxy - last_owner[2]))
                    if dist_pass >= 60.0:
                        pass_spd = dist_pass / ((tk - last_owner[1]) / 60.0) / W
                        switches.append((f_block, dist_pass, (tk - last_owner[1]) / 60.0, pass_spd))
                last_owner = (cur_pid, tk, bxy)

        cs_df = pd.DataFrame(crowd_speeds, columns=['block', 'spd'])
        sw_df = pd.DataFrame(switches, columns=['block', 'dist_px', 'dur_s', 'pass_spd'])
        med_cspd, ci_cspd, nb_c = block_bootstrap_ci(cs_df, 'block', lambda d: np.median(d['spd']))
        p75_cspd, _, _ = block_bootstrap_ci(cs_df, 'block', lambda d: np.quantile(d['spd'], 0.75))
        med_pspd, ci_pspd, nb_s = block_bootstrap_ci(sw_df, 'block', lambda d: np.median(d['pass_spd']))
        return {
            'dataset': dataset_name,
            'crowd_ticks_n70_ge2': int(total_crowd_ticks),
            'dead_crowd_pct_lt005': round(100.0 * dead_crowd_ticks / max(1, total_crowd_ticks), 2),
            'crowd140_ball_spd_med': med_cspd,
            'crowd140_ball_spd_ci': list(ci_cspd),
            'crowd140_ball_spd_p75': p75_cspd,
            'pass_chains_n': int(len(sw_df)),
            'pass_spd_med': med_pspd,
            'pass_spd_ci': list(ci_pspd),
            'pass_dist_med': float(sw_df['dist_px'].median()) if len(sw_df) else np.nan,
        }

    # Build Ref Y frames_iter using stable track IDs per tick
    y_tk_pids = {}
    for pid, rows in y_tracks.items():
        for f, tk, px, py, tm, bdist, odist in rows:
            y_tk_pids.setdefault(tk, []).append((pid, np.array([px, py])))
    y_frames_iter = []
    for tk in sorted(y_frames_dict.keys()):
        info = y_frames_dict[tk]
        plist = y_tk_pids.get(tk, [])
        if info['ball'] is not None and len(plist) > 0:
            pxy = np.array([p[1] for p in plist])
            pids = [p[0] for p in plist]
            y_frames_iter.append((tk, info['frame'] // 900, info['ball'], pxy, pids))

    sim_frames_iter = []
    for m_idx, m in enumerate(sim_matches['matches'][:30]):
        for tk, row in enumerate(m['ticks']):
            bxy = np.array([row[0], row[1]])
            pxy = np.array([[p[0], p[1]] for p in row[10]])
            pids = [f'{m_idx}_{j}' for j in range(6)]
            sim_frames_iter.append((m_idx * 2000 + tk, m_idx, bxy, pxy, pids))

    bp_y = compute_between_player_metrics(y_frames_iter, 'ref_Y')
    bp_sim = compute_between_player_metrics(sim_frames_iter, 'sim_raw')
    pd.DataFrame([bp_y, bp_sim]).to_csv(STUDY_DIR / 'between_players.csv', index=False, float_format='%.5f')
    print('  Between-player metrics (Ref Y vs Sim 3v3):')
    print('   ', bp_y)
    print('   ', bp_sim)
    summary_m4['between_players'] = {'ref_Y': bp_y, 'sim_raw': bp_sim}

    # 4d. Joint 3D (M, e, R) Trajectory Replay Fit
    # Step A: Sanity check on ball-study's exact 54 contacts using ball_sensitivity.py pairs()
    sys.path.insert(0, str(BLIND_DIR))
    import ball_sensitivity as bs
    meta = pd.read_csv(ROOT / 'player-study' / 'events.csv').query("type=='ball'").set_index('id')
    rec_bs = {src: bs.recording(src) for src in 'Y1g'}
    bs_events = [e for src, d in rec_bs.items() for e in bs.pairs(src, d, meta, 'rims')]
    print(f"  Reproducing ball-study 54 contacts (got N={len(bs_events)}) for 3D (M, e, R) grid...")

    Ms = np.array([1.5, 2.0, 3.0, 4.0, 6.0, 10.0, 20.0])
    es = np.array([0.0, 0.10, 0.20, 0.30, 0.40, 0.50])
    Rs = np.array([9.8, 10.8, 11.8, 13.0, 15.5])

    def replay_3d_grid(events_list, mode='drive'):
        x, v, y, u, b, p = [np.stack(col)[:, None, :] for col in list(zip(*events_list))[6:]]
        target = u.copy()
        initial = y.copy()
        dt = 1.0 / 60.0
        decay = np.exp(-1.33 * dt)
        # Flatten (M, e, R) grid
        mg, eg, rg = np.meshgrid(Ms, es, Rs, indexing='ij')
        M_f, e_f, R_f = mg.ravel(), eg.ravel(), rg.ravel()
        share = (M_f / (M_f + 1.0))[None, :, None]
        rest = e_f[None, :, None]
        rad = R_f[None, :, None]
        losses = []
        for i in range(b.shape[2]):
            x = x + v * path_exp(dt, 1.33)
            v = v * decay
            if mode == 'observed':
                prev = p[:, :, i - 1] if i else initial
                y = p[:, :, i]
                u = (y - prev) / dt
            else:
                rate = 16.0 if mode == 'drive' else 0.0
                y = y + target * dt + (u - target) * path_exp(dt, rate)
                u = target + (u - target) * np.exp(-rate * dt)
            d = norm(x - y, axis=-1, keepdims=True)
            normal = (x - y) / np.maximum(d, 1e-8)
            overlap = 35.7 + rad - d
            closing = ((u - v) * normal).sum(-1, keepdims=True)
            active = (overlap >= -0.01) & ((overlap > 0.001) | (closing > 0.01))
            impulse = np.where(active, np.maximum(0.0, closing) * (1.0 + rest), 0.0)
            overlap = np.where(active, overlap, 0.0)
            corr = np.maximum(0.0, overlap) * normal
            x = x + share * corr
            v = v + share * impulse * normal
            y = y - (1.0 - share) * corr
            u = u - (1.0 - share) * impulse * normal
            losses.append(np.stack([norm(x - b[:, :, i], axis=-1), norm(y - p[:, :, i], axis=-1)], axis=-1))
        err = np.stack(losses, axis=2)  # (N_ev, N_grid, 8, 2)
        score = err[:, :, 2:, :].mean(2)  # mean over ticks 0..5 (at = -1..6/60 -> indices 2..7 are t=1..6/60)
        return M_f, e_f, R_f, score[:, :, 0], score[:, :, 1]

    M_f, e_f, R_f, b_err_54, p_err_54 = replay_3d_grid(bs_events, 'drive')
    comb_54 = 0.5 * (b_err_54 + p_err_54)
    base_idx = int(np.flatnonzero((M_f == 2.0) & (e_f == 0.0) & (R_f == 9.8))[0])
    best_idx_54 = int(np.argmin(comb_54.mean(0)))
    print(f"  54-event baseline (M=2, e=0, R=9.8): ball={b_err_54[:,base_idx].mean():.3f}, player={p_err_54[:,base_idx].mean():.3f}, comb={comb_54[:,base_idx].mean():.3f} px")
    print(f"  54-event best: M={M_f[best_idx_54]}, e={e_f[best_idx_54]}, R={R_f[best_idx_54]} -> comb={comb_54[:,best_idx_54].mean():.3f} px (ball={b_err_54[:,best_idx_54].mean():.3f}, player={p_err_54[:,best_idx_54].mean():.3f})")

    # Step B: Build expanded large-sample passive isolated contact event list from Ref Y for 3D replay
    exp_events = []
    for c in cy_list:
        if not (c['other_d'] >= 95.0 and abs(c['dv_ball_mag']) < 0.22 and c['v_sep_out'] <= 0.70 * c['v_close'] + 0.05 and c['vb_out_mag'] < 0.26):
            continue
        b_tr = np.column_stack([c['_bx'], c['_by']])  # 13 ticks: -6..+6
        p_tr = np.column_stack([c['_px'], c['_py']])
        t_pre = np.arange(-6, -1) / 60.0
        xb, vb, eb = fit_line(path_exp(t_pre + 2 / 60.0, 1.33), b_tr[:5])
        xp, vp, ep = fit_line(t_pre + 2 / 60.0, p_tr[:5])
        if max(eb, ep) > 2.1:
            continue
        # Initial state at t=-2/60 -> indices 5..12 correspond to t=-1..+6/60 (8 ticks)
        exp_events.append((
            'Y', c['tick'], c['block'], c['dmin'], c['v_close'] * W, max(eb, ep),
            xb, vb, xp, vp, b_tr[5:13], p_tr[5:13], c['ball_onto_player']
        ))

    if len(exp_events) >= 20:
        bop_flags = np.array([e[12] for e in exp_events])
        exp_for_replay = [e[:12] for e in exp_events]
        _, _, _, b_err_exp, p_err_exp = replay_3d_grid(exp_for_replay, 'drive')
        comb_exp = 0.5 * (b_err_exp + p_err_exp)

        grid_rows = []
        for g_idx in range(len(M_f)):
            grid_rows.append({
                'M': M_f[g_idx], 'e': e_f[g_idx], 'R': R_f[g_idx],
                'ball_54': float(b_err_54[:, g_idx].mean()),
                'player_54': float(p_err_54[:, g_idx].mean()),
                'comb_54': float(comb_54[:, g_idx].mean()),
                'ball_exp': float(b_err_exp[:, g_idx].mean()),
                'player_exp': float(p_err_exp[:, g_idx].mean()),
                'comb_exp': float(comb_exp[:, g_idx].mean()),
                'ball_exp_bop': float(b_err_exp[bop_flags == 1, g_idx].mean()) if (bop_flags == 1).any() else np.nan,
                'ball_exp_pob': float(b_err_exp[bop_flags == 0, g_idx].mean()) if (bop_flags == 0).any() else np.nan,
            })
        grid_df = pd.DataFrame(grid_rows)
        grid_df.to_csv(STUDY_DIR / 'me_joint_grid.csv', index=False, float_format='%.4f')

        best_exp_idx = int(np.argmin(comb_exp.mean(0)))
        best_bop_idx = int(np.argmin(b_err_exp[bop_flags == 1].mean(0))) if (bop_flags == 1).any() else best_exp_idx
        print(f"  Expanded Ref Y passive contacts (N={len(exp_events)}, ball_onto_player={(bop_flags==1).sum()}):")
        print(f"    Baseline (M=2, e=0, R=9.8): comb={comb_exp[:,base_idx].mean():.3f} (ball={b_err_exp[:,base_idx].mean():.3f}, player={p_err_exp[:,base_idx].mean():.3f})")
        print(f"    Best overall: M={M_f[best_exp_idx]}, e={e_f[best_exp_idx]}, R={R_f[best_exp_idx]} -> comb={comb_exp[:,best_exp_idx].mean():.3f} (ball={b_err_exp[:,best_exp_idx].mean():.3f}, player={p_err_exp[:,best_exp_idx].mean():.3f})")
        print(f"    Best ball-onto-player ball err: M={M_f[best_bop_idx]}, e={e_f[best_bop_idx]}, R={R_f[best_bop_idx]} -> ball_bop={b_err_exp[bop_flags==1, best_bop_idx].mean():.3f} vs base={b_err_exp[bop_flags==1, base_idx].mean():.3f}")
        summary_m4['joint_grid'] = {
            'n_54': len(bs_events),
            'base_54_comb': round(float(comb_54[:, base_idx].mean()), 4),
            'best_54': grid_df.iloc[best_idx_54].to_dict(),
            'n_exp': len(exp_events),
            'n_exp_bop': int((bop_flags == 1).sum()),
            'base_exp_comb': round(float(comb_exp[:, base_idx].mean()), 4),
            'base_exp_ball': round(float(b_err_exp[:, base_idx].mean()), 4),
            'base_exp_bop_ball': round(float(b_err_exp[bop_flags == 1, base_idx].mean()), 4),
            'best_exp': grid_df.iloc[best_exp_idx].to_dict(),
            'best_exp_bop': grid_df.iloc[best_bop_idx].to_dict(),
        }
    return summary_m4


# ==============================================================================
# MODULE 5: VISUAL / DISPLAY CONTRIBUTION
# ==============================================================================
def run_module5(sim_matches, cdf_ref):
    print('\n=== MODULE 5: Visual / Display Contribution ===')
    disp_rows = []
    for m_idx, m in enumerate(sim_matches['matches'][:30]):
        arr = m['ticks']
        for tk in range(1, len(arr) - 1):
            bx, by, bvx, bvy, sbx, sby, kick, wall, pin, contact_i, pls = arr[tk]
            shift = float(np.hypot(sbx - bx, sby - by))
            v_mag = float(np.hypot(bvx, bvy))
            # Signed projection along outgoing velocity
            proj = float(((sbx - bx) * bvx + (sby - by) * bvy) / max(1e-6, v_mag)) if v_mag > 0.005 else 0.0
            carrying = any(p[4] == 1 for p in pls)
            cat = 'kick' if kick else ('wall' if wall else ('contact' if contact_i >= 0 else ('carry' if carrying else 'free')))
            disp_rows.append((m_idx, cat, shift, proj))

    ddf = pd.DataFrame(disp_rows, columns=['block', 'cat', 'shift_px', 'proj_px'])
    agg = ddf.groupby('cat').agg(
        n=('shift_px', 'count'),
        shift_med=('shift_px', 'median'),
        shift_p95=('shift_px', lambda s: np.quantile(s, 0.95)),
        proj_med=('proj_px', 'median'),
    ).reset_index()
    agg.to_csv(STUDY_DIR / 'display_audit.csv', index=False, float_format='%.4f')
    print('  displayBall offset by tick category:')
    print(agg.to_string(index=False))

    # Visual overlap in Ref Y vs Prototype (51.0 vs 45.5)
    ref_dmins = cdf_ref[cdf_ref['dataset'] == 'ref_Y']['dmin']
    sim_dmins = cdf_ref[cdf_ref['dataset'] == 'sim_raw']['dmin']
    ov_stats = {
        'ref_Y_dmin_med': round(float(ref_dmins.median()), 2),
        'ref_Y_dmin_p25': round(float(ref_dmins.quantile(0.25)), 2),
        'sim_raw_dmin_med': round(float(sim_dmins.median()), 2),
        'display_by_cat': agg.to_dict(orient='records'),
    }
    print('  Contact dmin quantiles (Ref Y vs Sim Raw):', ov_stats['ref_Y_dmin_med'], 'vs', ov_stats['sim_raw_dmin_med'])
    return ov_stats


def main():
    print('Loading reference tracks and prototype corpus...')
    y_ticks = load_y_clock()
    ball_rec = load_reference_ball_recordings(y_ticks)
    ball_y_rings, y_frames_dict, y_tracks = load_y_full_tracks(y_ticks)
    pov_data = load_pov_player_ball()
    sim_matches, sim_probes = load_sim_data()

    print(f"Loaded: Y_ball={len(ball_rec['Y'])}, 1_ball={len(ball_rec['1'])}, g_ball={len(ball_rec['g'])}, "
          f"Y_frames={len(y_frames_dict)}, Y_tracks={len(y_tracks)}, sim_matches={len(sim_matches['matches'])}")

    s1 = run_module1(ball_rec, y_frames_dict, sim_matches)
    s2 = run_module2(ball_rec, y_frames_dict, sim_matches, sim_probes)
    s3 = run_module3(y_frames_dict, y_tracks, pov_data, sim_matches, sim_probes)
    s4 = run_module4(y_frames_dict, y_tracks, sim_matches, sim_probes)
    cdf_all = pd.read_csv(STUDY_DIR / 'contacts_large.csv')
    s5 = run_module5(sim_matches, cdf_all)

    summary = {'m1': s1, 'm2': s2, 'm3': s3, 'm4': s4, 'm5': s5}
    with open(STUDY_DIR / 'summary_metrics.json', 'w', encoding='utf-8') as fh:
        json.dump(summary, fh, indent=2, ensure_ascii=False)
    print('\nAll modules finished. Saved summary_metrics.json and CSVs to', STUDY_DIR)


if __name__ == '__main__':
    main()
