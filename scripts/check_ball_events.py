import argparse
import csv
import json
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.optimize import minimize_scalar

from replay_ball_physics import ANNOTATIONS, FPS, ROOT, Physics, fit_flight, load_tracks


@dataclass(frozen=True)
class Track:
    frames: np.ndarray
    time: np.ndarray
    ball: np.ndarray
    player: np.ndarray | None = None


@dataclass(frozen=True)
class Event:
    kind: str
    actor: str
    low: float
    high: float
    pre: Track
    post: Track
    early: np.ndarray


def read_groups(name, field):
    groups = defaultdict(list)
    with (ROOT / "data" / name).open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            groups[int(row[field])].append(row)
    return groups


def make_track(rows, frame_key, clock_key, ball, player=None):
    frames = np.array([int(row[frame_key]) for row in rows])
    time = frames / FPS if clock_key is None else np.array([float(row[clock_key]) for row in rows])
    if clock_key == "tick":
        time /= FPS
    return Track(frames, time, np.array([ball(row) for row in rows]),
                 np.array([player(row) for row in rows]) if player is not None else None)


def xy(row, prefix, scale=1, suffix=""):
    return [float(row[f"{prefix}{axis}{suffix}"]) * scale for axis in "xy"]


def make_event(track, kind, actor, before, after, lower, upper):
    timestamp = dict(zip(track.frames, track.time))
    low, high = timestamp[before], timestamp[after]
    distinct = np.r_[True, np.diff(track.time) > 1e-6]
    inbound = distinct & (track.frames >= lower) & (track.frames <= before) & (track.time >= low - 0.202)
    outgoing = distinct & (track.frames >= after) & (track.frames <= upper) & (track.time <= high + 0.302)
    early = track.time[outgoing] <= high + 0.071
    if low >= high or inbound.sum() < 4 or early.sum() < 3 or (~early).sum() < 3:
        return None

    def select(mask):
        return Track(track.frames[mask], track.time[mask] - low, track.ball[mask],
                     track.player[mask] if track.player is not None else None)

    return Event(kind, actor, 0.0, high - low, select(inbound), select(outgoing), early)


def collect_events(adjusted, quiet=False):
    annotations = json.loads(ANNOTATIONS.read_text(encoding="utf-8"))
    for clip, rows in load_tracks().items():
        events = annotations[clip]["events"]
        for i, annotation in enumerate(events):
            before, after = annotation["frame_before"], annotation["frame_after"]
            kind, actor = annotation["kind"], annotation["actor"]
            if annotation.get("confidence"):
                if not quiet:
                    print(f"{after} skipped: {annotation['confidence']}")
                continue
            lower = annotation.get("before_fit", [events[i-1]["frame_after"] + 1 if i else int(rows[0]["frame"])])[0]
            upper = events[i+1]["frame_before"] if i+1 < len(events) else int(rows[-1]["frame"])
            if after == 11944:
                upper = 11961  # The original passive-contact audit bounds the free rebound.
            track = make_track(rows, "frame", "tick" if adjusted else None, lambda row: xy(row, "ball_"),
                               (lambda row: xy(row, actor + "_")) if kind != "wall" else None)
            yield after, make_event(track, kind, actor, before, after, lower, upper)

    width = Physics().width
    kicks = read_groups("megaball_kick_motion_samples.csv", "kick_frame_0_based")
    for anchor in (4527, 5955):
        rows = kicks[anchor]
        actor = rows[0]["actor"]
        track = make_track(rows, "frame_0_based", "estimated_time_s" if adjusted else None,
                           lambda row: xy(row, "ball_", width, "_field"),
                           lambda row: xy(row, "player_", width, "_field"))
        yield anchor, make_event(track, "kick", actor, anchor-1, anchor, anchor-11, anchor+20)

    contacts = read_groups("megaball_passive_contact_samples.csv", "contact_anchor_frame_0_based")
    rows = contacts[12602]
    track = make_track(rows, "frame_0_based", "elapsed_adjusted_from_anchor_s" if adjusted else None,
                       lambda row: xy(row, "ball_", width, "_field"),
                       lambda row: xy(row, "player_", width, "_field"))
    yield 12602, make_event(track, "contact", "Strdzh", 12601, 12602, 12591, 12619)

    walls = read_groups("megaball_wall_bounce_samples.csv", "closest_frame_0_based")
    for anchor in (4398, 6043, 7380, 7445, 8216, 8252, 10579, 10658, 10702):
        rows = walls[anchor]
        side = rows[0]["wall_side"]
        sign = -1 if side == "top" else 1
        track = make_track(rows, "frame_0_based", "estimated_time_s" if adjusted else None,
                           lambda row: [float(row["x_field"]) * width, sign * (
                               Physics().height / 2 - float(row["inward_from_painted_line_field"]) * width)])
        pre = [int(row["frame_0_based"]) for row in rows if row["sample_segment"] == "approach"]
        yield anchor, make_event(track, "wall", side, anchor-1, anchor+1, min(pre), int(rows[-1]["frame_0_based"]))


def flight_time(elapsed, damping):
    return -np.expm1(-damping * elapsed) / damping


class EventFit:
    def __init__(self, event, physics):
        self.event = event
        self.physics = physics
        self.state, self.pre_rmse = fit_flight(event.pre.time, event.pre.ball, physics.damping, 0.0)
        if event.pre.player is not None:
            player_time = event.pre.time[-7:]
            local_player = event.pre.player[-7:]
            position, self.player_velocity = np.polynomial.polynomial.polyfit(player_time, local_player, 1)
            residual = local_player - position - player_time[:, None] * self.player_velocity
            variance = np.sum(residual**2, axis=0) / (len(player_time) - 2)
            self.player_velocity_sigma = np.sqrt(np.maximum(0.5**2, variance) / np.sum((player_time - player_time.mean())**2))
            self.player_time = np.r_[event.pre.time, event.post.time]
            self.player = np.concatenate((event.pre.player, event.post.player))

    def impact(self, phase, origin, velocity, player_offset=0, player_velocity_offset=0):
        event, ph = self.event, self.physics
        position = origin + velocity * flight_time(phase, ph.damping)[..., None]
        incoming = velocity * np.exp(-ph.damping * phase)[..., None]
        if event.kind == "wall":
            side = event.actor in ("left", "right")
            axis = 0 if side else 1
            restitution = ph.end_wall_bounce if side else ph.wall_bounce
            impulse = incoming * (ph.wall_tangent - 1)
            impulse[..., axis] = -(1 + restitution) * incoming[..., axis]
            size = ph.width if side else ph.height
            offset = ph.end_wall_offset if side else ph.wall_offset
            gap = size / 2 - offset - ph.ball_radius - np.abs(position[..., axis])
            return impulse, gap, None, None

        actor = np.stack([np.interp(phase, self.player_time, self.player[:, axis]) for axis in range(2)], axis=-1)
        offset = position - actor - player_offset
        distance = np.linalg.norm(offset, axis=-1)
        normal = offset / distance[..., None].clip(1e-9)
        relative = incoming - self.player_velocity - player_velocity_offset
        transverse = normal[..., 0] * relative[..., 1] - normal[..., 1] * relative[..., 0]
        if event.kind == "kick":
            return ph.kick_delta * ph.width * normal, distance, normal, transverse
        approach = np.sum(relative * normal, axis=-1)
        ball_share = ph.ball_inverse_mass / (ph.ball_inverse_mass + ph.player_inverse_mass)
        change = -np.minimum(approach, 0) * (1 + ph.player_bounce) * ball_share
        return change[..., None] * normal, distance - ph.ball_radius - ph.player_radius, normal, transverse

    def predict(self, phases, origins=None, velocities=None, player_offset=0, player_velocity_offset=0):
        phases = np.asarray(phases)
        origins = self.state.position if origins is None else origins
        velocities = self.state.velocity if velocities is None else velocities
        time, damping = self.event.post.time, self.physics.damping
        impulse, *_ = self.impact(phases, origins, velocities, player_offset, player_velocity_offset)
        free = np.asarray(origins)[..., None, :] + np.asarray(velocities)[..., None, :] * flight_time(time, damping)[:, None]
        after = flight_time(np.maximum(time - phases[..., None], 0), damping)
        return free + impulse[..., None, :] * after[..., None]

    def fit_phase(self):
        def loss(phase):
            delta = self.predict(phase)[self.event.early] - self.event.post.ball[self.event.early]
            return np.mean(np.sum(delta**2, axis=1))

        phases = np.linspace(self.event.low, self.event.high, 41)
        errors = self.predict(phases)[:, self.event.early] - self.event.post.ball[self.event.early]
        top = int(np.argmin(np.mean(np.sum(errors**2, axis=2), axis=1)))
        interval = phases[max(0, top-1)], phases[min(len(phases)-1, top+1)]
        fit = minimize_scalar(loss, method="bounded", bounds=interval)
        return min((fit.fun, fit.x), (loss(interval[0]), interval[0]), (loss(interval[1]), interval[1]))[1]

    def ensemble(self, count, rng):
        damping = self.physics.damping
        travel_time = flight_time(self.event.pre.time, damping)
        design = np.column_stack((np.ones(len(travel_time)), travel_time))
        deviations = self.event.pre.ball - design @ np.stack((self.state.position, self.state.velocity))
        sigma = np.maximum(0.35, np.sqrt(np.sum(deviations**2, axis=0) / (len(design) - 2)))
        covariance = np.linalg.inv(design.T @ design)
        perturbations = np.stack([rng.multivariate_normal([0, 0], covariance * s**2, count) for s in sigma], axis=-1)
        phases = rng.uniform(self.event.low, self.event.high, count)
        player_offset = 0
        player_velocity_offset = 0
        if self.event.pre.player is not None:
            player_offset = rng.normal(0, 0.5, (count, 2))
            player_velocity_offset = rng.normal(0, self.player_velocity_sigma, (count, 2))
        points = self.predict(phases, self.state.position + perturbations[:, 0], self.state.velocity + perturbations[:, 1],
                              player_offset, player_velocity_offset)
        points += rng.normal(0, 0.35, points.shape)
        return points


def coverage(points, observed):
    inside = []
    for repeated, measured in zip(points.transpose(1, 0, 2), observed):
        center = repeated.mean(axis=0)
        inverse = np.linalg.inv(np.cov(repeated.T))
        distances = np.einsum("ni,ij,nj->n", repeated-center, inverse, repeated-center)
        residual = measured-center
        inside.append(residual @ inverse @ residual <= np.quantile(distances, 0.95))
    return np.array(inside)


def assess(frame, event, physics, count):
    fit = EventFit(event, physics)
    phase = fit.fit_phase()
    midpoint = event.high / 2
    observed = event.post.ball
    held = ~event.early
    optimized = fit.predict(phase)
    baseline = fit.predict(midpoint)
    ensemble = fit.ensemble(count, np.random.default_rng(frame))
    in_cloud = coverage(ensemble, observed)
    impulse, geometry, normal, transverse = fit.impact(phase, fit.state.position, fit.state.velocity)
    post, post_error = fit_flight(event.post.time, observed, physics.damping, phase)
    measured_impulse = post.velocity - fit.state.velocity * np.exp(-physics.damping * phase)
    row = {
        "frame": frame, "kind": event.kind, "actor": event.actor, "pre_frames": len(event.pre.time),
        "fit_frames": int(event.early.sum()), "test_frames": int(held.sum()),
        "test_end_ms": round((event.post.time[-1] - phase) * 1000, 1),
        "phase_ms": round(phase * 1000, 2), "bracket_ms": round(event.high * 1000, 2),
        "pre_rmse_px": round(fit.pre_rmse, 3),
        "post_free_rmse_px": round(post_error, 3),
        "midpoint_rmse_px": round(np.sqrt(np.mean(np.sum((baseline[held] - observed[held])**2, axis=1))), 3),
        "rmse_px": round(np.sqrt(np.mean(np.sum((optimized[held] - observed[held])**2, axis=1))), 3),
        "coverage": round(in_cloud[held].mean(), 3), "distance_or_gap_px": round(float(geometry), 2),
        "angle_deg": None, "relative_tangent_px_s": None, "bearing_rate_rad_s": None,
        "measured_impulse_px_s": round(np.linalg.norm(measured_impulse), 2),
        "predicted_impulse_px_s": round(np.linalg.norm(impulse), 2),
    }
    if normal is not None:
        row["angle_deg"] = round(np.degrees(np.arctan2(np.linalg.det(np.stack([normal, measured_impulse])),
                                                      normal @ measured_impulse)), 3)
    if event.kind == "kick":
        row["relative_tangent_px_s"] = round(float(transverse), 2)
        row["bearing_rate_rad_s"] = round(float(transverse / geometry), 4)
    return row, event.post.time, observed, optimized, ensemble, in_cloud


def clean_kick(row):
    return row["kind"] == "kick" and max(row["pre_rmse_px"], row["post_free_rmse_px"]) <= 2.5


def bearing_delay(metrics, matched_frames=None):
    kicks = [row for row in metrics if clean_kick(row)] if matched_frames is None else [
        row for row in metrics if row["frame"] in matched_frames
    ]
    if len(kicks) < 3:
        return {"kicks": len(kicks), "status": "insufficient clean flight fits"}
    rate = np.array([r["bearing_rate_rad_s"] for r in kicks])
    angle = np.radians([r["angle_deg"] for r in kicks])
    product = rate * angle
    squared_rate = rate**2
    delay = product.sum() / squared_rate.sum()
    held_out = (product.sum() - product) / (squared_rate.sum() - squared_rate)
    errors = np.degrees(angle - held_out * rate)
    return {
        "kicks": len(kicks), "delay_ms": round(delay * 1000, 2),
        "correlation": round(float(np.corrcoef(rate, angle)[0, 1]), 3),
        "unshifted_angle_rmse_deg": round(np.sqrt(np.mean(np.degrees(angle)**2)), 3),
        "held_out_angle_rmse_deg": round(np.sqrt(np.mean(errors**2)), 3),
    }


def test_posts(adjusted, physics):
    rows = load_tracks()["318"]
    track = make_track(rows, "frame", "tick" if adjusted else None, lambda row: xy(row, "ball_"))
    distinct = np.r_[True, np.diff(track.time) > 1e-6]
    annotations = json.loads(ANNOTATIONS.read_text(encoding="utf-8"))["318"]["events"]
    for event in annotations:
        if event["kind"] != "wall" or event["actor"] != "right":
            continue
        anchor = event["frame_after"]
        time = track.time[track.frames == anchor][0]
        fits = []
        for key in ("before_fit", "after_fit"):
            low, high = event[key]
            mask = distinct & (track.frames >= low) & (track.frames <= high)
            fits.append(fit_flight(track.time[mask], track.ball[mask], physics.damping, time)[0])
        before, after = fits
        impulse = after.velocity - before.velocity
        crossing = (before.position[0] - after.position[0]) / impulse[0]
        position = before.position + before.velocity * crossing
        post = np.array([physics.width / 2, np.sign(position[1]) * physics.goal_height / 2])
        radial = position - post
        angle = np.degrees(np.arctan2(np.linalg.det(np.stack((radial, impulse))), radial @ impulse))
        yield {
            "frame": anchor, "hit_x_px": round(position[0], 2), "hit_y_px": round(position[1], 2),
            "impulse_x_px_s": round(impulse[0], 2), "impulse_y_px_s": round(impulse[1], 2),
            "distance_to_post_px": round(np.linalg.norm(radial), 2), "angle_from_post_normal_deg": round(abs(angle), 2),
        }


def main():
    parser = argparse.ArgumentParser(description="Condition one-event replays on the recorded event intervals.")
    parser.add_argument("--video-clock", action="store_true")
    parser.add_argument("--samples", type=int, default=256)
    parser.add_argument("--end-wall-bounce", type=float, default=0.77)
    parser.add_argument("--metrics", type=Path)
    parser.add_argument("--clouds", type=Path)
    args = parser.parse_args()
    if args.samples < 32 or not 0 <= args.end_wall_bounce <= 1:
        parser.error("Use at least 32 samples and an end wall coefficient in [0, 1].")
    physics = Physics(end_wall_bounce=args.end_wall_bounce)
    metrics, clouds = [], {}
    for frame, event in collect_events(not args.video_clock):
        if event is None:
            print(f"{frame} skipped: insufficient independent frames before or after")
            continue
        result, *detail = assess(frame, event, physics, args.samples)
        metrics.append(result)
        for label, values in zip(("time", "observed", "predicted", "ensemble", "coverage"), detail):
            clouds[f"{frame}_{label}"] = values
        print(json.dumps(result))
    print("Bearing delay:", json.dumps(bearing_delay(metrics)))
    if args.video_clock:
        matched_frames = set()
        for frame, event in collect_events(True, quiet=True):
            if event is not None and event.kind == "kick" and clean_kick(assess(frame, event, physics, 32)[0]):
                matched_frames.add(frame)
        print("Bearing delay, matched adjusted-clock events:", json.dumps(bearing_delay(metrics, matched_frames)))
    for test in test_posts(not args.video_clock, physics):
        print("Post:", json.dumps(test))
    if args.metrics:
        with args.metrics.open("w", encoding="utf-8", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=list(metrics[0]), lineterminator="\n")
            writer.writeheader()
            writer.writerows(metrics)
    if args.clouds:
        np.savez_compressed(args.clouds, **clouds)


if __name__ == "__main__":
    main()
