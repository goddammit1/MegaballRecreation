"""Audit local actions without filtering on HUD. Fixed seeds on wide shots."""
from charge_scan import D,frames,luma,match,np,pd,a,rgb,Image,ImageDraw
src='gWQGfvGPWBA'
ball=luma(frames(src,10512,1)[0])[500:531,730:761]
head=luma(frames(src,10538,1)[0])[531:578,693:740]
heads=[head,luma(frames(src,3900,1)[0])[559:606,1669:1716],luma(frames(src,5279,1)[0])[507:554,556:603]]
rows=[]
sets=[(3200,3290,615,670,579,650),(3900,3960,1610,410,1692,582),(5275,5440,573,494,595,538)]
red=a[(a.source==src)&(a.bar=='red')].set_index('frame')
for start,end,x,y,px,py in sets:
 for first in range(start,end+1,40):
    for f,v in enumerate(frames(src,first,min(40,end-first+1)),first):
        im=luma(v)
        score,bx,by=match(im,ball,x,y,140 if f==start else 78)
        if score>.52:x,y=bx,by
        if f==5338:px,py=231,409  # simultaneous scene jump after 5337
        ps,px,py=max(match(im,t,px,py,64 if f==start else 20) for head in heads for t in (head,head[:,::-1]))
        u,w=v[2073600:].reshape(2,540,960)
        yy,xx=np.mgrid[py//2-26:py//2+27,px//2-26:px//2+27]
        ann=(abs(np.hypot(xx-px/2,yy-py/2)-20.5)<5)
        yellow=(im[yy*2,xx*2]>176)&(u[yy,xx]<62)&(w[yy,xx]>116)&ann
        sectors=np.histogram(np.arctan2(yy-py/2,xx-px/2)[yellow],8,(-np.pi,np.pi))[0]
        h=(im[:,::3]>195).sum(1)
        line=np.where(h>380)[0]
        cy=np.median(line[line<240])+415.25 if np.any(line<240) else (np.median(line[line>800])-415.25 if np.any(line>800) else np.nan)
        h=(im[::2,790:1120]>195).sum(0)
        cx=790+np.median(np.where(h>270)[0]) if h.max()>270 else np.nan
        rows.append(dict(frame=f,x=bx,y=by,s=round(score,2),px=px,py=py,p=round(ps,2),dist=round(np.hypot(bx-px,by-py)*1629.5/1669.5),ring=yellow.sum(),arc=sum(sectors>=12),red=red.loc[f,'px'] if f in red.index else 0,cx=cx,cy=cy))
df=pd.DataFrame(rows)
df.loc[df.s<.52,["x","y","dist"]]=np.nan
df.to_csv(D/'mixed.csv',index=False)
