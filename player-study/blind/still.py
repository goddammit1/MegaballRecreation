"""Measure the longest interval where the ball and both challengers stay within 2 px per axis."""
import base64,gzip,json
from pathlib import Path
import numpy as np

src=Path(__file__).with_name('Wall-AB.html').read_text(encoding='utf8')
clips=json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))
for c,t in zip(clips,[137,250,191,250],strict=True):
    for tape in c['frames']:
        f=np.array([[p[:2] for p in row] for row in tape])/100
        ids=[np.argmin(np.linalg.norm(f[t,lo:lo+3]-f[t,0],axis=1))+lo for lo in (1,4)]
        a=f[t:t+150,[0,*ids]]
        longest=0
        for i in range(len(a)):
            for j in range(i+1,len(a)):
                if np.ptp(a[i:j+1],axis=0).max()>2:break
                longest=max(longest,j-i)
        print(c['kind'],longest,'ticks',round(longest/60,3),'seconds')
