"""Estimate tangential velocity at a common time, using stored video tracks."""
import csv
import json
from collections import defaultdict
from pathlib import Path
import numpy as np

DATA = Path(__file__).resolve().parents[1] / 'data'


def groups(name, key):
    grouped = defaultdict(list)
    with (DATA / ('megaball_' + name + '.csv')).open(encoding='utf-8-sig') as f:
        for r in csv.DictReader(f):
            grouped[r[key]].append(r)
    return grouped


def fit(rows, clock, keys, anchor, damping=1.33):
    t = np.array([float(r[clock])-anchor for r in rows])
    x = np.array([[float(r[key]) for key in keys] for r in rows])
    u = -np.expm1(-damping*t)/damping if damping else t
    return np.linalg.lstsq(np.c_[np.ones(len(t)), u], x, rcond=None)[0]


def report(name, pairs):
    a,b = np.array(pairs).T
    slope = a@b/(a@a)
    rms = [np.mean((b-a*c)**2)**.5 for c in (1, .98, np.exp(-1.33/60))]
    print(name,len(a),'slope',round(slope,5),'rms', np.round(rms,5))


walls = groups('wall_bounce_samples','closest_frame_0_based')
main = [rows[0] for rows in walls.values() if rows[0]['use'] in ('main','extra')]
pairs = np.array([[float(r['vt_'+k+'_field_per_s']) for k in ('before','after')] for r in main])
report('referee',pairs)
strong = abs(pairs[:,0])>=.08
report('referee |vt|>=0.08',pairs[strong])
# Resample whole temporal groups, not adjacent frames.
ids = np.array([r['clip_anchor_second'] for r in main])
unique = np.unique(ids)
weights = np.random.default_rng(42).multinomial(len(unique),np.ones(len(unique))/len(unique),20000)
a,b = pairs.T
m = (unique[:,None]==ids[None,:]).astype(float)
slopes = (weights@(m@(a*b)))/(weights@(m@(a*a)))
print('group bootstrap (conditional on fitted speeds)',np.percentile(slopes,[2.5,97.5]))
for clock in ('estimated_time_s','video_time_s'):
    for k in (1.27,1.33,1.39):
        values=[]
        for rows in walls.values():
            if rows[0]['use'] not in ('main','extra'):
                continue
            anchor=float(next(r for r in rows if r['frame_0_based']==r['closest_frame_0_based'])[clock])
            values.append([fit([r for r in rows if r['sample_segment']==phase],clock,
                               ['x_field'],anchor,k)[1,0] for phase in ('approach','rebound')])
        report((clock,k),values)

pov=groups('elmanzho_tracks','source')
values=[]
for source,events in json.loads((DATA/'megaball_elmanzho_physics.json').read_text()).items():
    rows={int(r['frame']):r for r in pov[source]}
    for event in events['side_bounces']:
        frame=event['frame']
        values.append([fit([rows[n] for n in range(start,start+5)],'video_s',['ball_x'],
                           frame/25)[1,0]/1669.5 for start in (frame-5,frame)])
report('POV',values)
print('POV pairs',np.round(values,4))

for key,rows in groups('passive_contact_samples','contact_anchor_frame_0_based').items():
    if key not in ('11944','12602'):
        continue
    for clock in ('elapsed_adjusted_from_anchor_s','video_time_s'):
        anchor=0 if clock.startswith('elapsed') else int(key)/60
        sections=[[r for r in rows if r['fit_window']==phase] for phase in ('approach','rebound')]
        ball=[fit(window,clock,['ball_x_field','ball_y_field'],anchor) for window in sections]
        player=[fit(window,clock,['player_x_field','player_y_field'],anchor,0) for window in sections]
        gap,delta=ball[1]-ball[0]
        u=-gap@delta/(delta@delta)
        t=-np.log1p(-1.33*u)/1.33
        point=np.mean([p+u*v for p,v in ball],axis=0)
        center=np.mean([p+t*v for p,v in player],axis=0)
        n=point-center
        n/=np.linalg.norm(n)
        tangent=np.array([-n[1],n[0]])
        vb,va=[v*np.exp(-1.33*t) for _,v in ball]
        print(key,clock,'ms, vt in/out, slip before, delta_t, delta_n',
              np.round([t*1000,vb@tangent,va@tangent,(vb-player[0][1])@tangent,
                        (va-vb)@tangent,(va-vb)@n],5))
