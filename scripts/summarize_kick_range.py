"""Summarize motion-screened, visually reviewed ordinary kicks and their tails."""

import argparse
import csv
import json
from pathlib import Path

import numpy as np

from replay_ball_physics import ROOT
from track_referee_kick_scan import SOURCE


def describe(rows):
    distance = np.array([row["distance_ref_px"] for row in rows])
    impulse = np.array([row["impulse_field_s"] for row in rows])
    noise = np.array([row["impulse_fit_sigma_field_s"] for row in rows])
    return {
        "n": len(rows),
        "distance_bins_ref_px": np.histogram(distance, bins=[0, 45, 50, 55, 60, 65, 70, 130])[0].tolist(),
        "distance_quantiles_ref_px": np.quantile(distance, [0, .5, .9, 1]).tolist(),
        "impulse_quantiles_field_s": np.quantile(impulse, [0, .5, .9, 1]).tolist(),
        "impulse_sd_field_s": float(impulse.std(ddof=1)),
        "fit_noise_rms_field_s": float(np.sqrt(np.mean(noise**2))),
        "impulse_over_0_4": sum(row["impulse_field_s"] > .4 for row in rows),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidates", type=Path, default=ROOT / "data/megaball_kick_range_candidates.json")
    parser.add_argument("--review", type=Path, default=ROOT / "data/megaball_kick_range_review.json")
    parser.add_argument("--output", type=Path, default=ROOT / "data/megaball_kick_range_ordinary.csv")
    args = parser.parse_args()
    candidates = json.loads(args.candidates.read_text(encoding="utf-8"))
    review = json.loads(args.review.read_text(encoding="utf-8"))
    selected = []
    summary = {}
    for source, group in review.items():
        by_frame = {row["scan_frame"]: row for row in candidates[source]["measured"]}
        ordinary = [by_frame[frame] for frame in group["ordinary"]]
        selected.extend(ordinary)
        summary[source] = describe(ordinary)
    summary["all"] = describe(selected)
    separated = [row for row in selected if row["distance_ref_px"] >= 47 and row["passive_predicted_field_s"] < .08]
    referee = [row for row in selected if row["source"] == SOURCE]
    summary["separated_at_impact"] = describe(separated)
    summary["referee_separated_at_impact"] = describe([row for row in separated if row["source"] == SOURCE])
    summary["referee_force_above_0_4"] = [row["scan_frame"] for row in referee if row["impulse_field_s"] > .4]
    with (ROOT / "data/megaball_calibrated_event_scores.csv").open(newline="", encoding="utf-8") as stream:
        previous = [row for row in csv.DictReader(stream) if row["kind"] == "kick"]
    pairs = [(row, old) for row in referee for old in previous if abs(row["scan_frame"] - int(old["frame"])) <= 3]
    if pairs:
        summary["matched_previous_adjusted"] = {
            "n": len(pairs),
            "impulse_difference_rms_field_s": float(np.sqrt(np.mean([
                (row["impulse_field_s"] - float(old["impulse_field_s"]))**2 for row, old in pairs
            ]))),
            "distance_difference_rms_ref_px": float(np.sqrt(np.mean([
                (row["distance_ref_px"] - float(old["distance_px"]))**2 for row, old in pairs
            ]))),
        }
    with args.output.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=selected[0].keys())
        writer.writeheader()
        writer.writerows(selected)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
