"""Screen velocity jumps for ordinary kicks without reading the yellow outline."""

import argparse
import csv
import json
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np

from calibrate_ball_events import angle_degrees, bearing, flight_time, rmse
from inspect_pov_physics import BALL_KEYS, estimate_event, local_maximum, points
from replay_ball_physics import Physics, ROOT
from track_elmanzho_pov import FIELD_HEIGHT, FIELD_WIDTH, field_center
from track_referee_kick_scan import SOURCE, make_ball_matcher, referee_center


MODEL = Physics()
SETUP = {SOURCE: (60, MODEL.width, MODEL.height)}
POV = (25, FIELD_WIDTH, FIELD_HEIGHT)
THETA = np.linspace(0, 2 * np.pi, 96, endpoint=False)
UNIT = np.column_stack((np.cos(THETA), np.sin(THETA)))
PROBES = np.arange(32.0, 38.6, 1.1)[:, None, None] * UNIT[None]
Y, X = np.mgrid[-23:24, -23:24]
R = np.hypot(X, Y)
RING = ((R >= 16) & (R <= 18.8)).astype(np.float32)
RING /= RING.sum()
OUTSIDE = ((R >= 20) & (R <= 22)).astype(np.float32)
RING -= 0.45 * OUTSIDE / OUTSIDE.sum()


def collect_candidates(rows, source):
    fps, width, height = SETUP.get(source, POV)
    stride = 2 if source == SOURCE else 1
    frames = np.asarray([int(r["frame"]) for r in rows])
    ball = points(rows, BALL_KEYS)
    centers = points(rows, ("field_x", "field_y"))
    scores = np.asarray([float(r["ball_score"]) for r in rows])
    candidates = []
    for i in range(5, len(rows) - 4):
        indices = slice(i-5, i+5)
        if frames[i+4] - frames[i-5] != 9 * stride or scores[indices].min() < 0.80:
            continue
        if np.max(np.linalg.norm(np.diff(centers[indices], axis=0), axis=1)) > 32:
            continue
        time = (frames[indices] - frames[i]) / fps
        change, _, position, incoming, outgoing, gap, noise = estimate_event(ball[indices], time, 5)
        impulse = np.linalg.norm(change) / width
        if impulse < 0.18 or noise > 8.5 or gap > 27:
            continue
        near = np.abs(position) > np.array([width, height]) / 2 - 43
        if any(near[j] and incoming[j] * outgoing[j] < 0 and abs(change[j]) > 2 * abs(change[1-j])
               for j in (0, 1)):
            continue
        candidates.append({"frame": int(frames[i]), "rating": impulse / (1 + noise / 4 + gap / 15)})
    return local_maximum(candidates, "rating", round(fps * 0.20))


def vote_centers(frame, ball):
    height, width = frame.shape[:2]
    cx, cy = np.rint(ball).astype(int)
    left, top = max(0, cx-160), max(0, cy-160)
    crop = frame[top:min(height, cy+161), left:min(width, cx+161)]
    if crop.size == 0:
        return []
    hue, saturation, value = cv2.split(cv2.cvtColor(crop, cv2.COLOR_BGR2HSV))
    red = (((hue <= 12) | (hue >= 169)) & (saturation > 125) & (value > 115)).astype(np.uint8)
    blue = ((hue >= 89) & (hue <= 119) & (saturation > 105) & (value > 120)).astype(np.uint8)
    results = []
    for team, mask in enumerate((red, blue)):
        coarse = cv2.filter2D(mask[::2, ::2].astype(np.float32), -1, RING)
        for _ in range(4):
            _, vote, _, (x, y) = cv2.minMaxLoc(coarse)
            if vote < 0.12:
                break
            cv2.circle(coarse, (x, y), 24, -1.0, -1)
            grid = np.array([(2*x + dx, 2*y + dy) for dx in range(-4, 5) for dy in range(-4, 5)])
            valid = np.all((grid >= 40) & (grid < np.asarray(mask.shape[::-1]) - 40), axis=1)
            if not np.any(valid):
                continue
            grid = grid[valid]
            probes = np.rint(grid[:, None, None, :] + PROBES[None]).astype(int)
            hit = mask[probes[..., 1], probes[..., 0]]
            support = hit.any(axis=1).mean(axis=1)
            strength = hit.mean(axis=(1, 2))
            index = int(np.argmax(support + strength))
            if support[index] >= 0.46 and strength[index] >= 0.12:
                results.append((team, grid[index] + [left, top], float(support[index])))
    return results


def read_window(capture, source, coarse, frame, matcher):
    referee = source == SOURCE
    fps, _, _ = SETUP.get(source, POV)
    start, stop = frame - round(0.25 * fps), frame + round(0.25 * fps) + 1
    reference = np.array(sorted(coarse))
    reference_ball = points([coarse[k] for k in reference], BALL_KEYS)
    samples = []
    capture.set(cv2.CAP_PROP_POS_FRAMES, start)
    for number in range(start, stop):
        ok, image = capture.read()
        if not ok:
            break
        if referee:
            field = referee_center(image)
            if field is None:
                continue
            seed = [np.interp(number, reference, axis) for axis in reference_ball.T]
            x, y = np.rint(field + seed).astype(int)
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            score, screen, _ = matcher.search_area(gray, matcher.patches, matcher.mask, max(0, x-45),
                                                   max(0, y-45), x+46, y+46)
            if score < 0.81:
                continue
            ball = screen - field
        elif number in coarse:
            row = coarse[number]
            field = np.array([float(row["field_x"]), float(row["field_y"])])
            ball = np.array([float(row["ball_x"]), float(row["ball_y"])])
            screen = ball + field
        else:
            continue
        players = [(team, position - field, score) for team, position, score in vote_centers(image, screen)]
        samples.append((number, ball, players))
    return samples


def joined_fit(time, ball, split, phase):
    travel = flight_time(time - phase, MODEL.damping)
    design = np.column_stack((np.ones(len(time)), travel, travel * (np.arange(len(time)) >= split)))
    state = np.linalg.lstsq(design, ball, rcond=None)[0]
    return state, ball - design @ state, design


def impact_fit(samples, candidate, fps):
    frames = np.array([sample[0] for sample in samples])
    ball = np.stack([sample[1] for sample in samples])
    changed = (np.linalg.norm(np.diff(ball, axis=0), axis=1) > 0.18) | (np.diff(frames) > 1)
    groups = np.split(np.arange(len(samples)), 1 + np.flatnonzero(changed))
    clock = (np.array([frames[group].mean() for group in groups]) - candidate) / fps
    ball = np.stack([ball[group].mean(axis=0) for group in groups])
    fits = []
    for index in range(4, len(clock) - 3):
        if abs(clock[index]) > 0.085 or clock[index] - clock[index-1] > 0.09:
            continue
        keep = np.flatnonzero((clock >= clock[index] - 0.205) & (clock <= clock[index] + 0.185))
        split = int((keep < index).sum())
        if min(split, len(keep)-split) < 4:
            continue
        time, observed = clock[keep], ball[keep]
        for phase in np.linspace(time[split-1], time[split], 11):
            state, residual, design = joined_fit(time, observed, split, phase)
            error = rmse(residual, 0) + 0.06 * abs(phase) * fps
            fits.append((error, phase, state, residual, design, time, observed, split))
    if not fits:
        return None
    _, phase, state, residual, design, time, observed, split = min(fits, key=lambda fit: fit[0])
    _, _, _, _, _, gap, _ = estimate_event(observed, time - time[split], split)
    return phase, state, residual, design, time, observed, split, gap


def infer_actor(samples, phase_frame, origin, change, fps):
    closest = sorted(samples, key=lambda sample: abs(sample[0] - phase_frame))
    actors = []
    for number, _, candidates in closest[:3]:
        for team, center, score in candidates:
            if np.linalg.norm(center - origin) > 135:
                continue
            linked = []
            for frame, _, players in samples:
                if abs(frame - number) > 0.13 * fps:
                    continue
                same = [(np.linalg.norm(point-center), point) for label, point, _ in players if label == team]
                if same:
                    distance, point = min(same, key=lambda pair: pair[0])
                    if distance <= 8 + abs(frame-number) * 275/fps:
                        linked.append((frame, point))
            if len(linked) < 3 or min(abs(frame - phase_frame) for frame, _ in linked) > 1.6:
                continue
            t = (np.array([frame for frame, _ in linked]) - phase_frame) / fps
            pos = np.stack([point for _, point in linked])
            coeff = np.linalg.lstsq(np.column_stack((np.ones(len(t)), t)), pos, rcond=None)[0]
            smooth = rmse(pos, coeff[0] + t[:, None] * coeff[1])
            if smooth > 8 or np.linalg.norm(coeff[1]) > 360:
                continue
            n = origin - coeff[0]
            distance = np.linalg.norm(n)
            angle = angle_degrees(bearing(change) - bearing(n))
            if abs(angle) > 55 or distance > 125:
                continue
            quality = abs(angle) + 0.18 * max(0, distance - 48) + smooth - 0.32 * len(linked)
            actors.append((quality, distance, float(angle), team, coeff, smooth, linked, score))
    if not actors:
        return None, None
    primary = min(actors, key=lambda actor: actor[0])
    alternative = [actor for actor in actors if np.linalg.norm(actor[4][0]-primary[4][0]) > 38]
    return primary, min(alternative, key=lambda actor: actor[0], default=None)


def measure(source, candidate, samples):
    fps, width, height = SETUP.get(source, POV)
    result = impact_fit(samples, candidate, fps) if len(samples) >= 8 else None
    if result is None:
        return None
    phase, state, residual, design, time, observed, split, gap = result
    origin, velocity, impulse = state
    strength = float(np.linalg.norm(impulse) / width)
    noise = rmse(residual, 0)
    if strength < 0.16 or noise > 11:
        return None
    frame = candidate + phase * fps
    actor, other = infer_actor(samples, frame, origin, impulse, fps)
    if actor is None:
        return None
    rating, distance, angle, team, coeff, center_noise, linked, ring = actor
    normal = (origin - coeff[0]) / max(distance, 1e-8)
    passive = max(0, -(velocity - coeff[1]) @ normal) * (1 + MODEL.player_bounce) / 1.5 / width
    scale = MODEL.width / width
    axis_variance = np.var(residual @ (impulse / np.linalg.norm(impulse)), ddof=3)
    positional_sigma = max(1.75 if source == SOURCE else 2.5, np.sqrt(axis_variance))
    covariance = np.linalg.inv(design.T @ design) * positional_sigma**2
    impulse_sigma = np.sqrt(covariance[2, 2]) / width
    distance_sigma = np.hypot(np.sqrt(covariance[0, 0]), max(1.25, center_noise / np.sqrt(len(linked))))
    side_wall = (abs(origin[1]) > height/2 - 39 and abs(impulse[1]) > 2.5 * abs(impulse[0])
                 and velocity[1] * (velocity[1]+impulse[1]) < 0)
    status = ("wall_possible" if side_wall else "ambiguous_actor" if other and other[0] - rating < 10
              else "weak_fit" if noise > 4.5 or gap > 8.5 or abs(angle) > 28
              else "passive_possible" if distance < 50 and passive >= 0.5 * strength else "motion_candidate")
    return {"source": source, "scan_frame": candidate, "impact_frame": float(frame), "video_s": float(frame/fps),
            "phase_lo_frame": float(candidate + time[split-1] * fps), "phase_hi_frame": float(candidate + time[split] * fps),
            "distance_ref_px": float(distance * scale), "distance_fit_sigma_px": float(distance_sigma * scale),
            "impulse_field_s": strength, "impulse_fit_sigma_field_s": float(impulse_sigma),
            "angle_deg": angle, "passive_predicted_field_s": float(passive), "fit_rmse_px": noise,
            "free_join_gap_px": gap, "ring_angular_coverage": ring, "player_track_frames": len(linked),
            "ball_x": float(origin[0]), "ball_y": float(origin[1]), "player_x": float(coeff[0, 0]),
            "player_y": float(coeff[0, 1]), "team": "blue" if team else "red",
            "other_distance_ref_px": float(other[1] * scale) if other else None, "status": status}


def run_sources(groups):
    for source, rows in groups.items():
        rows.sort(key=lambda row: int(row["frame"]))
        capture = cv2.VideoCapture(str(ROOT / "references/video" / f"{source}.mp4"))
        try:
            matcher = make_ball_matcher(capture) if source == SOURCE else None
            entries = collect_candidates(rows, source)
            indexed = {int(row["frame"]): row for row in rows}
            found = []
            for entry in entries:
                frame = entry["frame"]
                nearby = {key: indexed[key] for key in range(frame-24, frame+25) if key in indexed}
                samples = read_window(capture, source, nearby, frame, matcher)
                kick = measure(source, frame, samples)
                if kick is not None:
                    found.append(kick)
            yield source, len(entries), found
        finally:
            capture.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tracks", nargs="+", type=Path)
    parser.add_argument("--source")
    parser.add_argument("--output", type=Path, default=ROOT / "data/megaball_kick_range_candidates.json")
    args = parser.parse_args()
    groups = defaultdict(list)
    for path in args.tracks:
        with path.open(newline="", encoding="utf-8-sig") as stream:
            for row in csv.DictReader(stream):
                if not args.source or row["source"] == args.source:
                    groups[row["source"]].append(row)
    cv2.setNumThreads(2)
    results = {source: {"scan_candidates": scanned, "measured": found}
               for source, scanned, found in run_sources(groups)}
    args.output.write_text(json.dumps(results, indent=2, allow_nan=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
