"""Follow the ball and the local avatar around the long hold in episode two."""
import subprocess as sp
from pathlib import Path
import numpy as np,pandas as pd
from scipy.signal import fftconvolve
from scipy.ndimage import uniform_filter
D=Path(__file__).resolve().parents[1]/'data'
def match(a,t,x,y,r):
    n=len(t)//2
    x,y=round(x),round(y)
    i,j=max(0,x-r-n),max(0,y-r-n)
    p=a[j:y+r+n+1,i:x+r+n+1].astype(float)
    kernel=(t-t.mean())/(t.std()*t.size)
    score=fftconvolve(p,kernel[::-1,::-1],mode='valid')/np.sqrt(np.maximum(1,uniform_filter(p*p,len(t))-uniform_filter(p,len(t))**2))[n:-n,n:-n]
    v,u=np.unravel_index(score.argmax(),score.shape)
    return score[v,u],i+n+u,j+n+v
def center(frame):
    h=(frame>210).sum(1)
    line=np.where(h>1000)[0]
    return np.mean(line[line<220])+415.25 if np.any(line<220) else np.mean(line[line>800])-415.25
def main():
    start=10500
    raw=sp.check_output(['ffmpeg','-loglevel','error','-ss',str(start/25),'-i',str(D.parent/'references/video/gWQGfvGPWBA.mp4'),'-frames:v','100','-pix_fmt','gray','-f','rawvideo','-'])
    frames=np.frombuffer(raw,np.uint8).reshape(-1,1080,1920)
    ball=frames[12,500:531,730:761]
    head=frames[26+12,531:578,693:740]
    x,y=745,515;px,py=689,599
    out=[]
    bars=pd.read_csv(D/'pov_bars.csv').query("source=='gWQGfvGPWBA' and bar=='red'").set_index('frame')
    for f,a in enumerate(frames[12:],10512):
        score,bx,by=match(a,ball,x,y,55)
        if score>.52:x,y=bx,by
        if f in bars.index:px,py=bars.loc[f,"x"],bars.loc[f,"y"]+43
        ps,px,py=max(match(a,t,px,py,22) for t in (head,head[:,::-1]))
        out.append(dict(frame=f,ball_x=bx,ball_y=by,ball_score=score,player_x=px,player_y=py,
                        player_score=ps,separation=np.hypot(bx-px,by-py),field_y=center(a)))
    pd.DataFrame(out).to_csv(D/'pov_long_hold.csv',index=False)
if __name__=='__main__':main()
