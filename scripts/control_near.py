"""Flag nearby sprites by dark contours beyond the scarf and name."""
from control_data import D,pd,np
import subprocess as sp
a=pd.read_csv(D/'control_track.csv',index_col='frame')
cmd=['ffmpeg','-loglevel','error','-threads','4','-ss','46','-i',str(D.parent/'references/video/Yn3ZQafecNY.mp4'),'-frames:v','10320','-vf','scale=960:540:flags=area','-pix_fmt','gray','-f','rawvideo','-']
out=[]
y,x=np.mgrid[-44:45,-44:45]
mask=(np.hypot(x,y)>26)&(np.hypot(x,y)<44)
with sp.Popen(cmd,stdout=sp.PIPE) as p:
    for i in range(2760,13080):
        g=np.frombuffer(p.stdout.read(518400),np.uint8).reshape(540,960)
        if i not in a.index:continue
        r=a.loc[i]
        if not np.isfinite(r.x+r.y): continue
        u,v=round((r.x+r.cx)/2),round((r.y+r.cy)/2)
        patch=g[v-44:v+45,u-44:u+45]
        if patch.shape==mask.shape:out.append((i,((patch<94)&mask).sum()))
pd.DataFrame(out,columns=['frame','near']).to_csv(D/'control_near.csv',index=False)
