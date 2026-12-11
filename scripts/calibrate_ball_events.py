"""Re-estimate uncertainty and player contact dynamics in annotated video windows."""

import argparse
import csv
import json
from dataclasses import replace
from pathlib import Path

import numpy as np

from check_ball_events import EventFit, clean_kick, collect_events, coverage, flight_time
from replay_ball_physics import FPS, ROOT, Physics


PIXEL_GRID = (0.35, 0.75, 1.25, 2, 3, 4, 5, 6, 8)
CLOCK_GRID = (0, 0.06, 0.12, 0.20, 0.30, 0.45, 0.60)


def regress(time, position, anchor, damping):
    elapsed = flight_time(time - anchor, damping)
    centered = elapsed - elapsed.mean(axis=-1, keepdims=True)
    energy = np.sum(centered**2, axis=-1)
    velocity = np.sum(centered[..., None] * position, axis=-2) / energy[..., None]
    origin = position.mean(axis=-2) - elapsed.mean(axis=-1)[..., None] * velocity
    residual = position - origin[..., None, :] - elapsed[..., None] * velocity[..., None, :]
    return origin, velocity, residual, energy


def residual_covariance(residual, minimum=0):
    cov = residual.T @ residual / (len(residual) - 2)
    values, vectors = np.linalg.eigh(cov)
    return (vectors * np.maximum(values, minimum**2)) @ vectors.T


class EventDraws:
    def __init__(self, fit, count, frame):
        self.frame = frame
        self.fit = fit
        event = fit.event
        self.time = np.r_[event.pre.time, event.post.time]
        self.split = len(event.pre.time)
        rng = np.random.default_rng(frame)
        self.clock_z = rng.standard_normal((count, len(self.time) - 1))
        self.phase = rng.random(count)
        self.pre_z = rng.standard_normal((count, self.split, 2))
        self.post_z = rng.standard_normal((count, len(event.post.time), 2))
        self.observation_z = rng.standard_normal(self.post_z.shape)
        self.player_z = rng.standard_normal((count, 2))
        self.player_speed_z = rng.standard_normal((count, 2))
        self.step_phase = rng.random(count)
        self.pre_residual = regress(event.pre.time, event.pre.ball, 0, fit.physics.damping)[2]
        self.post_residual = regress(event.post.time, event.post.ball, 0, fit.physics.damping)[2]

    def clocks(self, clock_sigma):
        # A lognormal duration keeps the corrected clock monotone, including
        # intervals with missing video states. The last inbound frame is zero.
        stretch = np.exp(clock_sigma * self.clock_z - clock_sigma**2 / 2)
        clocks = np.column_stack((np.zeros(len(stretch)), np.cumsum(np.diff(self.time) * stretch, axis=1)))
        return clocks - clocks[:, self.split - 1, None]

    def ball_positions(self, sigma, post=False):
        residual, z, track = (
            (self.post_residual, self.post_z, self.fit.event.post) if post else
            (self.pre_residual, self.pre_z, self.fit.event.pre)
        )
        return track.ball + z @ np.linalg.cholesky(residual_covariance(residual, sigma)).T

    def sample(self, pixel_sigma, clock_sigma, repeat=False, hz=120):
        fit = self.fit
        event, physics = fit.event, fit.physics
        clocks = self.clocks(clock_sigma)
        before, after = clocks[:, :self.split], clocks[:, self.split:]
        origin, velocity, *_ = regress(before, self.ball_positions(pixel_sigma), 0, physics.damping)
        player_offset = 0.5 * self.player_z if event.pre.player is not None else 0
        speed_offset = self.player_speed_z * fit.player_velocity_sigma if event.pre.player is not None else 0
        if repeat:
            player = fit.player + player_offset[:, None, :]
            points, _, _ = repeat_contacts(origin, velocity, clocks, player, after, physics, hz,
                                           self.step_phase / hz, speed_offset)
        else:
            phase = self.phase * after[:, 0]
            travel = flight_time(phase, physics.damping)[:, None]
            if event.pre.player is not None:
                # The event window is bracketed by the last inbound and first outbound state.
                actor = fit.player[self.split - 1] + self.phase[:, None] * (
                    fit.player[self.split] - fit.player[self.split - 1]) + player_offset
                offset = origin + velocity * travel - actor
                normal = offset / np.linalg.norm(offset, axis=1, keepdims=True)
            incoming = velocity * np.exp(-physics.damping * phase[:, None])
            if event.kind == "wall":
                end = event.actor in ("left", "right")
                axis = 0 if end else 1
                bounce = physics.end_wall_bounce if end else physics.wall_bounce
                impulse = incoming * (physics.wall_tangent - 1)
                impulse[:, axis] = -(1 + bounce) * incoming[:, axis]
            elif event.kind == "kick":
                impulse = physics.kick_delta * physics.width * normal
            else:
                closing = np.sum((incoming - fit.player_velocity - speed_offset) * normal, axis=1)
                impulse = contact_change(closing, physics)[:, None] * normal
            points = (origin[:, None, :] + velocity[:, None, :] * flight_time(after, physics.damping)[..., None]
                      + impulse[:, None, :] * flight_time(after - phase[:, None], physics.damping)[..., None])
        return points + pixel_sigma * self.observation_z


def contact_change(closing_speed, physics):
    share = physics.ball_inverse_mass / (physics.ball_inverse_mass + physics.player_inverse_mass)
    return -(1 + physics.player_bounce) * share * np.minimum(closing_speed, 0)


def player_at(time, clocks, positions):
    index = np.clip(np.sum(clocks <= time[:, None], axis=1) - 1, 0, clocks.shape[1] - 2)
    rows = np.arange(len(time))
    fraction = np.clip((time - clocks[rows, index]) / (clocks[rows, index+1] - clocks[rows, index]), 0, 1)
    return positions[rows, index] + fraction[:, None] * (positions[rows, index+1] - positions[rows, index])


def repeat_contacts(origin, velocity, clocks, players, observations, physics, hz, first_step, speed_offset=0):
    # Physics steps use their own clock. Observation times never insert steps.
    position, velocity = origin.copy(), velocity.copy()
    now = np.zeros(len(origin))
    next_step = first_step.copy()
    radius = physics.ball_radius + physics.player_radius
    positions = []
    counts = np.zeros(len(origin), dtype=int)
    last_distance = []
    for sample in observations.T:
        while np.any(next_step <= sample + 1e-10):
            step = next_step <= sample + 1e-10
            when = np.where(step, next_step, now)
            elapsed = (when - now)[:, None]
            position += velocity * flight_time(elapsed, physics.damping)
            velocity *= np.exp(-physics.damping * elapsed)
            centers = player_at(when, clocks, players)
            past_centers = player_at(when - 2 / FPS, clocks, players)
            speeds = (centers - past_centers) * (FPS / 2) + speed_offset
            offset = position - centers
            distance = np.linalg.norm(offset, axis=1)
            normal = offset / np.maximum(distance[:, None], 1e-8)
            overlap = step & (distance < radius) & (distance > 1e-8)
            closing = np.sum((velocity - speeds) * normal, axis=1)
            change = contact_change(closing, physics)
            position[overlap] = centers[overlap] + radius * normal[overlap]
            velocity[overlap] += change[overlap, None] * normal[overlap]
            counts += overlap & (change > 1e-8)
            now = when
            next_step += step / hz
        predicted = position + velocity * flight_time((sample - now)[:, None], physics.damping)
        positions.append(predicted)
        last_distance.append(np.linalg.norm(predicted - player_at(sample, clocks, players), axis=1))
    return np.stack(positions, axis=1), counts, np.stack(last_distance, axis=1)


def distribution_score(points, observed):
    center = points.mean(axis=0)
    deviations = points - center
    cov = np.einsum("sni,snj->nij", deviations, deviations) / (len(points) - 1)
    inverse = np.linalg.inv(cov)
    residual = observed - center
    distance = np.einsum("ni,nij,nj->n", residual, inverse, residual)
    return 0.5 * np.sum(distance + np.linalg.slogdet(cov)[1])


def calibrate(walls):
    grid = [(px, clock) for px in PIXEL_GRID for clock in CLOCK_GRID]
    hits = np.zeros((len(grid), len(walls)), dtype=int)
    losses = np.zeros_like(hits, dtype=float)
    frames = np.array([(~draw.fit.event.early).sum() for draw in walls])
    for i, (px, clock) in enumerate(grid):
        for j, draw in enumerate(walls):
            event = draw.fit.event
            held = ~event.early
            points = draw.sample(px, clock)[:, held]
            hits[i, j] = coverage(points, event.post.ball[held]).sum()
            losses[i, j] = distribution_score(points, event.post.ball[held])

    def select(mask):
        total = frames[mask].sum()
        covered = hits[:, mask].sum(axis=1) / total
        # Adjacent video states share errors. Use the wall episode as the unit
        # for the standard error instead of treating its frames as independent.
        n = mask.sum()
        deviations = hits[:, mask] - covered[:, None] * frames[mask]
        standard_error = np.sqrt(n / (n - 1) * np.sum(deviations**2, axis=1)) / total
        lower = covered - standard_error
        return min(range(len(grid)), key=lambda i: (max(0, 0.95 - lower[i]), losses[i, mask].sum()))

    all_walls = np.ones(len(walls), dtype=bool)
    index = select(all_walls)
    nominal_hits = hits.sum(axis=1)
    nominal = min(range(len(grid)), key=lambda i: (max(0, 0.95 - nominal_hits[i] / frames.sum()), losses[i].sum()))
    folds = [select(np.arange(len(walls)) != j) for j in range(len(walls))]
    baseline = sum(coverage(draw.fit.ensemble(256, np.random.default_rng(draw.frame)),
                            draw.fit.event.post.ball)[~draw.fit.event.early].sum() for draw in walls)
    return grid[index], {
        "wall_events": len(walls), "wall_frames": int(frames.sum()),
        "old_hits": int(baseline), "new_hits": int(hits[index].sum()),
        "nominal_95pct_setting": {"pixel_sigma": grid[nominal][0], "clock_sigma": grid[nominal][1],
                                  "hits": int(nominal_hits[nominal])},
        "leave_wall_out_hits": int(hits[folds, np.arange(len(walls))].sum()),
        "folds": [{"frame": draw.frame, "pixel_sigma": grid[fold][0], "clock_sigma": grid[fold][1],
                   "covered": int(hits[fold, j]), "frames": int(frames[j])}
                  for j, (draw, fold) in enumerate(zip(walls, folds))],
    }


def rmse(points, observed):
    return float(np.sqrt(np.mean(np.sum((points - observed)**2, axis=-1))))


def bearing(vector):
    return np.arctan2(vector[..., 1], vector[..., 0])


def angle_degrees(radians):
    return np.degrees(np.arctan2(np.sin(radians), np.cos(radians)))


def kick_diagnostics(draw, phase, sigma, clock_sigma):
    fit = draw.fit
    event, damping = fit.event, fit.physics.damping
    position, pre, pre_residual, pre_energy = regress(event.pre.time, event.pre.ball, phase, damping)
    _, post, post_residual, post_energy = regress(event.post.time, event.post.ball, phase, damping)
    delta = post - pre
    actor = player_at(np.array([phase]), draw.time[None, :], fit.player[None, ...])[0]
    normal = position - actor
    normal /= np.linalg.norm(normal)
    tangent = np.array([-normal[1], normal[0]])
    gradient = np.array([-delta[1], delta[0]]) / (delta @ delta)
    cov = residual_covariance(pre_residual) / pre_energy + residual_covariance(post_residual) / post_energy
    conditional_sigma = np.degrees(np.sqrt(gradient @ cov @ gradient))
    predictive_cov = residual_covariance(pre_residual, sigma) / pre_energy + residual_covariance(
        post_residual, sigma) / post_energy
    predictive_sigma = np.degrees(np.sqrt(gradient @ predictive_cov @ gradient))
    clocks = draw.clocks(clock_sigma)
    phases = draw.phase * clocks[:, draw.split]
    positions, inbound, *_ = regress(clocks[:, :draw.split], draw.ball_positions(sigma), phases[:, None], damping)
    _, outbound, *_ = regress(clocks[:, draw.split:], draw.ball_positions(sigma, post=True), phases[:, None], damping)
    centers = player_at(phases, clocks, fit.player[None, ...] + 0.5 * draw.player_z[:, None, :])
    deviations = angle_degrees(bearing(outbound - inbound) - bearing(positions - centers))
    angle = float(angle_degrees(bearing(delta) - bearing(normal)))
    low, high = np.quantile(angle + angle_degrees(np.radians(deviations - angle)), (0.025, 0.975))
    origin_pre, velocity_pre, *_ = regress(event.pre.time, event.pre.ball, 0, damping)
    origin_post, velocity_post, *_ = regress(event.post.time, event.post.ball, 0, damping)
    origin_gap = origin_post - origin_pre
    velocity_gap = velocity_post - velocity_pre
    max_travel = flight_time(event.high, damping)
    join_travel = np.clip(-(origin_gap @ velocity_gap) / max(velocity_gap @ velocity_gap, 1e-8), 0, max_travel)
    join_phase = -np.log1p(-damping * join_travel) / damping
    phase_grid = np.linspace(0, event.high, 41)
    phase_actor = player_at(phase_grid, np.broadcast_to(draw.time, (len(phase_grid), len(draw.time))),
                            np.broadcast_to(fit.player, (len(phase_grid), *fit.player.shape)))
    center_directions = origin_pre + flight_time(phase_grid, damping)[:, None] * velocity_pre - phase_actor
    phase_range = angle_degrees(bearing(velocity_gap) - bearing(center_directions))
    join_actor = player_at(np.array([join_phase]), draw.time[None, :], fit.player[None, ...])[0]
    join_angle = angle_degrees(bearing(velocity_gap) - bearing(origin_pre + join_travel * velocity_pre - join_actor))
    return {
        "angle_deg": angle, "phase_ms": phase * 1000, "phase_min_angle_deg": float(phase_range.min()),
        "phase_max_angle_deg": float(phase_range.max()), "free_join_ms": float(join_phase * 1000),
        "free_join_angle_deg": float(join_angle), "velocity_angle_sigma_deg": float(conditional_sigma),
        "calibrated_velocity_angle_sigma_deg": float(predictive_sigma),
        "calibrated_angle_low_deg": float(low), "calibrated_angle_high_deg": float(high),
        "calibrated_angle_sigma_deg": float(np.std(angle_degrees(np.radians(deviations - angle)), ddof=1)),
        "tangent_impulse_px_s": float(delta @ tangent),
        "player_tangent_px_s": float(fit.player_velocity @ tangent),
        "relative_tangent_px_s": float((pre - fit.player_velocity) @ tangent),
        "impulse_field_s": float(np.linalg.norm(delta) / fit.physics.width),
        "impulse_sigma_field_s": float(np.std(np.linalg.norm(outbound - inbound, axis=1), ddof=1) / fit.physics.width),
        "distance_px": float(np.linalg.norm(position - actor)),
        "pre_rmse_px": rmse(pre_residual, 0), "post_free_rmse_px": rmse(post_residual, 0),
    }


def tangent_test(kicks):
    if len(kicks) < 3:
        return {"count": len(kicks), "status": "insufficient clean flight fits"}
    target = np.array([row["tangent_impulse_px_s"] for row in kicks])
    results = {}
    for label in ("player_tangent_px_s", "relative_tangent_px_s"):
        speed = np.array([row[label] for row in kicks])
        products, squares = speed * target, speed**2
        leave_out = (products.sum() - products) / (squares.sum() - squares)
        results[label] = {"coefficient": float(products.sum() / squares.sum()),
                          "correlation": float(np.corrcoef(speed, target)[0, 1]),
                          "leave_one_out_rmse_px_s": rmse(target[:, None], (leave_out * speed)[:, None])}
    return {"count": len(kicks), "zero_rmse_px_s": rmse(target[:, None], 0), **results}


def audit(draw, sigma, clock_sigma):
    fit = draw.fit
    event, physics = fit.event, fit.physics
    phase = fit.fit_phase()
    held = ~event.early
    observed = event.post.ball
    initial = fit.predict(phase)
    cloud = draw.sample(sigma, clock_sigma)
    row = {
        "frame": draw.frame, "kind": event.kind, "actor": event.actor, "test_frames": int(held.sum()),
        "single_rmse_px": rmse(initial[held], observed[held]),
        "single_covered": int(coverage(cloud, observed)[held].sum()),
    }
    if event.kind == "kick":
        row.update(kick_diagnostics(draw, phase, sigma, clock_sigma))
    if event.kind == "contact":
        actual = np.linalg.norm(observed - event.post.player, axis=1)
        for hz in (60, 120, 240):
            prediction, count, distance = repeat_contacts(
                fit.state.position[None, :], fit.state.velocity[None, :], draw.time[None, :],
                fit.player[None, ...], event.post.time[None, :], physics, hz, np.array([1 / hz]),
            )
            cloud = draw.sample(sigma, clock_sigma, repeat=True, hz=hz)
            row.update({
                f"contacts_{hz}hz": int(count[0]),
                f"repeat_rmse_{hz}hz_px": rmse(prediction[0, held], observed[held]),
                f"repeat_covered_{hz}hz": int(coverage(cloud, observed)[held].sum()),
                f"distance_min_{hz}hz_px": float(distance.min()),
                f"distance_max_{hz}hz_px": float(distance.max()),
            })
        row.update(observed_distance_min_px=float(actual.min()), observed_distance_max_px=float(actual.max()),
                   observed_distance_frames=len(actual))
        if draw.frame == 3378:
            for radius in (44.8, 45.8, 47.5):
                variant = replace(physics, ball_radius=radius - physics.player_radius)
                prediction, count, distance = repeat_contacts(
                    fit.state.position[None, :], fit.state.velocity[None, :], draw.time[None, :],
                    fit.player[None, ...], event.post.time[None, :], variant, 120, np.array([1 / 120]),
                )
                row.update({f"radius_{radius}_rmse_px": rmse(prediction[0, held], observed[held]),
                            f"radius_{radius}_distance_min_px": float(distance.min()),
                            f"radius_{radius}_distance_max_px": float(distance.max()),
                            f"radius_{radius}_contacts": int(count[0])})
    return row


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--video-clock", action="store_true")
    parser.add_argument("--samples", type=int, default=1024)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.samples < 256:
        parser.error("Use at least 256 ensemble draws")
    physics = Physics()
    draws = []
    for frame, event in collect_events(not args.video_clock, quiet=True):
        if event is not None:
            draws.append(EventDraws(EventFit(event, physics), args.samples, frame))
    walls = [draw for draw in draws if draw.fit.event.actor in ("top", "bottom")]
    (sigma, clock_sigma), calibration = calibrate(walls)
    rows = [audit(draw, sigma, clock_sigma) for draw in draws if draw.fit.event.actor not in ("left", "right")]
    selected = [row for row in rows if clean_kick(row)]
    tangent = {"tangent_test": tangent_test(selected)}
    if args.video_clock:
        matched_frames = set()
        for frame, event in collect_events(True, quiet=True):
            if event is None or event.kind != "kick":
                continue
            pre = regress(event.pre.time, event.pre.ball, 0, physics.damping)[2]
            post = regress(event.post.time, event.post.ball, 0, physics.damping)[2]
            if max(rmse(pre, 0), rmse(post, 0)) <= 2.5:
                matched_frames.add(frame)
        tangent["matched_adjusted_events"] = tangent_test([row for row in rows if row["frame"] in matched_frames])
    columns = dict.fromkeys(key for row in rows for key in row)
    output = args.output or ROOT / "data" / (
        "megaball_calibrated_event_scores_video_clock.csv" if args.video_clock else "megaball_calibrated_event_scores.csv"
    )
    with output.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)
    print(json.dumps({"pixel_sigma": sigma, "clock_sigma": clock_sigma, **calibration, **tangent}, indent=2,
                     allow_nan=False))


if __name__ == "__main__":
    main()
