"""Estimate cadence using image differences away from Akashi."""
import numpy as np
import pandas as pd
from pathlib import Path
import subprocess as sp
root=Path(__file__).resolve().parents[1]
a=pd.read_csv(root/'data/control_track.csv').set_index('frame')
cmd=['ffmpeg','-loglevel','error','-threads','4','-ss','46','-i',str(root/'references/video/Yn3ZQafecNY.mp4'),'-frames:v','10320','-vf','scale=480:270:flags=area','-pix_fmt','gray','-f','rawvideo','-']
out=[]
with sp.Popen(cmd,stdout=sp.PIPE) as p:
    prev=None
    for i in range(2760,13080):
        g=np.frombuffer(p.stdout.read(129600),np.uint8).reshape(270,480).astype(np.int16)
        if prev is not None:
            d=abs(g-prev)
            if i in a.index:
                r=a.loc[i]
                if np.isfinite(r.x+r.y):
                    x,y=round((r.x+r.cx)/4),round((r.y+r.cy)/4)
                    d[max(0,y-24):y+24,max(0,x-24):x+24]=0
            d=d[15:238,35:445]
            out.append((i,np.maximum(0,d-8).sum(),(d>30).sum()))
        prev=g
        if i%1200==0 or i==13079:
            pd.DataFrame(out,columns=['frame','change','area']).to_csv(root/'data/control_clock.csv',index=False)
