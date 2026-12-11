"""Fit a differential player-to-ball time offset in annotated video windows."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np

from calibrate_ball_events import angle_degrees, bearing, regress, repeat_contacts
from check_ball_events import EventFit, collect_events, make_track, read_groups, xy
from replay_ball_physics import FPS, ROOT, Physics, load_tracks


def full_track(frame, event, clips, motion, passive, adjusted, physics):
    for clip, rows in clips.items():
        if int(rows[0]["frame"]) <= frame <= int(rows[-1]["frame"]):
            samples = [row for row in rows if abs(int(row["frame"]) - frame) <= 38]
            track = make_track(samples, "frame", "tick" if adjusted else None, lambda row: xy(row, "ball_"),
                               lambda row: xy(row, event.actor + "_"))
            break
    else:
        clip = str(frame)
        elapsed, samples = (
            ("estimated_time_s", motion[frame]) if event.kind == "kick"
            else ("elapsed_adjusted_from_anchor_s", passive[frame])
        )
        track = make_track(samples, "frame_0_based", elapsed if adjusted else None,
                           lambda row: xy(row, "ball_", physics.width, "_field"),
                           lambda row: xy(row, "player_", physics.width, "_field"))
    if not np.any(track.frames == event.pre.frames[-1]):
        raise ValueError(f"Missing inbound anchor for frame {frame}")
    anchor = track.time[track.frames == event.pre.frames[-1]][0]
    distinct = np.r_[True, np.diff(track.time) > 1e-6]
    return clip, track.time[distinct] - anchor, track.player[distinct]


def interpolate_players(times, clock, positions):
    return np.stack([np.interp(times, clock, axis) for axis in positions.T], axis=-1)


def score_kick(fit, lag, clock, player, independent_phase=False):
    event, damping = fit.event, fit.physics.damping
    phase = fit.fit_phase()
    if independent_phase:
        p0, v0, *_ = regress(event.pre.time, event.pre.ball, 0, damping)
        p1, v1, *_ = regress(event.post.time, event.post.ball, 0, damping)
        v = v1 - v0
        travel = np.clip(-((p1 - p0) @ v) / max(v @ v, 1e-8), 0, -np.expm1(-damping * event.high) / damping)
        phase = -np.log1p(-damping * travel) / damping
    position, incoming, pre_error, _ = regress(event.pre.time, event.pre.ball, phase, damping)
    _, outgoing, post_error, _ = regress(event.post.time, event.post.ball, phase, damping)
    centers = interpolate_players(phase + lag, clock, player)
    angles = angle_degrees(bearing(outgoing - incoming) - bearing(position - centers))
    clean = max(np.sqrt(np.mean(np.sum(r**2, axis=1))) for r in (pre_error, post_error)) <= 2.5
    return angles**2, angles, clean


def score_contact(fit, lag, clock, player, hz):
    event = fit.event
    count = len(lag)
    positions, _, _ = repeat_contacts(
        np.tile(fit.state.position, (count, 1)), np.tile(fit.state.velocity, (count, 1)),
        clock[None, :] - lag[:, None], np.broadcast_to(player, (count, *player.shape)),
        np.tile(event.post.time, (count, 1)), fit.physics, hz, np.full(count, 1 / hz),
    )
    held = ~event.early
    trajectory_loss = np.mean(np.sum((positions[:, held] - event.post.ball[held])**2, axis=-1), axis=-1)
    observed_distance = np.linalg.norm(event.post.ball - event.post.player, axis=1)
    close = np.flatnonzero(observed_distance <= 50)
    runs = np.split(close, np.flatnonzero(np.diff(close) != 1) + 1)
    sustained = max(runs, key=len)
    if len(sustained) < 6:
        return trajectory_loss, None, None
    shifted = interpolate_players(event.post.time[sustained][None, :] + lag[:, None], clock, player)
    radial = np.linalg.norm(event.post.ball[None, sustained] - shifted, axis=2)
    gap = radial - (fit.physics.ball_radius + fit.physics.player_radius)
    return trajectory_loss, np.mean(gap**2, axis=1), np.median(radial, axis=1)


def optima(kicks, contacts, zero):
    direction = np.mean([row["loss"] for row in kicks], axis=0)
    trajectory = np.mean([row["loss"] for row in contacts], axis=0)
    # Give the two outcomes equal weight at zero offset, within each training fold.
    combined = direction / direction[zero] + trajectory / trajectory[zero]
    return tuple(int(np.argmin(loss)) for loss in (direction, trajectory, combined))


def validate(lag_ms, kicks, contacts, zero, mode):
    groups = sorted({row["clip"] if mode == "clip" else row["frame"] for row in kicks + contacts})
    held = []
    for group in groups:
        key = "clip" if mode == "clip" else "frame"
        training_kicks = [row for row in kicks if row[key] != group]
        training_contacts = [row for row in contacts if row[key] != group]
        own = [row for row in kicks + contacts if row[key] == group]
        direction, contact, joint = optima(training_kicks, training_contacts, zero)
        for row in own:
            family = direction if row["kind"] == "kick" else contact
            other = contact if row["kind"] == "kick" else direction
            held.append({
                "frame": row["frame"], "kind": row["kind"], "group": group,
                "zero_error": float(np.sqrt(row["loss"][zero])),
                "same_family_error": float(np.sqrt(row["loss"][family])),
                "other_family_error": float(np.sqrt(row["loss"][other])),
                "joint_error": float(np.sqrt(row["loss"][joint])),
                "same_family_ms": float(lag_ms[family]), "other_family_ms": float(lag_ms[other]),
                "joint_ms": float(lag_ms[joint]),
            })
    return held


def aggregate(rows):
    return {kind: {field: float(np.sqrt(np.mean([row[field]**2 for row in rows if row["kind"] == kind])))
                   for field in ("zero_error", "joint_error", "same_family_error", "other_family_error")}
            for kind in ("kick", "contact")}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--video-clock", action="store_true")
    parser.add_argument("--flight-join-phase", action="store_true")
    parser.add_argument("--hz", default=120, type=int)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.hz <= 0:
        parser.error("--hz must be positive")
    adjusted = not args.video_clock
    lag_ms = np.arange(-90, 91, dtype=float)
    lag = lag_ms / 1000
    zero = int(np.flatnonzero(lag == 0)[0])
    physics = Physics()
    clips = load_tracks()
    motion = read_groups("megaball_kick_motion_samples.csv", "kick_frame_0_based")
    passive = read_groups("megaball_passive_contact_samples.csv", "contact_anchor_frame_0_based")
    kicks, contacts = [], []
    clean_adjusted = set()
    if not adjusted:
        for frame, event in collect_events(True, quiet=True):
            if event is not None and event.kind == "kick":
                fit = EventFit(event, physics)
                if score_kick(fit, np.array([0]), np.r_[event.pre.time, event.post.time], fit.player)[2]:
                    clean_adjusted.add(frame)
    for frame, event in collect_events(adjusted, quiet=True):
        if event is None or event.kind not in ("kick", "contact"):
            continue
        clip, clock, player = full_track(frame, event, clips, motion, passive, adjusted, physics)
        fit = EventFit(event, physics)
        row = {"frame": frame, "kind": event.kind, "actor": event.actor, "clip": clip}
        if event.kind == "kick":
            loss, angle, clean = score_kick(fit, lag, clock, player, independent_phase=args.flight_join_phase)
            kicks.append(dict(row, loss=loss, angle=angle, clean=clean if adjusted else frame in clean_adjusted))
        else:
            loss, gap, radial = score_contact(fit, lag, clock, player, args.hz)
            contacts.append(dict(row, loss=loss, gap=gap, radial=radial))
    clean = [row for row in kicks if row["clean"]]
    k, c, j = optima(clean, contacts, zero)
    all_k, _, all_j = optima(kicks, contacts, zero)
    withheld = validate(lag_ms, clean, contacts, zero, "clip")
    separate = validate(lag_ms, clean, contacts, zero, "frame")
    driving = [row for row in contacts if row["gap"] is not None]
    gap_fit = int(np.argmin(np.mean([row["gap"] for row in driving], axis=0)))
    # A very short shift can look alike at adjacent grid points; retain the entire sweep.
    if args.output:
        with args.output.open("w", newline="", encoding="utf-8") as stream:
            writer = csv.writer(stream)
            writer.writerow(("frame", "kind", "actor", "clip", "quality", "lag_ms", "rmse",
                             "signed_angle_deg", "radial_rmse_px", "median_separation_px"))
            for row in kicks + contacts:
                for i, ms in enumerate(lag_ms):
                    writer.writerow((row["frame"], row["kind"], row["actor"], row["clip"],
                                     row.get("clean"), ms, np.sqrt(row["loss"][i]),
                                     row["angle"][i] if "angle" in row else None,
                                     np.sqrt(row["gap"][i]) if row.get("gap") is not None else None,
                                     row["radial"][i] if row.get("radial") is not None else None))
    print(json.dumps({
        "kicks": len(clean), "contacts": len(contacts), "direction_ms": lag_ms[k],
        "contact_ms": lag_ms[c], "joint_ms": lag_ms[j], "all_kicks_direction_ms": lag_ms[all_k],
        "all_kicks_joint_ms": lag_ms[all_j],
        "leave_clip_out": aggregate(withheld), "leave_event_out": aggregate(separate), "folds": withheld,
        "sustained_ms": lag_ms[gap_fit], "sustained": [
            {"frame": row["frame"], "own_ms": lag_ms[np.argmin(row["gap"])],
             "separation_zero_px": row["radial"][zero], "separation_joint_px": row["radial"][j],
             "separation_at_direction_fit_px": row["radial"][k],
             "separation_at_contact_fit_px": row["radial"][c]} for row in driving
        ],
        "kick_angles": [{"frame": row["frame"], "zero_deg": row["angle"][zero],
                         "direction_deg": row["angle"][k], "joint_deg": row["angle"][j],
                         "own_ms": lag_ms[np.argmin(row["loss"])]} for row in clean],
    }, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
