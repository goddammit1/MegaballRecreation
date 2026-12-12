"""Diagnostic replays using annotated events and prescribed positions only."""
import csv
import json
import numpy as np
from replay_ball_physics import (FPS, PLAYERS, ROOT, ANNOTATIONS, Physics, load_tracks,
    advance_walls, resolve_players, apply_kick, interpolate, fit_flight, summary)

def replay(rows, annotation, physics, hz, clock, kick_phase, kick_first, repeat):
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
            strike = abs(stop - next_kick) <= 1e-10
            if strike and kick_first:
                apply_kick(state, centers, event, physics, stop, log)
            if repeat:
                active.clear()
            resolve_players(state, centers, (centers - old_centers) * (FPS / 2), active, physics, stop, log)
            if strike:
                if not kick_first:
                    apply_kick(state, centers, event, physics, stop, log)
                kick_index += 1
            now = stop
        positions.append(state.position.copy())

    positions = np.array(positions)
    errors = np.linalg.norm(positions - ball, axis=1)
    scored = distinct & (frames > annotation["fit_end_frame"])
    return frames, time, ball, positions, errors, scored, fit_error, log

def audit():
    annotations=json.loads(ANNOTATIONS.read_text())
    physics=Physics(kick_range=62,end_wall_bounce=.68)
    for clip,rows in load_tracks().items():
        annotation=annotations[clip]
        events=[e for e in annotation['events'] if e['kind']=='kick']
        for repeat in (False,True):
            for first in (False,True):
                for phase in (.25,.5,.75):
                    for span in (0,5,8,11):
                        windows=[(rows,annotation,0)]
                        if span:
                            windows=[]
                            for i,e in enumerate(events):
                                f=e['frame_before']
                                stop=min(e['frame_after']+9,events[i+1]['frame_before'] if i+1<len(events) else 99999)
                                start=max(f-span,events[i-1]['frame_after'] if i else 0)
                                sample=[r for r in rows if start<=int(r['frame'])<=stop]
                                windows.append((sample,dict(fit_end_frame=f,events=[e]),e['frame_after']))
                        for sample,ann,key in windows:
                            result=replay(sample,ann,physics,60,'adjusted',phase,first,repeat)
                            summary_data=summary(result)
                            assert summary_data['kicks_hit']+summary_data['kicks_missed']==len([e for e in ann['events'] if e['kind']=='kick'])
                            yield dict(clip=clip,frame=key,span=span,phase=phase,first=int(first),repeat=int(repeat),**summary_data)

if __name__=='__main__':
    rows=list(audit())
    with (ROOT/'data/order_replays.csv').open('w',newline='') as f:
        out=csv.DictWriter(f,fieldnames=rows[0],lineterminator='\n')
        out.writeheader()
        out.writerows(rows)
    for span in (0,5,8,11):
        for repeat in (0,1):
            for first in (0,1):
                for phase in (.25,.5,.75):
                    batch=[r for r in rows if (r['span'],r['first'],r['repeat'],r['phase'])==(span,first,repeat,phase)]
                    print(span,repeat,first,phase,sum(r['kicks_hit'] for r in batch),
                          round(np.median([r['full_rmse_px'] for r in batch]),2))
