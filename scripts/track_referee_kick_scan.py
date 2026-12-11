"""Track the ball at half video cadence for a wide scan of kick candidates."""

import argparse
import csv
from pathlib import Path

import cv2
import numpy as np

from replay_ball_physics import FPS, ROOT, Physics, load_tracks
from track_elmanzho_pov import Matcher, axis_peak, frame_at


SOURCE = "Yn3ZQafecNY"
MODEL = Physics()
START, STOP = 46, 218
HEADER = ("source", "frame", "video_s", "field_x", "field_y", "ball_x", "ball_y", "ball_score")


def referee_center(frame):
    white = cv2.inRange(frame[::2, ::2], (204, 221, 204), (255, 255, 255))
    middle = axis_peak(np.count_nonzero(white, axis=0), 421, 538, 275)
    if middle is None:
        return None
    horizontal = np.count_nonzero(white, axis=1)
    top = axis_peak(horizontal, 0, 100, 550)
    bottom = axis_peak(horizontal, 391, 515, 550)
    if top is not None and bottom is not None and abs(bottom - top - MODEL.height) <= 8:
        return np.array([middle, (top + bottom) / 2])
    if top is not None:
        return np.array([middle, top + MODEL.height / 2])
    if bottom is not None:
        return np.array([middle, bottom - MODEL.height / 2])
    return None


def make_ball_matcher(capture):
    rows = load_tracks()["226"]
    row = next(row for row in rows if int(row["frame"]) == 9252)
    reference = cv2.cvtColor(frame_at(capture, int(row["frame"])), cv2.COLOR_BGR2GRAY)
    center = tuple(round(float(row["camera_" + axis]) + float(row["ball_" + axis])) for axis in "xy")
    return Matcher(reference, center, 16, 13, 0.79, 45)


def scan(start, stop):
    capture = cv2.VideoCapture(str(ROOT / "references/video" / f"{SOURCE}.mp4"))
    try:
        matcher = make_ball_matcher(capture)
        capture.set(cv2.CAP_PROP_POS_FRAMES, start)
        previous_field = None
        for frame in range(start, stop, 2):
            ok, image = capture.read()
            if not ok:
                break
            capture.grab()
            field = referee_center(image)
            if field is None:
                previous_field = matcher.previous = None
                continue
            gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
            score, ball, _ = matcher.find(gray, gray[::2, ::2].copy(), field, previous_field)
            previous_field = field
            if ball is not None:
                yield SOURCE, frame, frame / FPS, *field, *(ball - field), score
    finally:
        capture.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--start", type=float, default=START)
    parser.add_argument("--stop", type=float, default=STOP)
    parser.add_argument("--output", type=Path, default=ROOT / "data/megaball_referee_kick_scan.csv")
    args = parser.parse_args()
    cv2.setNumThreads(2)
    with args.output.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(HEADER)
        for start in range(round(args.start * FPS), round(args.stop * FPS), 43 * FPS):
            writer.writerows(scan(start, min(start + 43 * FPS, round(args.stop * FPS))))


if __name__ == "__main__":
    main()
