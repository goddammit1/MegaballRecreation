"""Frame audit of two upper-wall sequences. Frame zero at video start."""
from charge_scan import D,frames,luma,match,np,pd,a,rgb,Image,ImageDraw
src='gWQGfvGPWBA'
ball=luma(frames(src,10512,1)[0])[500:531,730:761]
rows=[]
sets=[(9694,9709,1080,296,[9699,9700,9701,9702,9703,9704,9705,9706,9707,9708]),
      (13347,13377,650,290,[13353,13364,13368,13369,13370,13371,13372,13373,13374,13376])]
sheet=Image.new('RGB',(1100,4*192),'#151822')
for n,(start,end,x,y,selected) in enumerate(sets):
    b=a[(a.source==src)&(a.bar=='green')].set_index('frame')[['x','y']].reindex(range(start,end+1)).interpolate(limit_direction='both')
    for f,v in enumerate(frames(src,start,end-start+1),start):
        im=luma(v)
        score,x,y=match(im,ball,x,y,75)
        px,py=round(b.loc[f,'x']),round(b.loc[f,'y'])+39
        u,w=v[2073600:].reshape(2,540,960)
        yy,xx=np.mgrid[py//2-26:py//2+27,px//2-26:px//2+27]
        ann=(abs(np.hypot(xx-px/2,yy-py/2)-20.5)<5)
        ring=((im[yy*2,xx*2]>176)&(u[yy,xx]<62)&(w[yy,xx]>116)&ann).sum()
        line=np.where((im[200:250,:]>195).sum(1)>1000)[0]
        h=(im[::2,790:1120]>195).sum(0)
        cx=790+np.median(np.where(h>270)[0]) if h.max()>270 else np.nan
        rows.append(dict(center_x=cx,frame=f,t=f/25,ball_x=x,ball_y=y,score=round(score,3),px=px,py=py,dist_v1=round(np.hypot(x-px,y-py)*1629.5/1669.5,1),yellow=ring,top=200+np.median(line)))
        if f in selected:
            i=selected.index(f)+10*n
            left=px-62 if f!=13353 else px-108
            top=192 if f==13353 else 212
            crop=rgb(v).crop((left,top,left+220,top+162))
            dx,dy=i%5*220,i//5*192
            sheet.paste(crop,(dx,dy+28))
            ImageDraw.Draw(sheet).text((dx+7,dy+6),f'{f}   {f//1500}:{f/25%60:05.2f}',fill='#ffe966' if ring>=140 else 'white',font_size=15)
df=pd.DataFrame(rows)
df.to_csv(D/'double_wall.csv',index=False)
sheet.save(D.parent/'docs/double_wall.jpg',quality=95)
print(df.drop(columns=['t']).to_string(index=False))
q=df.set_index('frame')
checks=[]
for on,off in [(9704,9707),(13350,13351),(13370,13372),(13374,13376)]:
    assert q.loc[on:off-1,'yellow'].min()>140 and q.loc[off,'yellow']<140
    for radius in [58,62,68]:
        near=q.loc[on:off].query('dist_v1<=@radius')
        checks.append(dict(on=on,off=off,radius=radius,d_on=q.loc[on,'dist_v1'],
            d_last=q.loc[off-1,'dist_v1'],d_off=q.loc[off,'dist_v1'],
            frames_before_off=off-near.index.max() if len(near) else None))
pd.DataFrame(checks).to_csv(D/'double_wall_range.csv',index=False)
