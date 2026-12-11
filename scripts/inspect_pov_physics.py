"""Screen POV tracks for impulses, uninterrupted flights and side-wall bounces."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np
from scipy.optimize import minimize_scalar

from calibrate_ball_events import angle_degrees, bearing, regress, rmse
from replay_ball_physics import ROOT
from track_elmanzho_pov import FIELD_HEIGHT, FIELD_WIDTH, FPS


FIELD_KEYS = ("field_x", "field_y")
BALL_KEYS = ("ball_x", "ball_y")
ACTOR_KEYS = ("player_x", "player_y")


def points(rows, fields):
    return np.array([[float(row[k]) if row[k] else np.nan for k in fields] for row in rows])


def estimate_event(ball, time, split, damping=1.33):
    before, incoming, residual_in, _ = regress(time[:split], ball[:split], 0, damping)
    after, outgoing, residual_out, _ = regress(time[split:], ball[split:], 0, damping)
    change = outgoing - incoming
    gap = after - before
    # In transformed time, both damped flights are straight lines. Find their
    # closest approach inside the video interval containing the velocity change.
    earliest = -np.expm1(-damping * time[split-1]) / damping
    travel = np.clip(-(gap @ change) / max(change @ change, 1e-8), earliest, 0)
    phase = -np.log1p(-damping * travel) / damping
    meeting = before + incoming * travel
    return (change * np.exp(-damping * phase), phase, meeting, incoming, outgoing,
            float(np.linalg.norm(gap + change * travel)), max(rmse(residual_in, 0), rmse(residual_out, 0)))


def local_maximum(rows, rating, separation):
    chosen = []
    for row in sorted(rows, key=lambda x: x[rating], reverse=True):
        if all(abs(row["frame"] - other["frame"]) > separation for other in chosen):
            chosen.append(row)
    return sorted(chosen, key=lambda x: x["frame"])


def event_candidates(source, rows):
    frames = np.array([int(row["frame"]) for row in rows])
    ball, field, actor = points(rows, BALL_KEYS), points(rows, FIELD_KEYS), points(rows, ACTOR_KEYS)
    scores = np.array([float(row["ball_score"]) for row in rows])
    distances = np.linalg.norm(ball - actor, axis=1)
    kicks, walls = [], []
    for i in range(5, len(rows) - 4):
        window = slice(i-5, i+5)
        if frames[i+4] - frames[i-5] != 9 or np.min(scores[window]) < 0.79:
            continue
        if np.max(np.linalg.norm(np.diff(field[window], axis=0), axis=1)) > 28:
            continue
        t = (frames[window] - frames[i]) / FPS
        positions = ball[window]
        change, phase, meeting, incoming, outgoing, gap, noise = estimate_event(positions, t, 5)
        impulse = float(np.linalg.norm(change) / FIELD_WIDTH)
        if impulse < 0.12 or impulse > 0.75 or noise > 7:
            continue
        ray = [None, None]
        if np.isfinite(actor[i-1:i+1]).all():
            hitter = actor[i] + (actor[i] - actor[i-1]) * (phase * FPS)
            offset = meeting - hitter
            ray = [float(np.linalg.norm(offset)), float(angle_degrees(bearing(change) - bearing(offset)))]
        row = {
            "source": source, "frame": int(frames[i]), "video_s": frames[i] / FPS,
            "phase_ms_from_video_frame": phase * 1000, "impulse_field_s": impulse,
            "position_gap_px": gap, "largest_step_px": float(np.max(np.linalg.norm(np.diff(positions, axis=0), axis=1))),
            "fit_rmse_px": noise, "ball_x": float(meeting[0]), "ball_y": float(meeting[1]),
            "self_distance_px": ray[0], "self_angle_deg": ray[1],
            "nearest_visible_self_px": float(np.min(distances[i-1:i+1])) if np.isfinite(distances[i-1:i+1]).all() else None,
            "outline_prev": rows[i-1]["outline"] or None, "outline_now": rows[i]["outline"] or None,
            "rating": impulse / (1 + noise / 4),
        }
        near_wall = abs(meeting[1]) > FIELD_HEIGHT / 2 - 48
        is_wall = (near_wall and np.sign(meeting[1]) * incoming[1] > 120
                   and np.sign(meeting[1]) * outgoing[1] < -60
                   and abs(change[0]) < 0.25 * abs(change[1]))
        if is_wall:
            walls.append(dict(row, restitution=float(-outgoing[1] / incoming[1]),
                              distance_from_line_px=float(FIELD_HEIGHT / 2 - abs(meeting[1])),
                              wall="bottom" if meeting[1] > 0 else "top"))
        elif impulse >= 0.21:
            kicks.append(row)
    return local_maximum(kicks, "rating", 4), local_maximum(walls, "rating", 5)


def flights(source, rows):
    frames = np.array([int(row["frame"]) for row in rows])
    ball, field = points(rows, BALL_KEYS), points(rows, FIELD_KEYS)
    score = np.array([float(row["ball_score"]) for row in rows])
    estimates = []
    for index in range(len(rows) - 18):
        stop = index + 19
        time = (frames[index:stop] - frames[index]) / FPS
        position = ball[index:stop]
        if frames[stop-1] - frames[index] != 18 or min(score[index:stop]) < 0.83:
            continue
        delta = np.diff(position, axis=0)
        step = np.linalg.norm(delta, axis=1)
        displacement = np.linalg.norm(position[-1] - position[0])
        if displacement < 85 or np.max(step) > 42 or displacement < 0.99 * step.sum():
            continue
        if np.max(np.linalg.norm(np.diff(field[index:stop], axis=0), axis=1)) > 25:
            continue
        if np.max(np.abs(position[:, 1])) > FIELD_HEIGHT/2 - 33 or np.max(np.abs(position[:, 0])) > FIELD_WIDTH/2 - 33:
            continue
        fit = minimize_scalar(lambda k: rmse(regress(time, position, 0, k)[2], 0),
                              bounds=(0.10, 4), method="bounded")
        if not 0.2 < fit.x < 3.8 or fit.fun >= 3.2:
            continue
        mid = index + 9
        estimates.append({"source": source, "frame": int(frames[mid]), "video_s": frames[mid] / FPS,
                          "first_frame": int(frames[index]), "last_frame": int(frames[stop-1]),
                          "damping_s_inverse": float(fit.x), "fit_rmse_px": float(fit.fun),
                          "rmse_fixed_1_33_px": rmse(regress(time, position, 0, 1.33)[2], 0),
                          "distance_px": float(displacement),
                          "rating": float(displacement / (1 + fit.fun))})
    return local_maximum(estimates, "rating", 26)


def outline_changes(source, rows):
    by_frame = {int(row["frame"]): row for row in rows}
    for frame, row in by_frame.items():
        if row["outline"] != "0":
            continue
        start = frame
        while by_frame.get(start-1, {}).get("outline") == "1":
            start -= 1
        if start == frame:
            continue
        yield {"source": source, "on_frame": start, "off_frame": frame,
               "video_s": frame / FPS, "onset_observed": by_frame.get(start-1, {}).get("outline") == "0",
               "duration_s": (frame - start) / FPS,
               "distance_last_on_px": float(by_frame[frame-1]["distance_px"]),
               "distance_first_off_px": float(row["distance_px"])}


def video_window(rows, first, last):
    observed = [rows[frame] for frame in range(first, last+1)]
    return np.arange(first, last+1) / FPS, points(observed, BALL_KEYS)


def state_midpoints(time, ball):
    # Keep one representative for an almost exact repeat. The midpoint is a
    # clock sensitivity check, not an estimate of the game's missing ticks.
    boundaries = np.r_[0, np.flatnonzero(np.linalg.norm(np.diff(ball, axis=0), axis=1) > 0.15) + 1, len(ball)]
    sections = [slice(a, b) for a, b in zip(boundaries[:-1], boundaries[1:])]
    return np.array([time[section].mean() for section in sections]), np.array(
        [ball[section].mean(axis=0) for section in sections])


def flight_estimate(time, positions):
    origin = time[0]
    loss = lambda k: rmse(regress(time, positions, origin, k)[2], 0)
    fit = minimize_scalar(loss, bounds=(0.10, 4), method="bounded")
    return {"damping": float(fit.x), "rmse_px": float(fit.fun), "rmse_at_1_33_px": loss(1.33)}


def fit_reviewed(rows, entries):
    indexed = {int(row["frame"]): row for row in rows}

    def event(frame, kind, before=5, after=5):
        time, ball = video_window(indexed, frame-before, frame+after-1)
        edge = time[before]

        def summarize(ts, positions, split):
            change, phase, meeting, incoming, outgoing, gap, noise = estimate_event(positions, ts - edge, split)
            estimate = {"impulse_field_s": float(np.linalg.norm(change) / FIELD_WIDTH),
                        "position_gap_px": gap, "max_side_rmse_px": noise, "phase_ms": phase * 1000}
            if kind == "wall":
                estimate.update(restitution=float(-outgoing[1] / incoming[1]),
                                distance_from_line_px=float(FIELD_HEIGHT/2 - abs(meeting[1])))
            return estimate

        a, pa = state_midpoints(time[:before], ball[:before])
        b, pb = state_midpoints(time[before:], ball[before:])
        raw = summarize(time, ball, before)
        midpoint = summarize(np.r_[a, b], np.vstack((pa, pb)), len(a)) if min(len(a), len(b)) >= 3 else None
        step = float(np.linalg.norm(ball[before] - ball[before-1]))
        return {"frame": frame, "video_s": edge, "transition_step_px": step,
                "video_clock": raw, "collapsed_duplicates": midpoint}

    flights = []
    for frame in entries["free_flights"]:
        time, ball = video_window(indexed, frame-9, frame+9)
        mid, positions = state_midpoints(time, ball)
        flights.append({"frame": frame, "video_s": frame / FPS, "repeated_states": len(time) - len(mid),
                        "video_clock": flight_estimate(time, ball),
                        "collapsed_duplicates": flight_estimate(mid, positions)})

    own = []
    for entry in entries["local_impulses"]:
        frame = entry["frame"]
        row = dict(entry, **event(frame, "kick", 4, 3 if frame == 1534 else 5))
        previous = indexed[frame-1]["distance_px"]
        row.update(elapsed_from_visible_run_onset_ms=(frame - entry["on"]) * 1000 / FPS,
                   visible_run_ms=(entry["off"] - entry["on"]) * 1000 / FPS if entry["off"] else None,
                   onset_observed=indexed.get(entry["on"] - 1, {}).get("outline") == "0",
                   previous_frame_distance_px=float(previous) if previous else None)
        own.append(row)

    holds = []
    for entry in entries["holds_without_plain_kick"]:
        on, off = entry["on"], entry["off"]
        _, ball = video_window(indexed, off-2, off+1)
        steps = np.linalg.norm(np.diff(ball, axis=0), axis=1)
        samples = [indexed[f]["distance_px"] for f in range(on, off) if f in indexed and indexed[f]["distance_px"]]
        holds.append(dict(entry, duration_ms=(off-on) * 1000 / FPS,
                          min_distance_while_on_px=min(map(float, samples)),
                          last_on_distance_px=float(indexed[off-1]["distance_px"]),
                          first_off_distance_px=float(indexed[off]["distance_px"]),
                          steps_around_off_px=list(steps)))

    return {"free_flights": flights, "side_bounces": [event(frame, "wall") for frame in entries["side_bounces"]],
            "foreign_impulses": [event(frame, "kick") for frame in entries["foreign_impulses"]],
            "local_impulses": own, "holds_without_plain_kick": holds}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tracks", nargs="+", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--reviewed", type=Path)
    args = parser.parse_args()
    grouped = {}
    for path in args.tracks:
        with path.open(encoding="utf-8-sig", newline="") as stream:
            for row in csv.DictReader(stream):
                grouped.setdefault(row["source"], []).append(row)
    result = {}
    reviewed = json.loads(args.reviewed.read_text(encoding="utf-8")) if args.reviewed else None
    for source, rows in grouped.items():
        rows.sort(key=lambda row: int(row["frame"]))
        if reviewed:
            result[source] = fit_reviewed(rows, reviewed[source])
            continue
        kicks, walls = event_candidates(source, rows)
        result[source] = {
            "tracked": len(rows), "local_player_tracked": sum(bool(row["player_x"]) for row in rows),
            "kicks": kicks, "walls": walls, "flights": flights(source, rows),
            "outline_changes": list(outline_changes(source, rows)),
        }
    out = json.dumps(result, indent=2, allow_nan=False)
    if args.output:
        args.output.write_text(out + "\n", encoding="utf-8")
    else:
        print(out)


if __name__ == "__main__":
    main()
