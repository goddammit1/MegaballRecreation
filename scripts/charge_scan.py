"""Follow the ball around HUD transitions, without using outgoing speed for selection."""
from pov_charge_track import match,D,sp,np,pd
from pathlib import Path
from PIL import Image,ImageDraw
from concurrent.futures import ThreadPoolExecutor
import sys
a=pd.read_csv(D/'pov_bars.csv')
r=pd.read_csv(D/'pov_charge.csv')
def frames(src,start,n):
    buf=sp.check_output(['ffmpeg','-loglevel','error','-threads','2','-ss',str(start/25),'-i',str(D.parent/f'references/video/{src}.mp4'),'-frames:v',str(n),'-pix_fmt','yuv420p','-f','rawvideo','-'])
    return np.frombuffer(buf,np.uint8).reshape(-1,3110400)
def luma(x):return x[:2073600].reshape(1080,1920)
def rgb(x):
    y=luma(x)
    u,v=x[2073600:].reshape(2,540,960).repeat(2,1).repeat(2,2)
    return Image.fromarray(np.stack([y,u,v],axis=2),'YCbCr').convert('RGB')
def screen(src):
    g=a[(a.source==src)&(a.bar=='green')].sort_values('frame')
    f=g.frame.values
    on=g.ring.values>=185
    for i in np.flatnonzero(on[:-1]&~on[1:]):
        j=i
        while j>0 and on[j-1]:j-=1
        if not j or f[i+1]-f[j-1]>9 or f[i]-f[j]>5 or g.ring.values[i+1]>95 or g.ring.values[j-1]>95:continue
        if ((r.source==src)&(r['first']<=f[i]+2)&(r['last']>=f[j]-2)).any():continue
        yield src,f[i],f[j],'short',0
def analyze(item):
    src,f,start,kind,peak=item
    row=a[(a.source==src)&(a.frame==f)&(a.bar==('red' if kind=='charge' else 'green'))].iloc[0]
    x,y=int(row.x),int(row.y)+(44 if kind=='charge' else 39)
    if kind=='short':
        s,bx,by=match(luma(frames(src,f,1)[0]),ball,x,y,93)
        if s<.54 or np.hypot(bx-x,by-y)>92:return []
    buf=frames(src,f-10,32)
    rows=[]
    for direction in (1,-1):
        bx,by=x,y
        for dt in (range(0,22) if direction>0 else range(-1,-11,-1)):
            im=buf[dt+10];p=luma(im)
            score,u,v=match(p,ball,bx,by,115 if dt in [0,-1] else 76)
            if score>.52:bx,by=u,v
            h=(p[:,::3]>195).sum(1)
            line=np.where(h>380)[0]
            cy=np.median(line[line<240])+415.25 if np.any(line<240) else (np.median(line[line>800])-415.25 if np.any(line>800) else np.nan)
            h=(p[::2,790:1120]>195).sum(0)
            cx=790+np.median(np.where(h>270)[0]) if h.max()>270 else np.nan
            rows.append(dict(source=src,end=f,start=start,kind=kind,peak=peak,dt=dt,x=u,y=v,score=score,cx=cx,cy=cy,px=x,py=y))
    strip=Image.new('RGB',(640,144))
    for j,d in enumerate([-3,0,3,7,12]):
        patch=rgb(buf[d+10]).crop((x-160,y-180,x+160,y+180)).resize((128,144))
        ImageDraw.Draw(patch).text((1,1),str(f+d),fill='white',stroke_width=1,stroke_fill='black')
        strip.paste(patch,(128*j,0))
    strip.save(out/f'{src[:2]}-{f}.jpg',quality=93)
    return rows
if __name__=='__main__':
    out=Path('/tmp/charge_strips');out.mkdir(exist_ok=True)
    ball=luma(frames('gWQGfvGPWBA',10512,1)[0])[500:531,730:761]
    mode=sys.argv[1]
    if mode=='charge':items=[(z.source,z.last,z.first,mode,z.peak) for z in r.itertuples()]
    else:items=[v for src in a.source.unique() for v in screen(src)]
    print(len(items),flush=True)
    rows=[]
    with ThreadPoolExecutor(4) as pool:
        for i,z in enumerate(pool.map(analyze,items)):
            rows+=z
            if (i%20==0 or i==len(items)-1) and rows:
                pd.DataFrame(rows).sort_values(['source','end','dt']).to_csv(D/f'kick_{mode}_tracks.csv',index=False)
                print(i,len(rows)//32,flush=True)
