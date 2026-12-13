"""Same 50 ms displacement window after observed cues or recorded kick actions."""
import base64,csv,gzip,json
from pathlib import Path
import numpy as np
here=Path(__file__).resolve().parent
src=(here/'Impulse-AB.html').read_text(encoding='utf8')
clips=json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))
ref=list(csv.DictReader((here/'kick_windows.csv').open()))
def report(tag,data):
    a=np.asarray(data)
    print(tag,len(a),np.round(np.percentile(a,[25,50,75],axis=0),2))
report('reference',[[float(r[k]) for k in ('ball_travel_50ms','mid_travel_50ms')]for r in ref])
rows=[]
for k,c in enumerate(clips,1):
    assert c['frames'][0][:175]==c['frames'][1][:175]
    for mode,tape in zip(['base','transfer'],c['frames']):
        a=np.array([[p[:2]for p in row] for row in tape])/100
        for t,frame in enumerate(tape[:-3]):
            kicks=[j for j in range(1,7) if frame[j][3] and frame[j][4]==0]
            if not kicks: continue
            d=np.linalg.norm(a[t]-a[t,0],axis=1)
            ids=[j+np.argmin(d[j:j+3]) for j in (1,4)]
            if max(d[ids])>63 or not set(kicks).intersection(ids):continue
            move=a[t+3]-a[t]
            rows.append([k,mode,t,len(kicks),*np.round([np.linalg.norm(move[0]),np.linalg.norm(move[ids].mean(0))],2)])
for mode in ['base','transfer']:
    report(mode,[r[-2:] for r in rows if r[1]==mode])
    report(mode+'-line',[r[-2:] for r in rows if r[1]==mode and r[0] in (1,4) and 175<=r[2]<215])
    report(mode+'-corner',[r[-2:] for r in rows if r[1]==mode and r[0] not in (1,4) and 175<=r[2]<310])
with open(here/'kick_sim.csv','w',newline='') as f:
    w=csv.writer(f,lineterminator='\n');w.writerow('episode mode frame kick_count ball_travel_50ms mid_travel_50ms'.split());w.writerows(rows)
