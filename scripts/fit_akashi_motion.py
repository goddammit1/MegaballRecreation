import csv
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.optimize import minimize_scalar


FIELD_WIDTH = 1629.5
FPS = 60
SPEED_BY_EPISODE = {"stop": 0.0, "run_start": 0.108, "sprint_entry": 0.154}
DATA_PATH = Path(__file__).resolve().parents[1] / "data/megaball_akashi_response_samples.csv"


@dataclass(frozen=True)
class Episode:
    kind: str
    anchor: int
    time: np.ndarray
    position: np.ndarray
    incoming_speed: float
    target_speed: float
    switch_bounds: tuple[float, float]


def load_episodes(adjusted):
    groups = defaultdict(list)
    with DATA_PATH.open(encoding="utf-8", newline="") as source:
        for row in csv.DictReader(source):
            key = row["episode"], int(row["anchor_frame_0_based"])
            groups[key].append(row)

    for (kind, anchor), rows in groups.items():
        frame_offsets = np.array([int(row["frame_0_based"]) - anchor for row in rows])
        ticks = np.array([int(row["adjusted_ticks_from_anchor"]) for row in rows])
        time = (ticks if adjusted else frame_offsets) / FPS
        position = np.array([[float(row["x_px"]), float(row["y_px"])] for row in rows])
        distinct = np.array([int(row["ticks_since_previous_frame"]) > 0 for row in rows])
        included = distinct if adjusted else np.ones(len(rows), dtype=bool)

        def marked(column):
            return np.array([row[column] == "1" for row in rows])

        baseline = marked("baseline") & included
        tested = marked("score") & included
        switch_window = time[marked("switch_bracket")]
        origin, incoming = np.polynomial.polynomial.polyfit(time[baseline], position[baseline], 1)
        direction = incoming
        if kind != "stop":
            steady = marked("direction_window") & included
            direction = np.polynomial.polynomial.polyfit(time[steady], position[steady], 1)[1]
        tangent = direction / np.linalg.norm(direction)
        yield Episode(
            kind, anchor, time[tested], (position[tested] - origin) @ tangent,
            incoming @ tangent, SPEED_BY_EPISODE[kind] * FIELD_WIDTH,
            (switch_window[0], switch_window[-1]),
        )


def predict(episode, onset, model, parameter):
    elapsed = np.maximum(episode.time - onset, 0)
    speed_delta = episode.target_speed - episode.incoming_speed
    if model == "exponential":
        memory = -np.expm1(-parameter * elapsed) / parameter
    else:
        ramp_duration = abs(speed_delta) / (parameter * FIELD_WIDTH)
        ramp_time = np.minimum(elapsed, ramp_duration)
        memory = ramp_time * (1 - 0.5 * ramp_time / ramp_duration)
    return episode.incoming_speed * episode.time + speed_delta * (elapsed - memory)


def fit_onset(episode, model, parameter):
    def mean_squared_error(onset):
        error = predict(episode, onset, model, parameter) - episode.position
        return np.mean(error ** 2)

    lower, upper = episode.switch_bounds
    fit = minimize_scalar(mean_squared_error, bounds=(lower, upper), method="bounded")
    return min((fit.fun, fit.x), (mean_squared_error(lower), lower), (mean_squared_error(upper), upper))


def rmse(episodes, model, parameter):
    squared_errors = [fit_onset(item, model, parameter)[0] for item in episodes]
    return np.sqrt(np.average(squared_errors, weights=[len(item.time) for item in episodes]))


def fit_shared_parameter(episodes, model):
    bounds = (6, 60) if model == "exponential" else (0.25, 1.6)
    candidates = np.linspace(*bounds, 49)

    def error(value):
        return rmse(episodes, model, value)

    best = int(np.argmin([error(value) for value in candidates]))
    interval = candidates[max(best - 1, 0)], candidates[min(best + 1, len(candidates) - 1)]
    return minimize_scalar(error, bounds=interval, method="bounded").x


def held_out_error(episodes, model, separate_coasting=False):
    errors = []
    for item in episodes:
        training = [other for other in episodes if other is not item]
        if separate_coasting:
            training = [other for other in training if (item.kind == "stop") == (other.kind == "stop")]
        parameter = fit_shared_parameter(training, model)
        errors.append(fit_onset(item, model, parameter)[0])
    return np.sqrt(np.average(errors, weights=[len(item.time) for item in episodes]))


def capped_position(episode, onset, rate, natural_speed, discrete):
    elapsed = np.maximum(episode.time - onset, 0)
    incoming = episode.incoming_speed
    cap = episode.target_speed
    natural = natural_speed * FIELD_WIDTH
    if discrete:
        # Trapezoidal transport between velocities on the 60 Hz simulation grid.
        ticks = np.arange(int(np.ceil(elapsed.max() * FPS)) + 1)
        velocity = np.minimum(cap, natural + (incoming - natural) * np.exp(-rate * ticks / FPS))
        displacement = np.r_[0.0, np.cumsum((velocity[:-1] + velocity[1:]) / (2 * FPS))]
        moved = np.interp(elapsed, ticks / FPS, displacement)
    else:
        time_to_cap = np.inf
        if natural > cap:
            time_to_cap = np.log((natural - incoming) / (natural - cap)) / rate
        accelerating = np.minimum(elapsed, time_to_cap)
        moved = (natural * accelerating + (incoming - natural) * -np.expm1(-rate * accelerating) / rate
                 + cap * (elapsed - accelerating))
    return incoming * (episode.time - elapsed) + moved


def capped_error(episode, rate, natural_speed, discrete):
    def mean_squared_error(onset):
        error = capped_position(episode, onset, rate, natural_speed, discrete) - episode.position
        return np.mean(error ** 2)

    lower, upper = episode.switch_bounds
    fit = minimize_scalar(mean_squared_error, bounds=(lower, upper), method="bounded")
    return min(fit.fun, mean_squared_error(lower), mean_squared_error(upper))


def fit_capped_speed(episodes, rate, discrete):
    def error(value):
        squared = [capped_error(item, rate, value, discrete) for item in episodes]
        return np.average(squared, weights=[len(item.time) for item in episodes])

    candidates = np.linspace(SPEED_BY_EPISODE["sprint_entry"], 0.4, 33)
    best = int(np.argmin([error(value) for value in candidates]))
    interval = candidates[max(best - 1, 0)], candidates[min(best + 1, len(candidates) - 1)]
    fit = minimize_scalar(error, bounds=interval, method="bounded")
    return min((fit.fun, fit.x), (error(interval[0]), interval[0]), (error(interval[1]), interval[1]))[1]


def compare_active_models(episodes, rate):
    errors = defaultdict(list)
    for item in episodes:
        training = [other for other in episodes if other is not item]
        drive = fit_shared_parameter(training, "exponential")
        continuous = fit_capped_speed(training, rate, False)
        discrete = fit_capped_speed(training, rate, True)
        squared_errors = np.array([
            fit_onset(item, "exponential", drive)[0],
            capped_error(item, rate, continuous, False),
            capped_error(item, rate, discrete, True),
        ])
        for label in (item.kind, "all_active"):
            errors[label].append((len(item.time), squared_errors))
    for label, per_episode in sorted(errors.items()):
        weights, squared_errors = zip(*per_episode)
        rmses = np.sqrt(np.average(squared_errors, axis=0, weights=weights))
        print(f"{label:12}  held-out RMSE smooth / capped / capped 60 Hz:"
              f" {rmses[0]:.2f} / {rmses[1]:.2f} / {rmses[2]:.2f} px")
    print(f"Capped natural speed: {fit_capped_speed(episodes, rate, False):.3f} fields/s")


def main():
    for adjusted in (False, True):
        episodes = list(load_episodes(adjusted))
        groups = {kind: [item for item in episodes if item.kind == kind] for kind in SPEED_BY_EPISODE}
        print("Adjusted frame intervals" if adjusted else "Video timestamps")
        for kind, items in groups.items():
            rate = fit_shared_parameter(items, "exponential")
            print(f"{kind:12}  k={rate:5.2f}/s  RMSE k=20 {rmse(items, 'exponential', 20):.2f} px"
                  f"  RMSE a=0.8 {rmse(items, 'linear', 0.8):.2f} px")
        stops = groups["stop"]
        print(f"Stops leave-one-out RMSE: {held_out_error(stops, 'exponential'):.2f} px exponential"
              f" / {held_out_error(stops, 'linear'):.2f} px linear")
        active = groups["run_start"] + groups["sprint_entry"]
        shared = fit_shared_parameter(episodes, "exponential")
        print(f"Active rate: {fit_shared_parameter(active, 'exponential'):.2f}/s"
              f"  shared rate: {shared:.2f}/s")
        print(f"All episodes leave-one-out RMSE: {held_out_error(episodes, 'exponential'):.2f} px with one rate"
              f" / {held_out_error(episodes, 'exponential', separate_coasting=True):.2f} px with two rates")
        print(f"RMSE with fixed k=16 for active movement: {rmse(groups['run_start'], 'exponential', 16):.2f} px"
              f" run start / {rmse(groups['sprint_entry'], 'exponential', 16):.2f} px sprint entry")
        compare_active_models(active, fit_shared_parameter(stops, "exponential"))


if __name__ == "__main__":
    main()
