"""Audit slow contests across entire tapes, including later attacks and corners."""
import sys
impulse="--impulse" in sys.argv
import base64,csv,gzip,json
from pathlib import Path
import numpy as np
from itertools import product

here=Path(__file__).resolve().parent
def longest(a,limit):
    best=(0,0,0)
    for i,j in product(range(1,4),range(4,7)):
        pair=a[:,[i,j]]
        near=(np.linalg.norm(pair-a[:,0:1],axis=2)<63).all(axis=1)
        lo=0
        for hi in np.flatnonzero(near):
            if not hi or not near[hi-1]:lo=hi
            while np.ptp(pair[lo:hi+1],axis=0).max()>limit:lo+=1
            if hi-lo>best[0]:best=(hi-lo,lo,hi)
    return best

if __name__=='__main__':
    src=(here/('Impulse-AB.html' if impulse else 'Pressure-AB.html')).read_text(encoding='utf8')
    clips=json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))

    rows=[]
    for k,clip in enumerate(clips,1):
        for mode,tape in zip(['base','transfer' if impulse else 'drive'],clip['frames']):
            a=np.array([[p[:2]for p in row] for row in tape])/100
            delta=np.linalg.norm(np.diff(a,n=2,axis=0),axis=2)
            near=np.linalg.norm(a[:,1:]-a[:,:1],axis=2)<63
            contested=near[:,:3].any(1)&near[:,3:].any(1)
            sharp=(delta[:,0]>5)&contested[1:-1]
            for limit in [2,6]:
                span,lo,hi=longest(a,limit)
                rows.append([k,mode,limit,round(span/60,2),round(lo/60,2),round(hi/60,2),int(contested.sum()),int(sharp.sum())])
    with open(here/('impulse_audit.csv' if impulse else 'pressure_audit.csv'),'w',newline='') as f:
        w=csv.writer(f,lineterminator='\n')
        w.writerow('episode mode box_px longest_s start_s end_s contested_frames ball_step_changes_gt5'.split())
        w.writerows(rows)
