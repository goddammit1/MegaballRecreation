import argparse
import csv
import json
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np


ROOT = Path(__file__).resolve().parents[1]
TRACKS = ROOT / "data/megaball_replay_tracks.csv"
ANNOTATIONS = ROOT / "data/megaball_replay_events.json"
PLAYERS = ("Akashi", "Khenaro", "Strdzh", "Offender", "ingannamorte", "deepexsense")
FPS = 60


@dataclass(frozen=True)
class Physics:
    width: float = 1629.5
    height: float = 810.5
    goal_height: float = 326
    ball_radius: float = 9.8
    player_radius: float = 35.7
    wall_offset: float = 12.8
    end_wall_offset: float = 12.8
    player_inverse_mass: float = 0.5
    ball_inverse_mass: float = 1.0
    player_bounce: float = 0.30
    wall_bounce: float = 0.77
    end_wall_bounce: float = 0.77
    wall_tangent: float = 0.98
    damping: float = 1.33
    kick_delta: float = 0.334
    kick_range: float = 53.0


@dataclass
class State:
    position: np.ndarray
    velocity: np.ndarray


def load_tracks():
    clips = defaultdict(list)
    with TRACKS.open(encoding="utf-8", newline="") as stream:
        for row in csv.DictReader(stream):
            clips[row["clip"]].append(row)
    return clips


def interpolate(time, sample_time, positions):
    offset = np.searchsorted(sample_time, time, side="right") - 1
    offset = min(max(offset, 0), len(sample_time) - 2)
    span = sample_time[offset + 1] - sample_time[offset]
    fraction = np.clip((time - sample_time[offset]) / span, 0, 1)
    return positions[offset] + fraction * (positions[offset + 1] - positions[offset])


def fit_flight(time, positions, damping, origin_time):
    elapsed = time - origin_time
    displacement_time = -np.expm1(-damping * elapsed) / damping
    design = np.column_stack((np.ones(len(time)), displacement_time))
    origin, velocity = np.linalg.lstsq(design, positions, rcond=None)[0]
    error = np.linalg.norm(positions - design @ np.stack((origin, velocity)), axis=1)
    return State(origin, velocity), float(np.sqrt(np.mean(error**2)))


def travel(state, duration, physics):
    progress = -np.expm1(-physics.damping * duration)
    state.position += state.velocity * (progress / physics.damping)
    state.velocity *= 1 - progress


def advance_walls(state, duration, physics, time, log):
    limits = (
        physics.width / 2 - physics.end_wall_offset - physics.ball_radius,
        physics.height / 2 - physics.wall_offset - physics.ball_radius,
    )
    goal_opening = physics.goal_height / 2 - physics.ball_radius
    remaining = duration
    while remaining > 1e-10:
        hit_time = remaining
        hit = None
        for axis, limit in enumerate(limits):
            speed = state.velocity[axis]
            if abs(speed) < 1e-9:
                continue
            sign = np.sign(speed)
            distance = max(0.0, limit - sign * state.position[axis])
            fraction = distance * physics.damping / abs(speed)
            if fraction >= 1:
                continue
            when = -np.log1p(-fraction) / physics.damping
            if when > hit_time:
                continue
            if axis == 0:
                crossing_y = state.position[1] + state.velocity[1] * (distance / abs(speed))
                if abs(crossing_y) < goal_opening:
                    continue
            hit_time = when
            hit = axis, sign
        travel(state, hit_time, physics)
        remaining -= hit_time
        if hit is None:
            break
        axis, sign = hit
        state.position[axis] = sign * limits[axis]
        restitution = physics.end_wall_bounce if axis == 0 else physics.wall_bounce
        state.velocity[axis] *= -restitution
        state.velocity[1 - axis] *= physics.wall_tangent
        side = ("right" if sign > 0 else "left") if axis == 0 else ("bottom" if sign > 0 else "top")
        log.append({"time": time + duration - remaining, "kind": "wall", "actor": side})


def resolve_players(state, centers, speeds, active, physics, time, log):
    separation = physics.ball_radius + physics.player_radius
    distances = np.linalg.norm(state.position - centers, axis=1)
    active.intersection_update(np.flatnonzero(distances <= separation + 0.75))
    for index in np.argsort(distances):
        offset = state.position - centers[index]
        distance = np.linalg.norm(offset)
        if not 1e-8 < distance < separation:
            continue
        normal = offset / distance
        approach = (state.velocity - speeds[index]) @ normal
        state.position = centers[index] + separation * normal
        if index not in active and approach < 0:
            ball_share = physics.ball_inverse_mass / (physics.ball_inverse_mass + physics.player_inverse_mass)
            change = -(1 + physics.player_bounce) * approach * ball_share
            state.velocity += change * normal
            log.append({"time": time, "kind": "contact", "actor": PLAYERS[index],
                        "change_px_per_s": float(change)})
            active.add(index)


def apply_kick(state, centers, event, physics, time, log):
    offset = state.position - centers[PLAYERS.index(event["actor"])]
    distance = np.linalg.norm(offset)
    hit = 0 < distance <= physics.kick_range
    if hit:
        state.velocity += physics.kick_delta * physics.width * offset / distance
    log.append({"time": time, "kind": "kick" if hit else "missed_kick", "actor": event["actor"],
                "distance": float(distance), "frame": event["frame_after"]})


def replay(rows, annotation, physics, hz, clock, kick_phase):
    frames = np.array([int(row["frame"]) for row in rows])
    ticks = np.array([int(row["tick"]) for row in rows])
    timing = frames if clock == "video" else ticks
    time = (timing - timing[0]) / FPS
    ball = np.array([[float(row["ball_x"]), float(row["ball_y"])] for row in rows])
    players = np.array([[[float(row[f"{name}_{axis}"]) for axis in "xy"] for name in PLAYERS] for row in rows])
    distinct = np.r_[True, np.diff(time) > 0]
    key_time, key_players = time[distinct], players[distinct]
    initial = distinct & (frames <= annotation["fit_end_frame"])
    state, fit_error = fit_flight(time[initial], ball[initial], physics.damping, time[0])
    event_time = dict(zip(frames, time))
    kicks = []
    for event in annotation["events"]:
        if event["kind"] == "kick":
            before, after = event_time[event["frame_before"]], event_time[event["frame_after"]]
            kicks.append((before + kick_phase * (after - before), event))
    kicks.sort(key=lambda item: item[0])

    log = []
    positions = []
    active = set()
    now = time[0]
    kick_index = 0
    for sample in time:
        while now < sample - 1e-10:
            next_kick, event = kicks[kick_index] if kick_index < len(kicks) else (np.inf, None)
            stop = min(sample, now + 1 / hz, next_kick)
            advance_walls(state, stop - now, physics, now, log)
            centers = interpolate(stop, key_time, key_players)
            old_centers = interpolate(stop - 2 / FPS, key_time, key_players)
            resolve_players(state, centers, (centers - old_centers) * (FPS / 2), active, physics, stop, log)
            if abs(stop - next_kick) <= 1e-10:
                apply_kick(state, centers, event, physics, stop, log)
                kick_index += 1
            now = stop
        positions.append(state.position.copy())

    positions = np.array(positions)
    errors = np.linalg.norm(positions - ball, axis=1)
    scored = distinct & (frames > annotation["fit_end_frame"])
    return frames, time, ball, positions, errors, scored, fit_error, log


def sustained_exit(errors, scored, threshold):
    idx = np.flatnonzero(scored)
    outside = errors[idx] > threshold
    first = np.flatnonzero(outside[:-2] & outside[1:-1] & outside[2:])
    return idx[first[0]] if len(first) else None


def summary(result):
    frames, time, _, _, errors, scored, init_error, log = result
    metrics = {"duration_s": float(time[-1]), "initial_rmse_px": init_error}
    for threshold in (5, 10):
        index = sustained_exit(errors, scored, threshold)
        metrics[f"exit_{threshold}_frame"] = int(frames[index]) if index is not None else None
        metrics[f"within_{threshold}_s"] = float(time[index] if index is not None else time[-1])
        metrics[f"within_{threshold}_fraction"] = float(np.mean(errors[scored] <= threshold))
    metrics["full_rmse_px"] = float(np.sqrt(np.mean(errors[scored] ** 2)))
    metrics["kicks_hit"] = sum(event["kind"] == "kick" for event in log)
    metrics["kicks_missed"] = sum(event["kind"] == "missed_kick" for event in log)
    return metrics


def local_diagnostics(rows, annotation, result, physics):
    frames, time, observed, *_ = result
    distinct = np.r_[True, np.diff(time) > 0]
    event_time = dict(zip(frames, time))
    for event in annotation["events"]:
        if "before_fit" not in event:
            continue
        low, high = (event_time[event[key]] for key in ("frame_before", "frame_after"))
        midpoint = (low + high) / 2
        fits = []
        for start, end in (event["before_fit"], event["after_fit"]):
            use = distinct & (frames >= start) & (frames <= end)
            fits.append(fit_flight(time[use], observed[use], physics.damping, midpoint)[0])
        before, after = fits
        if event["kind"] == "wall":
            # Intersection of the two damped trajectories in the wall-normal coordinate.
            approach, rebound = before.velocity[0], after.velocity[0]
            duration = (after.position[0] - before.position[0]) / (approach - rebound)
            x = before.position[0] + approach * duration
            yield {
                "frame": event["frame_after"], "kind": "right_wall",
                "inward_px": round(physics.width / 2 - x, 2),
                "restitution": round(abs(rebound / approach), 3),
            }
        else:
            actor = event["actor"]
            player = np.array([[float(row[f"{actor}_{axis}"]) for axis in "xy"] for row in rows])
            offsets = []
            for timestamp in (low, midpoint, high):
                flight_time = -np.expm1(-physics.damping * (timestamp - midpoint)) / physics.damping
                position = before.position + before.velocity * flight_time
                offsets.append(position - interpolate(timestamp, time[distinct], player[distinct]))
            impulse = after.velocity - before.velocity
            normal = offsets[1]
            angle = np.degrees(np.arctan2(np.linalg.det(np.stack((normal, impulse))), normal @ impulse))
            yield {
                "frame": event["frame_after"], "kind": "kick", "actor": actor,
                "distances_px": np.round(np.linalg.norm(offsets, axis=1), 2).tolist(),
                "delta_fields_per_s": round(np.linalg.norm(impulse) / physics.width, 3),
                "angle_degrees": round(angle, 1),
            }


def main():
    parser = argparse.ArgumentParser(description="Replay a measured ball trajectory with prescribed player tracks.")
    parser.add_argument("--hz", type=int, default=120)
    parser.add_argument("--clock", choices=("adjusted", "video"), default="adjusted")
    parser.add_argument("--kick-phase", type=float, default=0.5)
    parser.add_argument("--kick-range", type=float, default=53)
    parser.add_argument("--end-wall-offset", type=float, default=12.8)
    parser.add_argument("--end-wall-bounce", type=float, default=0.77)
    parser.add_argument("--player-inverse-mass", type=float, default=0.5)
    parser.add_argument("--predictions", type=Path)
    parser.add_argument("--log", type=Path)
    parser.add_argument("--local", action="store_true", help="Measure the annotated impact windows independently.")
    options = parser.parse_args()
    if options.hz <= 0 or options.kick_range <= 0 or options.player_inverse_mass < 0:
        parser.error("Use a positive step rate and kick range and a nonnegative inverse mass.")
    if not 0 <= options.kick_phase <= 1 or not 0 <= options.end_wall_bounce <= 1:
        parser.error("Use a kick phase and restitution in [0, 1].")
    physics = Physics(kick_range=options.kick_range, end_wall_offset=options.end_wall_offset,
                      end_wall_bounce=options.end_wall_bounce, player_inverse_mass=options.player_inverse_mass)
    annotations = json.loads(ANNOTATIONS.read_text(encoding="utf-8"))
    predictions = []
    events = {}
    for clip, rows in load_tracks().items():
        result = replay(rows, annotations[clip], physics, options.hz, options.clock, options.kick_phase)
        frames, time, observed, modeled, errors, scored, _, log = result
        events[clip] = {"metrics": summary(result), "events": log}
        print(clip, json.dumps(events[clip]["metrics"]))
        if options.local:
            events[clip]["local"] = list(local_diagnostics(rows, annotations[clip], result, physics))
            for diagnostic in events[clip]["local"]:
                print(" ", json.dumps(diagnostic))
        for frame, t, ref, sim, error, use in zip(frames, time, observed, modeled, errors, scored):
            predictions.append([clip, frame, t, *ref, *sim, error, int(use)])
    if options.predictions:
        with options.predictions.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream, lineterminator="\n")
            writer.writerow("clip frame elapsed_s observed_x observed_y simulated_x simulated_y error_px scored".split())
            writer.writerows(predictions)
    if options.log:
        options.log.write_text(json.dumps(events, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
