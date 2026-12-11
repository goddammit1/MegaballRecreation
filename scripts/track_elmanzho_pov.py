"""Register the field and track the ball and local player in the two POV matches."""

import argparse
import csv
from pathlib import Path

import cv2
import numpy as np

from audit_kick_outline import detect_outline
from replay_ball_physics import ROOT


FPS = 25
FIELD_WIDTH = 1669.5
FIELD_HEIGHT = 830.5
SOURCES = {
    "1b5aJt0Be88": (51, 194, 70, (301, 406), (242, 395), (242, 439)),
    "gWQGfvGPWBA": (40, 179, 75, (1143, 797), (1091, 567), (1089, 603)),
}
SCAN_SPLITS = {"1b5aJt0Be88": 133, "gWQGfvGPWBA": 121}


def frame_at(capture, number):
    capture.set(cv2.CAP_PROP_POS_FRAMES, number)
    ok, frame = capture.read()
    if not ok:
        raise OSError(f"Could not decode POV frame {number}")
    return frame


def axis_peak(profile, low, high, threshold):
    peak = low + int(np.argmax(profile[low:high]))
    if profile[peak] < threshold:
        return None
    indices = np.arange(max(0, peak-4), min(len(profile), peak+5))
    values = profile[indices]
    keep = values > 0.65 * profile[peak]
    return 2 * np.average(indices[keep], weights=values[keep])


def field_center(frame):
    # The midfield stripe is in the middle half of all POV frames; use the
    # full horizontal boundary above and below the pitch for vertical registration.
    white = cv2.inRange(frame[::2, ::2], (204, 221, 204), (255, 255, 255))
    vertical = np.count_nonzero(white, axis=0)
    horizontal = np.count_nonzero(white, axis=1)
    middle = axis_peak(vertical, 401, 554, 270)
    top = axis_peak(horizontal, 0, 144, 500)
    bottom = axis_peak(horizontal, 398, 540, 500)
    if middle is None or top is None and bottom is None:
        return None
    if top is not None and bottom is not None and abs(bottom - top - FIELD_HEIGHT) <= 5:
        y = (top + bottom) / 2
    elif top is not None:
        y = top + FIELD_HEIGHT / 2
    else:
        y = bottom - FIELD_HEIGHT / 2
    return np.array([middle, y])


class Matcher:
    def __init__(self, gray, center, size, radius, score, search):
        x, y = center
        self.size = size
        self.threshold = score
        self.search = search
        yy, xx = np.mgrid[-size:size+1, -size:size+1]
        self.mask = np.uint8(xx**2 + yy**2 <= radius**2)
        patch = gray[y-size:y+size+1, x-size:x+size+1].copy()
        self.patches = [patch, cv2.flip(patch, 1)]
        self.small_mask = self.mask[::2, ::2]
        self.small_patches = [p[::2, ::2].copy() for p in self.patches]
        self.previous = None

    def search_area(self, gray, patches, mask, left, top, right, bottom):
        search = gray[top:bottom, left:right]
        if min(search.shape) < len(mask):
            return -1.0, None, 0
        best = -1.0, None, 0
        for i, patch in enumerate(patches):
            scores = cv2.matchTemplate(search, patch, cv2.TM_CCOEFF_NORMED, mask=mask)
            scores[~np.isfinite(scores)] = -1
            scores[np.abs(scores) > 1.001] = -1
            _, score, _, (x, y) = cv2.minMaxLoc(scores)
            if score <= best[0]:
                continue
            # Parabolic refinement avoids a one-pixel grid in the flight fit.
            refined = []
            for index, values in ((x, scores[y]), (y, scores[:, x])):
                offset = 0.0
                if 0 < index < len(values) - 1:
                    a, b, c = values[index-1:index+2]
                    curvature = a - 2*b + c
                    if curvature < -1e-6 and min(a, c) > 0:
                        offset = float(np.clip((a - c) / (2 * curvature), -0.5, 0.5))
                refined.append(index + offset)
            best = score, np.array(refined) + [left + len(mask)//2, top + len(mask)//2], i
        return best

    def find(self, gray, small, field, previous_field):
        h, w = gray.shape
        if self.previous is not None and previous_field is not None:
            x, y = np.rint(self.previous + field - previous_field).astype(int)
            span = self.search + self.size
            score, match, orientation = self.search_area(gray, self.patches, self.mask, max(0, x-span),
                                                        max(0, y-span), min(w, x+span), min(h, y+span))
            if score >= self.threshold:
                self.previous = match
                return score, match, orientation
        margin = 52
        limits = np.rint(np.r_[field - [FIELD_WIDTH/2 + margin, FIELD_HEIGHT/2 + margin],
                               field + [FIELD_WIDTH/2 + margin, FIELD_HEIGHT/2 + margin]] / 2).astype(int)
        left, top, right, bottom = np.clip(limits, [0, 0, 0, 0], [w//2, h//2, w//2, h//2])
        score, match, orientation = self.search_area(small, self.small_patches, self.small_mask,
                                                     left, top, right, bottom)
        if score < self.threshold - 0.18:
            self.previous = None
            return score, None, orientation
        x, y = np.rint(match * 2).astype(int)
        span = self.size + 5
        score, match, orientation = self.search_area(gray, self.patches, self.mask, max(0, x-span), max(0, y-span),
                                                    min(w, x+span), min(h, y+span))
        self.previous = match if score >= self.threshold else None
        return score, self.previous, orientation


def name_channel(frame):
    b, g, r = cv2.split(frame)
    return cv2.add(cv2.subtract(r, g), cv2.subtract(b, cv2.subtract(g, r)))


class PlayerMatcher:
    def __init__(self, frame, gray, center, name):
        x, y = name
        self.tag = name_channel(frame[y-6:y+7, x-40:x+41])
        self.offset = np.array(name) - center
        self.avatar = Matcher(gray, center, 26, 22, 0.70, 38)

    def find(self, frame, gray, small, field, previous_field):
        previous = self.avatar.previous
        if previous is not None and previous_field is not None:
            x, y = np.rint(previous + field - previous_field + self.offset).astype(int)
            x0, y0 = max(x-78, 0), max(y-43, 0)
            crop = frame[y0:y+44, x0:x+79]
            if crop.shape[0] >= self.tag.shape[0] and crop.shape[1] >= self.tag.shape[1]:
                match = cv2.matchTemplate(name_channel(crop), self.tag, cv2.TM_CCOEFF_NORMED)
                _, score, _, (left, top) = cv2.minMaxLoc(match)
                if score > 0.70:
                    center = np.array([x0 + left + 40, y0 + top + 6]) - self.offset
                    x, y = center
                    face_score, face, orientation = self.avatar.search_area(
                        gray, self.avatar.patches, self.avatar.mask,
                        max(0, x-29), max(0, y-29), x+30, y+30,
                    )
                    self.avatar.previous = face if face_score >= 0.68 else center
                    return max(score, face_score), self.avatar.previous, orientation if face_score >= 0.68 else None
        return self.avatar.find(gray, small, field, previous_field)


def rows_for_source(source, start, stop):
    start_default, stop_default, template_time, ball_center, player_center, label = SOURCES[source]
    capture = cv2.VideoCapture(str(ROOT / "references/video" / f"{source}.mp4"))
    try:
        frame = frame_at(capture, template_time * FPS)
        template = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
        ball = Matcher(template, ball_center, 16, 13, 0.76, 52)
        player = PlayerMatcher(frame, template, player_center, label)
        first = round((start if start is not None else start_default) * FPS)
        last = round((stop if stop is not None else stop_default) * FPS)
        capture.set(cv2.CAP_PROP_POS_FRAMES, first)
        previous_field = None
        for index in range(first, last):
            ok, frame = capture.read()
            if not ok:
                break
            field = field_center(frame)
            if field is None:
                previous_field = ball.previous = player.avatar.previous = None
                continue
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            small = gray[::2, ::2].copy()
            ball_score, ball_pos, _ = ball.find(gray, small, field, previous_field)
            self_score, self_pos, orientation = player.find(frame, gray, small, field, previous_field)
            previous_field = field
            if ball_pos is None:
                continue
            if self_pos is not None:
                on, fraction, directions = detect_outline(frame, self_pos)
                self_x, self_y = self_pos - field
                distance = float(np.linalg.norm(ball_pos - self_pos))
            else:
                on = fraction = directions = self_x = self_y = distance = None
            yield (source, index, index / FPS, *field, *(ball_pos - field), ball_score, self_x, self_y, self_score,
                   orientation if self_pos is not None else None, on, fraction, directions, distance)
    finally:
        capture.release()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", choices=tuple(SOURCES))
    parser.add_argument("--start", type=float)
    parser.add_argument("--stop", type=float)
    parser.add_argument("--output", type=Path, default=ROOT / "data/megaball_elmanzho_tracks.csv")
    args = parser.parse_args()
    cv2.setNumThreads(2)
    with args.output.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(("source", "frame", "video_s", "field_x", "field_y", "ball_x", "ball_y", "ball_score",
                         "player_x", "player_y", "player_score", "player_template_flip",
                         "outline", "yellow_fraction", "yellow_directions", "distance_px"))
        for source in (args.source,) if args.source else SOURCES:
            if args.start is not None or args.stop is not None:
                writer.writerows(rows_for_source(source, args.start, args.stop))
            else:
                writer.writerows(rows_for_source(source, None, SCAN_SPLITS[source]))
                writer.writerows(rows_for_source(source, SCAN_SPLITS[source], None))


if __name__ == "__main__":
    main()
