"""Canonical feature extractor for the VAEP/EPV state value network.

Exact mathematical mirror of prototype/js/rating/features.js, providing both
single-snapshot extraction (for parity tests) and vectorized NumPy batch
extraction directly from raw 44-float trajectory rows produced by collect.mjs.
"""
from __future__ import annotations

import math
import numpy as np

FIELD_W = 1630.0
FIELD_H = 810.0
HALF_W = FIELD_W / 2.0
HALF_H = FIELD_H / 2.0
GOAL_HALF = 163.0
BALL_DAMPING = 1.33
BALL_SPEED_NORM = 600.0
PLAYER_SPEED_NORM = 230.0

BALL_DIM = 14
PLAYER_DIM = 12
MAX_TEAM_PLAYERS = 3
FORMAT_DIM = 1
RAW_ROW_WIDTH = 44


def _clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v


def _goal_subtended_angle(bx: float, by: float, target_x: float) -> float:
    dx = max(1.0, abs(target_x - bx))
    a1 = math.atan2(GOAL_HALF - by, dx)
    a2 = math.atan2(-GOAL_HALF - by, dx)
    return max(0.0, a1 - a2) / math.pi


def _goal_threat(bx: float, by: float, bvx: float, bvy: float, target_x: float) -> tuple[float, float]:
    direction = 1.0 if target_x > 0 else -1.0
    v_toward = bvx * direction
    if v_toward <= 10.0:
        return 0.0, 0.0

    dist_x = max(0.0, (target_x - bx) * direction)
    proj_y = by + bvy * (dist_x / v_toward)
    aim = _clamp((240.0 - abs(proj_y)) / 100.0, 0.0, 1.0)

    max_reach = v_toward / BALL_DAMPING
    reach = _clamp((max_reach - dist_x + 120.0) / 280.0, 0.0, 1.0)
    speed_factor = _clamp((v_toward - 30.0) / 180.0, 0.0, 1.0)
    on_target = aim * reach * speed_factor

    urgency = 0.0
    if max_reach > dist_x + 1e-3:
        r = dist_x / max_reach
        t_cross = -math.log(max(1e-6, 1.0 - r)) / BALL_DAMPING
        urgency = math.exp(-t_cross / 1.2) * aim
    return on_target, urgency


def _corridor_coverage(px: float, py: float, bx: float, by: float, gx: float) -> float:
    vx = gx - bx
    vy = -by
    length = math.hypot(vx, vy)
    if length < 1e-3:
        return 0.0

    ux = vx / length
    uy = vy / length
    rx = px - bx
    ry = py - by
    along = rx * ux + ry * uy
    frac = _clamp(along / length, 0.0, 1.0)

    along_score = (
        _clamp((along + 35.0) / 85.0, 0.0, 1.0)
        * _clamp((length + 25.0 - along) / 75.0, 0.0, 1.0)
    )
    perp = abs(rx * uy - ry * ux)
    half_width = 110.0 + 50.0 * frac
    lane_score = _clamp(1.0 - perp / half_width, 0.0, 1.0)
    return along_score * lane_score


def _encode_player(p: dict, sign: float, bx: float, by: float) -> list[float]:
    px = sign * (float(p["x"]) - HALF_W)
    py = float(p["y"]) - HALF_H
    pvx = sign * float(p.get("vx", 0.0))
    pvy = float(p.get("vy", 0.0))
    dx = bx - px
    dy = by - py
    dist = math.hypot(dx, dy)
    stamina = _clamp(float(p.get("stamina", 1.0) if p.get("stamina") is not None else 1.0), 0.0, 1.0)
    kick_lock = 1.0 if p.get("kickLock") else 0.0
    return [
        px / HALF_W,
        py / HALF_H,
        _clamp(pvx / PLAYER_SPEED_NORM, -2.0, 2.0),
        _clamp(pvy / PLAYER_SPEED_NORM, -2.0, 2.0),
        dx / HALF_W,
        dy / HALF_H,
        dist / FIELD_W,
        math.exp(-dist / 90.0),
        stamina,
        kick_lock,
        _corridor_coverage(px, py, bx, by, -HALF_W),
        _corridor_coverage(px, py, bx, by, HALF_W),
    ]


def extract_snapshot_features(snapshot: dict, team: str) -> dict[str, np.ndarray | float]:
    """Single-snapshot feature extraction matching JS extractFeatures()."""
    if team not in ("blue", "red"):
        raise ValueError(f'Expected team "blue" or "red", got: {team}')
    sign = 1.0 if team == "blue" else -1.0
    b = snapshot["ball"]
    bx = sign * (float(b["x"]) - HALF_W)
    by = float(b["y"]) - HALF_H
    bvx = sign * float(b.get("vx", 0.0))
    bvy = float(b.get("vy", 0.0))
    speed = math.hypot(bvx, bvy)

    on_target_opp, urgency_opp = _goal_threat(bx, by, bvx, bvy, HALF_W)
    on_target_own, urgency_own = _goal_threat(bx, by, bvx, bvy, -HALF_W)

    ball_feat = np.array([
        bx / HALF_W,
        by / HALF_H,
        _clamp(bvx / BALL_SPEED_NORM, -2.5, 2.5),
        _clamp(bvy / BALL_SPEED_NORM, -2.5, 2.5),
        _clamp(speed / BALL_SPEED_NORM, 0.0, 2.5),
        math.hypot(HALF_W - bx, by) / FIELD_W,
        math.hypot(-HALF_W - bx, by) / FIELD_W,
        _goal_subtended_angle(bx, by, HALF_W),
        _goal_subtended_angle(bx, by, -HALF_W),
        on_target_opp,
        on_target_own,
        urgency_opp,
        urgency_own,
        _clamp((bx + bvx / BALL_DAMPING) / HALF_W, -1.2, 1.2),
    ], dtype=np.float32)

    own = np.zeros((MAX_TEAM_PLAYERS, PLAYER_DIM), dtype=np.float32)
    own_mask = np.zeros(MAX_TEAM_PLAYERS, dtype=np.float32)
    opp = np.zeros((MAX_TEAM_PLAYERS, PLAYER_DIM), dtype=np.float32)
    opp_mask = np.zeros(MAX_TEAM_PLAYERS, dtype=np.float32)

    own_count = 0
    opp_count = 0
    for p in snapshot.get("players", []):
        if p["team"] == team:
            if own_count < MAX_TEAM_PLAYERS:
                own[own_count] = _encode_player(p, sign, bx, by)
                own_mask[own_count] = 1.0
                own_count += 1
        else:
            if opp_count < MAX_TEAM_PLAYERS:
                opp[opp_count] = _encode_player(p, sign, bx, by)
                opp_mask[opp_count] = 1.0
                opp_count += 1

    fmt = float(own_count + opp_count) / float(2 * MAX_TEAM_PLAYERS)
    return {
        "ball": ball_feat,
        "own": own,
        "own_mask": own_mask,
        "opp": opp,
        "opp_mask": opp_mask,
        "format": np.float32(fmt),
    }


def _vec_goal_subtended_angle(bx: np.ndarray, by: np.ndarray, target_x: float) -> np.ndarray:
    dx = np.maximum(1.0, np.abs(target_x - bx))
    a1 = np.arctan2(GOAL_HALF - by, dx)
    a2 = np.arctan2(-GOAL_HALF - by, dx)
    return np.maximum(0.0, a1 - a2) / math.pi


def _vec_goal_threat(
    bx: np.ndarray,
    by: np.ndarray,
    bvx: np.ndarray,
    bvy: np.ndarray,
    target_x: float,
) -> tuple[np.ndarray, np.ndarray]:
    direction = 1.0 if target_x > 0 else -1.0
    v_toward = bvx * direction
    active = v_toward > 10.0
    safe_v = np.where(active, v_toward, 10.0)

    dist_x = np.maximum(0.0, (target_x - bx) * direction)
    proj_y = by + bvy * (dist_x / safe_v)
    aim = np.clip((240.0 - np.abs(proj_y)) / 100.0, 0.0, 1.0)

    max_reach = safe_v / BALL_DAMPING
    reach = np.clip((max_reach - dist_x + 120.0) / 280.0, 0.0, 1.0)
    speed_factor = np.clip((v_toward - 30.0) / 180.0, 0.0, 1.0)
    on_target = np.where(active, aim * reach * speed_factor, 0.0)

    can_reach = active & (max_reach > dist_x + 1e-3)
    ratio = np.where(can_reach, dist_x / np.maximum(max_reach, 1e-6), 0.0)
    t_cross = -np.log(np.maximum(1e-6, 1.0 - ratio)) / BALL_DAMPING
    urgency = np.where(can_reach, np.exp(-t_cross / 1.2) * aim, 0.0)
    return on_target, urgency


def _vec_corridor_coverage(
    px: np.ndarray,
    py: np.ndarray,
    bx: np.ndarray,
    by: np.ndarray,
    gx: float,
) -> np.ndarray:
    vx = gx - bx  # [N, 1]
    vy = -by      # [N, 1]
    length = np.hypot(vx, vy)
    valid = length >= 1e-3
    safe_len = np.where(valid, length, 1.0)

    ux = vx / safe_len
    uy = vy / safe_len
    rx = px - bx
    ry = py - by
    along = rx * ux + ry * uy
    frac = np.clip(along / safe_len, 0.0, 1.0)

    along_score = (
        np.clip((along + 35.0) / 85.0, 0.0, 1.0)
        * np.clip((safe_len + 25.0 - along) / 75.0, 0.0, 1.0)
    )
    perp = np.abs(rx * uy - ry * ux)
    half_width = 110.0 + 50.0 * frac
    lane_score = np.clip(1.0 - perp / half_width, 0.0, 1.0)
    return np.where(valid, along_score * lane_score, 0.0)


def _vec_encode_team(
    raw_players: np.ndarray,  # [N, 3, 6]
    mask: np.ndarray,         # [N, 3]
    sign: float,
    y_sign: float,
    bx: np.ndarray,           # [N, 1]
    by: np.ndarray,           # [N, 1]
) -> np.ndarray:
    px = sign * (raw_players[:, :, 0] - HALF_W)
    py = y_sign * (raw_players[:, :, 1] - HALF_H)
    pvx = sign * raw_players[:, :, 2]
    pvy = y_sign * raw_players[:, :, 3]
    stamina = np.clip(raw_players[:, :, 4], 0.0, 1.0)
    kick_lock = (raw_players[:, :, 5] > 0.5).astype(np.float64)

    dx = bx - px
    dy = by - py
    dist = np.hypot(dx, dy)

    feats = np.stack([
        px / HALF_W,
        py / HALF_H,
        np.clip(pvx / PLAYER_SPEED_NORM, -2.0, 2.0),
        np.clip(pvy / PLAYER_SPEED_NORM, -2.0, 2.0),
        dx / HALF_W,
        dy / HALF_H,
        dist / FIELD_W,
        np.exp(-dist / 90.0),
        stamina,
        kick_lock,
        _vec_corridor_coverage(px, py, bx, by, -HALF_W),
        _vec_corridor_coverage(px, py, bx, by, HALF_W),
    ], axis=-1)
    feats *= mask[:, :, None]
    return feats.astype(np.float32)


def extract_batch_from_raw(
    raw: np.ndarray,
    perspective: str = "blue",
    y_flip: bool = False,
) -> dict[str, np.ndarray]:
    """Vectorized extraction from raw 44-float rows produced by collect.mjs.

    Raw row layout (length >= 41):
      0..3:   ball (x, y, vx, vy) in px / px/s
      4..21:  3 blue players x 6 (x, y, vx, vy, stamina, kickLock)
      22..39: 3 red players  x 6 (x, y, vx, vy, stamina, kickLock)
      40:     teamSize (1, 2, or 3)
    """
    if perspective not in ("blue", "red"):
        raise ValueError(f"Bad perspective: {perspective}")
    rows = np.asarray(raw, dtype=np.float64)
    if rows.ndim != 2 or rows.shape[1] < 41:
        raise ValueError(f"Expected [N, >=41], got {rows.shape}")

    n = rows.shape[0]
    sign = 1.0 if perspective == "blue" else -1.0
    y_sign = -1.0 if y_flip else 1.0

    bx = sign * (rows[:, 0] - HALF_W)
    by = y_sign * (rows[:, 1] - HALF_H)
    bvx = sign * rows[:, 2]
    bvy = y_sign * rows[:, 3]
    speed = np.hypot(bvx, bvy)

    on_target_opp, urgency_opp = _vec_goal_threat(bx, by, bvx, bvy, HALF_W)
    on_target_own, urgency_own = _vec_goal_threat(bx, by, bvx, bvy, -HALF_W)

    ball = np.stack([
        bx / HALF_W,
        by / HALF_H,
        np.clip(bvx / BALL_SPEED_NORM, -2.5, 2.5),
        np.clip(bvy / BALL_SPEED_NORM, -2.5, 2.5),
        np.clip(speed / BALL_SPEED_NORM, 0.0, 2.5),
        np.hypot(HALF_W - bx, by) / FIELD_W,
        np.hypot(-HALF_W - bx, by) / FIELD_W,
        _vec_goal_subtended_angle(bx, by, HALF_W),
        _vec_goal_subtended_angle(bx, by, -HALF_W),
        on_target_opp,
        on_target_own,
        urgency_opp,
        urgency_own,
        np.clip((bx + bvx / BALL_DAMPING) / HALF_W, -1.2, 1.2),
    ], axis=-1).astype(np.float32)

    team_size = np.rint(rows[:, 40]).astype(np.int64)
    slots = np.arange(MAX_TEAM_PLAYERS)[None, :]  # [1, 3]
    mask = (slots < team_size[:, None]).astype(np.float64)  # [N, 3]

    blue_raw = rows[:, 4:22].reshape(n, MAX_TEAM_PLAYERS, 6)
    red_raw = rows[:, 22:40].reshape(n, MAX_TEAM_PLAYERS, 6)
    if perspective == "blue":
        own_raw, opp_raw = blue_raw, red_raw
    else:
        own_raw, opp_raw = red_raw, blue_raw

    bx_col = bx[:, None]
    by_col = by[:, None]
    own = _vec_encode_team(own_raw, mask, sign, y_sign, bx_col, by_col)
    opp = _vec_encode_team(opp_raw, mask, sign, y_sign, bx_col, by_col)
    mask_f32 = mask.astype(np.float32)
    fmt = ((2.0 * team_size) / float(2 * MAX_TEAM_PLAYERS)).astype(np.float32)

    return {
        "ball": ball,
        "own": own,
        "own_mask": mask_f32,
        "opp": opp,
        "opp_mask": mask_f32,
        "format": fmt,
    }
