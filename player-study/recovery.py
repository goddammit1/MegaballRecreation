"""Descriptive velocities projected on a fixed axis through the minimum."""
import json
import numpy as np
import pandas as pd

tracks = json.load(open('traces.json'))
rows = []
for event in pd.read_csv('events.csv').itertuples():
    if (event.type, event.context, event.pitch) != ('pair', 'clear', 'interior'):
        continue
    if event.split not in ('train', 'val'):
        continue
    points = {p[0]: np.array(p[2:4]) for p in tracks[event.id]
              if p[4] >= 75 and min(p[5:7]) >= 100}
    n = event.minimum
    if not all(i in points for i in range(n-3, n+4)):
        continue
    normal = points[n] / np.linalg.norm(points[n])
    basis = np.stack([normal, normal[::-1]*[-1,1]])
    v = np.diff([points[i] for i in range(n-3, n+4)], axis=0) @ basis.T * 60
    rows.append([event.id,n,event.dmin,(event.last-event.first)*1000/60,
                 np.linalg.norm(points[n+3])-np.linalg.norm(points[n]),
                 *v[:3].mean(axis=0),*v[3:].mean(axis=0),max(abs(np.diff(v[:,0])))])
data = pd.DataFrame(rows,columns='id frame minimum_px span_ms rebound_50ms vn_in vt_in vn_out vt_out max_step_dvn'.split())
data.round(3).to_csv('recovery.csv',index=False)
print(len(data),data.abs().median(),data.median())
