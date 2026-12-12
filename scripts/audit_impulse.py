"""Measure kick models, using one entire recording at a time for validation."""
import csv
import sys
import json
from collections import defaultdict
from pathlib import Path
import cv2
import numpy as np
import measure_kick_range as m

def extract(sources, events):
    cv2.setNumThreads(2)
    for source, entries in events.items():
        fps, width, _ = m.SETUP.get(source, m.POV)
        rows = sources[source]
        cap = cv2.VideoCapture(str(m.ROOT / 'references/video' / (source + '.mp4')))
        assert cap.isOpened(), source
        matcher = m.make_ball_matcher(cap) if source == m.SOURCE else None
        for row in entries:
            k = int(row['scan_frame'])
            nearby = {i: rows[i] for i in range(k-24,k+25) if i in rows}
            samples = m.read_window(cap,source,nearby,k,matcher)
            phase,(origin,v,j),_,_,time,observed,split,_ = m.impact_fit(samples,k,fps)
            actor,_ = m.infer_actor(samples,k+phase*fps,origin,j,fps)
            _,d,_,_,coeff,_,linked,_ = actor
            n = (origin-coeff[0])/d
            rot = np.array([n,[-n[1],n[0]]]).T / width
            # The auxiliary pre-impact fit tests sensitivity to using post-impact player data.
            pre = [(a,b) for a,b in linked if a<=k+phase*fps]
            u = np.polyfit([(a-k)/fps for a,b in pre],[b for a,b in pre],1)[0] if len(pre)>=3 else np.full(2,np.nan)
            yield [source,k,(k+phase*fps)/fps,d*1629.5/width,*(v@rot),*(coeff[1]@rot),*(j@rot),*(u@rot)]
        cap.release()

def compare(a,groups,pre=False):
    d,b,t,u,w,y,z,p,q = a.T
    if pre:
        u,w = p,q
    target = np.c_[y,z]
    zero = np.zeros_like(y)
    base = np.c_[zero+1,zero]
    near = d<=45.5
    passive = base*(near*np.maximum(u-b,0)*1.3/1.5)[:,None]
    models = {
        'fixed': (.334*base,[]), 'mean':(0,[base]),
        'transfer':(0,[base,np.c_[u,w]]),
        'closing':(0,[base,base*np.maximum(u-b,0)[:,None]]),
        'incoming':(0,[base,np.c_[b,t]]),
        'reset':(-np.c_[b,t],[base]),
        'contact first':(.334*base+passive,[]),
        'kick first':(.334*base+base*(near*np.maximum(u-b-.334,0)*1.3/1.5)[:,None],[]),
        'near fitted':(0,[base,passive])}
    print('n',len(y),'near',sum(near),'closing near',sum(near & (u>b)))
    for name,(offset,x) in models.items():
        pred = np.zeros_like(target)+offset
        params = []
        if x:
            X = np.stack(x,axis=-1)
            for g in np.unique(groups):
                test = groups==g
                beta = np.linalg.lstsq(X[~test].reshape(-1,len(x)),(target-offset)[~test].ravel(),rcond=None)[0]
                pred[test]+=X[test]@beta
                params.append(beta)
        e = np.linalg.norm(pred-target,axis=1)
        rms = lambda r: np.sqrt(np.mean(r**2))
        print(name,np.round([rms(e),np.median(e),rms(e[near]),*[rms(e[groups==g]) for g in np.unique(groups)]],4),np.round(params,3).tolist())

if __name__=='__main__':
    sources,events = defaultdict(dict),defaultdict(list)
    data = m.ROOT/'data'
    late = len(sys.argv)>1
    paths = [Path(sys.argv[1])] if late else [data/f'megaball_{key}.csv' for key in ('referee_kick_scan','elmanzho_tracks')]
    for path in paths:
        with path.open(encoding='utf-8-sig') as f:
            for r in csv.DictReader(f):
                sources[r['source']][int(r['frame'])]=r
    if late:
        for r in json.loads(Path(sys.argv[2]).read_text())[m.SOURCE]['measured']:
            if r['status']=='motion_candidate' and 39<=r['distance_ref_px']<=62 and abs(r['angle_deg'])<=23 and r['fit_rmse_px']<6:
                events[m.SOURCE].append(r)
    else:
        with (data/'megaball_kick_range_ordinary.csv').open() as f:
            for r in csv.DictReader(f):
                events[r['source']].append(r)
    rows = list(extract(sources,events))
    with (data/('impulse_late.csv' if late else 'impulse_reviewed.csv')).open('w',newline='') as f:
        out=csv.writer(f,lineterminator='\n')
        out.writerow('source scan_frame seconds distance_px ball_n ball_t player_n player_t jump_n jump_t pre_n pre_t'.split())
        out.writerows(rows)
    if not late:
        a=np.array([r[3:] for r in rows])
        groups=np.array([r[0] for r in rows])
        print(np.unique(groups))
        compare(a,groups)
        mask=np.isfinite(a[:,-1])
        compare(a[mask],groups[mask],True)
