"""Compare visible player outlines with kick brackets in the annotated recording."""

import argparse
import csv
import json
from pathlib import Path

import cv2
import numpy as np
from scipy.stats import spearmanr

from check_ball_events import read_groups, xy
from replay_ball_physics import ANNOTATIONS, FPS, PLAYERS, ROOT, Physics, fit_flight, load_tracks


ANGLES = np.linspace(0, 2 * np.pi, 128, endpoint=False)
RADII = np.arange(37, 50.01, 0.6)
PROBES = np.stack((np.cos(ANGLES), np.sin(ANGLES)), axis=-1)[None, ...] * RADII[:, None, None]


def detect_outline(image, center):
    probes = np.rint(PROBES + center).astype(int)
    if np.any(probes < 0) or np.any(probes >= np.array(image.shape[1::-1])):
        return None, None, None
    x, y = probes.transpose(2, 0, 1)
    hsv = cv2.cvtColor(image[y, x], cv2.COLOR_BGR2HSV)
    hue, saturation, value = hsv.transpose(2, 0, 1)
    yellow = (hue >= 17) & (hue <= 39) & (saturation >= 110) & (value >= 150)
    fraction, directions = float(yellow.mean()), float(yellow.any(axis=0).mean())
    return int(fraction >= 0.28 and directions >= 0.58), fraction, directions


def track_outlines(clips, annotations):
    states = {}
    source = None
    cap = None
    try:
        for clip, rows in clips.items():
            path = ROOT / "references/video" / annotations[clip]["source"]
            if source != path:
                if cap is not None:
                    cap.release()
                cap = cv2.VideoCapture(str(path))
                if not cap.isOpened():
                    raise OSError(f"Cannot open {path}")
                source = path
            start = int(rows[0]["frame"])
            cap.set(cv2.CAP_PROP_POS_FRAMES, start)
            for frame, row in enumerate(rows, start):
                if frame != int(row["frame"]):
                    raise ValueError(f"Nonconsecutive video track at {frame}")
                ok, image = cap.read()
                if not ok:
                    raise OSError(f"Cannot decode {path.name} at frame {frame}")
                camera = np.array(xy(row, "camera_"))
                ball = np.array(xy(row, "ball_"))
                for actor in PLAYERS:
                    player = np.array(xy(row, actor + "_"))
                    visible, fraction, directions = detect_outline(image, camera + player)
                    states[frame, actor] = {
                        "clip": clip, "frame": frame, "actor": actor, "tick": int(row["tick"]),
                        "visible": visible, "yellow_fraction": fraction, "yellow_directions": directions,
                        "distance_px": float(np.linalg.norm(ball - player)), "source": "video",
                    }
    finally:
        if cap is not None:
            cap.release()
    return states


def existing_motion(states, events):
    motion = read_groups("megaball_kick_motion_samples.csv", "kick_frame_0_based")
    for frame, rows in motion.items():
        actor = rows[0]["actor"]
        if (frame, actor) in states:
            continue
        events[frame] = {"actor": actor, "frame_before": frame - 1, "frame_after": frame, "kind": "kick"}
        for row in rows:
            sample = int(row["frame_0_based"])
            states[sample, actor] = {
                "clip": str(frame), "frame": sample, "actor": actor,
                "tick": round(float(row["estimated_time_s"]) * FPS),
                "visible": int(row["visible_yellow_outline"]), "yellow_fraction": None, "yellow_directions": None,
                "distance_px": float(row["center_separation_field"]) * Physics().width, "source": "motion audit",
            }


def runs(states):
    current = []
    for row in states:
        if current and row["frame"] != current[-1]["frame"] + 1:
            yield current, None
            current = []
        if row["visible"] == 1:
            current.append(row)
        elif current:
            yield current, row if row["visible"] == 0 else None
            current = []
    if current:
        yield current, None


def summarize_kicks(states, events, scores):
    results = []
    for after, event in sorted(events.items()):
        before, actor = event["frame_before"], event["actor"]
        nearby = [states[frame, actor] for frame in range(before - 120, after + 31) if (frame, actor) in states]
        episodes = list(runs(nearby))
        # Associate a visible run that overlaps the bracket or ends one video frame before it.
        candidates = [(run, off) for run, off in episodes
                      if run[0]["frame"] <= after and run[-1]["frame"] >= before - 1]
        run, off = max(candidates, key=lambda pair: pair[0][-1]["frame"], default=([], None))
        start = run[0]["frame"] if run else None
        previous = states.get((start - 1, actor)) if start is not None else None
        complete = previous is not None and previous["visible"] == 0
        score = scores.get(after, {})
        result = {
            "frame": after, "actor": actor, "confidence_note": event.get("confidence"),
            "impulse_before_frame": before, "outline_on_frame": start,
            "outline_last_on_frame": run[-1]["frame"] if run else None,
            "outline_off_frame": off["frame"] if off else None,
            "off_minus_kick_frames": off["frame"] - after if off else None,
            "off_minus_kick_ticks": off["tick"] - states[after, actor]["tick"] if off else None,
            "visible_in_impulse_frame": states[after, actor]["visible"],
            "onset_observed": complete,
            "outline_to_kick_ms": (states[after, actor]["tick"] - run[0]["tick"]) * 1000 / FPS if complete else None,
            "outline_to_kick_video_ms": (after - start) * 1000 / FPS if complete else None,
            "impulse_field_s": float(score["impulse_field_s"]) if score else None,
            "impulse_sigma_field_s": float(score["impulse_sigma_field_s"]) if score else None,
            "clean_flight": bool(score and max(float(score["pre_rmse_px"]), float(score["post_free_rmse_px"])) <= 2.5),
            "source": states[after, actor]["source"],
        }
        results.append(result)
    return results


def no_kick_transitions(states, clips, annotations):
    physics = Physics()
    for clip, rows in clips.items():
        frames = {int(row["frame"]): row for row in rows}
        events = annotations[clip]["events"]
        for actor in PLAYERS:
            for run, off in runs([states[frame, actor] for frame in frames]):
                if off is None or min(run[-1]["distance_px"], off["distance_px"]) > 110 or len(run) < 2:
                    continue
                frame, before = off["frame"], run[-1]["frame"]
                nearby = [event for event in events if event["frame_after"] >= before - 5
                          and event["frame_before"] <= frame + 5]
                if any(event["kind"] == "kick" and event["actor"] == actor for event in nearby):
                    continue
                samples = [frames[f] for f in range(before - 6, frame + 7) if f in frames]
                ticks = np.array([int(row["tick"]) for row in samples])
                distinct = np.r_[True, np.diff(ticks) > 0]
                time = (ticks - off["tick"]) / FPS
                ball = np.array([xy(row, "ball_") for row in samples])
                inbound = distinct & (time < 0)
                outbound = distinct & (time >= 0)
                impulse, free_error = None, None
                if min(inbound.sum(), outbound.sum()) >= 4:
                    pre, _ = fit_flight(time[inbound], ball[inbound], physics.damping, 0)
                    post, _ = fit_flight(time[outbound], ball[outbound], physics.damping, 0)
                    impulse = float(np.linalg.norm(post.velocity - pre.velocity) / physics.width)
                    _, free_error = fit_flight(time[distinct], ball[distinct], physics.damping, 0)
                yield {
                    "frame": frame, "actor": actor, "last_on_frame": before,
                    "distance_on_px": run[-1]["distance_px"], "distance_off_px": off["distance_px"],
                    "nearest_other_player_px": min(states[frame, other]["distance_px"] for other in PLAYERS if other != actor),
                    "estimated_impulse_field_s": impulse, "free_flight_rmse_px": free_error,
                    "nearby_events": [f"{event['kind']}/{event['actor']}/{event['frame_after']}" for event in nearby],
                }


def duration_test(results):
    matched = [row for row in results if row["clean_flight"] and row["outline_to_kick_ms"] is not None]
    if len(matched) < 3:
        return {"count": len(matched)}

    def association(rows, clock="outline_to_kick_ms"):
        if len(rows) < 3:
            return {"count": len(rows)}
        duration = [row[clock] / 1000 for row in rows]
        impulse = [row["impulse_field_s"] for row in rows]
        rho = spearmanr(duration, impulse).statistic if np.ptp(duration) else None
        slope = np.polyfit(duration, impulse, 1)[0] if np.ptp(duration) else None
        return {"count": len(rows), "frames": [row["frame"] for row in rows],
                "duration_ms": [min(duration) * 1000, max(duration) * 1000],
                "impulse_field_s": [min(impulse), max(impulse)],
                "slope_field_s2": float(slope) if slope is not None else None,
                "spearman_rho": float(rho) if rho is not None else None}

    by_actor = {actor: association([row for row in matched if row["actor"] == actor])
                for actor in sorted({row["actor"] for row in matched})}
    longest = max(matched, key=lambda row: row["outline_to_kick_ms"])
    return {"adjusted_clock": association(matched), "video_durations": association(matched, "outline_to_kick_video_ms"),
            "by_actor": by_actor,
            "without_longest": association([row for row in matched if row is not longest]),
            "without_longest_by_actor": association(
                [row for row in matched if row is not longest and row["actor"] == longest["actor"]])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scores", type=Path, default=ROOT / "data/megaball_calibrated_event_scores.csv")
    parser.add_argument("--output", type=Path, default=ROOT / "data/megaball_kick_outline_transitions.json")
    args = parser.parse_args()
    clips = load_tracks()
    annotations = json.loads(ANNOTATIONS.read_text(encoding="utf-8"))
    events = {event["frame_after"]: event for clip in annotations.values() for event in clip["events"]
              if event["kind"] == "kick"}
    with args.scores.open(encoding="utf-8", newline="") as stream:
        scores = {int(row["frame"]): row for row in csv.DictReader(stream) if row["kind"] == "kick"}
    states = track_outlines(clips, annotations)
    existing_motion(states, events)
    kicks = summarize_kicks(states, events, scores)
    result = {"kicks": kicks, "duration_test": duration_test(kicks),
              "off_without_assigned_kick": list(no_kick_transitions(states, clips, annotations))}
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result["duration_test"], indent=2))


if __name__ == "__main__":
    main()
