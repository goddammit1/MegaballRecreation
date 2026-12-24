"""Evaluate all 5 presets from preset_sims.json.gz and preset_probes.json
using the exact same metrics as analyze_ball_weight.py, and compare against Reference.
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


def eval_one_preset(preset_id: str, matches: list, probe: dict, sep_px: float):
    # 1. Wall stats (pin%, e_end, e_side at 67-200ms)
    total_wall = sum(r[7] for m in matches for r in m['ticks'])
    total_pin = sum(r[8] for m in matches for r in m['ticks'])
    pin_pct = 100.0 * total_pin / max(1, total_wall + total_pin)

    wall_evs = []
    for m_idx, m in enumerate(matches):
        arr = m['ticks']
        tk = np.arange(len(arr), dtype=int)
        raw_xy = np.array([[r[0], r[1]] for r in arr])
        p_xy = [np.array([[p[0], p[1]] for p in r[10]]) for r in arr]
        blk = np.full(len(tk), m_idx, dtype=int)
        wall_evs.extend(aw.extract_wall_events(tk, raw_xy, blk, 60.0, preset_id, sim_players=p_xy, inner=0.067, outer=0.20))
    wdf = pd.DataFrame(wall_evs)
    if len(wdf):
        wiso = wdf[(wdf['min_player_d'] >= 85.0) & (wdf['e_t'].isna() | (np.abs(wdf['e_t'] - 1.0) < 0.08))]
        e_end_med = float(wiso[wiso['axis'] == 0]['e_n'].median()) if (wiso['axis'] == 0).any() else np.nan
        e_side_med = float(wiso[wiso['axis'] == 1]['e_n'].median()) if (wiso['axis'] == 1).any() else np.nan
    else:
        e_end_med = e_side_med = np.nan

    # 2. Steady carrying, pickups, contacts & crowd metrics
    carry_total = 0
    carry_precontact = 0
    dead_crowd = 0
    total_crowd = 0
    steady_rows = []
    pickup_rows = []
    contact_rows = []

    for m_idx, m in enumerate(matches):
        arr = m['ticks']
        n_ticks = len(arr)
        for tk in range(1, n_ticks):
            bx, by, bvx, bvy = arr[tk][:4]
            pls = arr[tk][10]
            pxy = np.array([[p[0], p[1]] for p in pls])
            ds = norm(pxy - [bx, by], axis=1)
            if (ds <= 70.0).sum() >= 2:
                total_crowd += 1
                if np.hypot(bvx, bvy) < 0.05:
                    dead_crowd += 1
            for p in pls:
                if p[4] == 1:
                    carry_total += 1
                    if np.hypot(bx - p[0], by - p[1]) > sep_px + 0.1:
                        carry_precontact += 1

        # Per-player time series for steady carry, pickups, and contacts
        bx_arr = np.array([r[0] for r in arr], dtype=float)
        by_arr = np.array([r[1] for r in arr], dtype=float)
        kick_arr = np.array([r[6] for r in arr], dtype=int)
        used_contacts = []

        for p_idx in range(6):
            px = np.array([r[10][p_idx][0] for r in arr], dtype=float)
            py = np.array([r[10][p_idx][1] for r in arr], dtype=float)
            bd = np.hypot(bx_arr - px, by_arr - py)
            od = np.array([
                min(np.hypot(r[10][p_idx][0] - r[10][j][0], r[10][p_idx][1] - r[10][j][1]) for j in range(6) if j != p_idx)
                for r in arr
            ], dtype=float)

            # Steady carry (min_len = 21 ticks = 0.35s, step k_sp = 5)
            k_sp = 5
            vp_spd = np.hypot(px[k_sp:] - px[:-k_sp], py[k_sp:] - py[:-k_sp]) / (k_sp / 60.0) / aw.W
            vb_spd = np.hypot(bx_arr[k_sp:] - bx_arr[:-k_sp], by_arr[k_sp:] - by_arr[:-k_sp]) / (k_sp / 60.0) / aw.W
            bd_m = bd[2:2 + len(vp_spd)]
            od_m = od[2:2 + len(vp_spd)]
            free_m = (bd_m > 110.0) & (od_m > 90.0) & (vp_spd > 0.06)
            v_free = float(np.median(vp_spd[free_m])) if free_m.sum() >= 4 else np.nan
            carry_m = (bd_m <= 68.0) & (od_m >= 100.0) & (vp_spd > 0.05)
            c_idx = np.flatnonzero(carry_m)
            if len(c_idx) >= 21 and np.isfinite(v_free):
                for seg in np.split(c_idx, np.flatnonzero(np.diff(c_idx) > 1) + 1):
                    if len(seg) < 21:
                        continue
                    for st in range(0, len(seg) - 20, 21):
                        sl = seg[st:st + 21]
                        vp_med = float(np.median(vp_spd[sl]))
                        vb_med = float(np.median(vb_spd[sl]))
                        steady_rows.append({
                            'block': m_idx,
                            'v_carry_over_free': vp_med / v_free,
                            'vb_vp': vb_med / vp_med,
                            'd_med': float(np.median(bd_m[sl])),
                        })

            # Pickups (approach slow ball < 0.08 into <= 55 px)
            used_pk = -999
            for i in range(6, n_ticks - 9):
                if i - used_pk < 24:
                    continue
                if not (bd[i] <= 55.0 and bd[i - 1] > 56.0):
                    continue
                if od[i - 6:i + 10].min() < 100.0:
                    continue
                if abs(bx_arr[i]) > aw.HALF_W - 40 or abs(by_arr[i]) > aw.HALF_H - 40:
                    continue
                if bd[i:i + 10].max() > 75.0:
                    continue
                vp_pre = np.hypot(px[i - 2] - px[i - 6], py[i - 2] - py[i - 6]) / (4.0 / 60.0) / aw.W
                vb_pre = np.hypot(bx_arr[i - 2] - bx_arr[i - 6], by_arr[i - 2] - by_arr[i - 6]) / (4.0 / 60.0) / aw.W
                if vp_pre < 0.06 or vb_pre > 0.08:
                    continue
                vp_post = np.hypot(px[i + 9] - px[i + 3], py[i + 9] - py[i + 3]) / (6.0 / 60.0) / aw.W
                vb_post = np.hypot(bx_arr[i + 9] - bx_arr[i + 3], by_arr[i + 3] - by_arr[i + 9]) / (6.0 / 60.0) / aw.W
                if vb_post > 0.24:
                    continue
                used_pk = i
                pickup_rows.append({'block': m_idx, 'slowdown_post_pct': 100.0 * (vp_post - vp_pre) / vp_pre})

            # Contacts (dmin <= sep_px + 8)
            for i in range(6, n_ticks - 6):
                if bd[i] > sep_px + 8.0:
                    continue
                if bd[i] > bd[i - 3:i + 4].min():
                    continue
                if any(abs(i - u) < 12 for u in used_contacts[-8:]):
                    continue
                if abs(bx_arr[i]) > aw.HALF_W - 35 or abs(by_arr[i]) > aw.HALF_H - 35:
                    continue
                if od[i] < 95.0:
                    continue
                if kick_arr[max(0, i - 2):min(n_ticks, i + 3)].any():
                    continue
                t_win = np.arange(-6, 7) / 60.0
                b_win = np.column_stack([bx_arr[i - 6:i + 7], by_arr[i - 6:i + 7]])
                p_win = np.column_stack([px[i - 6:i + 7], py[i - 6:i + 7]])
                res = aw.measure_contact_window(t_win, b_win, p_win)
                if res is None:
                    continue
                used_contacts.append(i)
                contact_rows.append({'block': m_idx, 'dmin': float(bd[i]), 'rebound': int(res['v_sep_out'] > 0.02), **res})

    sdf = pd.DataFrame(steady_rows)
    pkdf = pd.DataFrame(pickup_rows)
    cdf = pd.DataFrame(contact_rows)
    bop = cdf[cdf['ball_onto_player'] == 1] if len(cdf) else cdf

    return {
        'preset': preset_id,
        'M': probe.get('M'),
        'probe_pickup_drop_pct': probe['pickup']['drop_pct'],
        'probe_pickup_end_pv': probe['pickup']['end_pv'],
        'probe_recv_alpha_b': probe['receive']['alpha_ball_single'],
        'probe_recv_recoil': probe['receive']['recoil_ratio'],
        'probe_recv_e_eff': probe['receive']['e_eff'],
        'sim_passive_n': len(cdf),
        'sim_alpha_ball': float(cdf['alpha_ball'].median()) if len(cdf) else np.nan,
        'sim_bop_n': len(bop),
        'sim_bop_alpha_ball': float(bop['alpha_ball'].median()) if len(bop) else np.nan,
        'sim_bop_e_obs': float(bop['e_obs'].median()) if len(bop) else np.nan,
        'sim_bop_rebound_pct': float(100.0 * bop['rebound'].mean()) if len(bop) else np.nan,
        'sim_alpha_player': float(cdf['alpha_player'].median()) if len(cdf) else np.nan,
        'sim_steady_n': len(sdf),
        'sim_v_carry_free': float(sdf['v_carry_over_free'].median()) if len(sdf) else np.nan,
        'sim_d_med': float(sdf['d_med'].median()) if len(sdf) else np.nan,
        'sim_carry_precontact_pct': round(100.0 * carry_precontact / max(1, carry_total), 2),
        'sim_pickup_n': len(pkdf),
        'sim_pickup_slowdown_pct': float(pkdf['slowdown_post_pct'].median()) if len(pkdf) else np.nan,
        'sim_wall_end_en': e_end_med,
        'sim_wall_side_en': e_side_med,
        'sim_wall_pin_pct': round(pin_pct, 2),
        'sim_dead_crowd_pct': round(100.0 * dead_crowd / max(1, total_crowd), 2),
    }


def main():
    with open(STUDY_DIR / 'preset_probes.json', 'r', encoding='utf-8') as fh:
        probes = {p['id']: p for p in json.load(fh)}
    with gzip.open(STUDY_DIR / 'preset_sims.json.gz', 'rt', encoding='utf-8') as fh:
        sims = json.load(fh)
    with open(STUDY_DIR / 'summary_metrics.json', 'r', encoding='utf-8') as fh:
        ref_sum = json.load(fh)

    sep_map = {
        'base': 35.7 + 9.8,
        'm6_e25': 35.7 + 9.8,
        'm8_e25': 35.7 + 9.8,
        'm6_e30': 35.7 + 9.8,
        'm6_e25_r118': 35.7 + 11.8,
    }

    rows = []
    for pid, matches in sims['presets'].items():
        print(f'Analyzing {pid} ({len(matches)} matches)...')
        rows.append(eval_one_preset(pid, matches, probes[pid], sep_map[pid]))

    df = pd.DataFrame(rows)
    df.to_csv(STUDY_DIR / 'preset_comparison.csv', index=False, float_format='%.4f')
    print('\n=== 5-PRESET COMPARISON TABLE ===')
    cols = [
        'preset', 'probe_pickup_drop_pct', 'sim_v_carry_free', 'sim_d_med', 'sim_carry_precontact_pct',
        'sim_alpha_ball', 'sim_bop_alpha_ball', 'sim_bop_e_obs', 'sim_bop_rebound_pct', 'sim_alpha_player',
        'sim_wall_end_en', 'sim_wall_side_en', 'sim_wall_pin_pct', 'sim_dead_crowd_pct'
    ]
    print(df[cols].to_string(index=False))

    # Print Reference benchmarks for direct side-by-side verification
    m4 = ref_sum['m4']['kinematics']
    m3 = ref_sum['m3']
    m2 = ref_sum['m2']['windows']
    print('\n=== REFERENCE TARGETS (Yn3ZQafecNY / POV) ===')
    print(f"  v_carry/v_free: Y={m3['steady']['ref_Y']['v_carry_over_free']:.3f}, pov_1={m3['steady']['ref_pov_1']['v_carry_over_free']:.3f}, pov_g={m3['steady']['ref_pov_g']['v_carry_over_free']:.3f}")
    print(f"  d_med: Y={m3['steady']['ref_Y']['d_med']:.2f}, pov_1={m3['steady']['ref_pov_1']['d_med']:.2f}, pov_g={m3['steady']['ref_pov_g']['d_med']:.2f}")
    print(f"  passive_iso alpha_ball={m4['ref_Y_passive_iso_all']['alpha_ball']:.3f}, bop alpha_ball={m4['ref_Y_passive_ball_onto_player']['alpha_ball']:.3f}, bop e_obs={m4['ref_Y_passive_ball_onto_player']['e_obs']:.3f}, bop rebound%={100*m4['ref_Y_passive_ball_onto_player']['rebound_frac']:.1f}%, alpha_player={m4['ref_Y_passive_iso_all']['alpha_player']:.3f}")
    print(f"  wall 133-300ms: end={m2['133_300']['ref_Y_end']['med_en']:.3f} (ref_all={m2['133_300']['ref_all_end']['med_en']:.3f}), side={m2['133_300']['ref_Y_side']['med_en']:.3f}")
    print(f"  dead_crowd%: Y={ref_sum['m4']['between_players']['ref_Y']['dead_crowd_pct_lt005']}%")


if __name__ == '__main__':
    main()
