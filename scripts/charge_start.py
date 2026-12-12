"""Look for holds starting with the ball already in reach."""
from charge_scan import r,a,D,frames,luma,match,ThreadPoolExecutor,np,pd
ball=luma(frames('gWQGfvGPWBA',10512,1)[0])[500:531,730:761]
def onset(z):
    rows=[]
    f=int(z.onset)
    hud=a[(a.source==z.source)&a.frame.between(f-1,f+6)]
    for i,buf in enumerate(frames(z.source,f-1,8),-1):
        g=hud[hud.frame==f+i].sort_values('bar')
        if not len(g):continue
        row=g.iloc[0]
        x,y=row.x,row.y+(44 if row.bar=='red' else 39)
        score,u,v=match(luma(buf),ball,x,y,98)
        rows.append(dict(group=z.group,end=z.last,frame=f+i,dt=i,x=u,y=v,px=x,py=y,score=score,dist=np.hypot(u-x,v-y)*1629.5/1669.5,ring=row.ring))
    return rows
with ThreadPoolExecutor(4) as pool:
    b=pd.DataFrame(sum(pool.map(onset,r.dropna(subset=['onset']).itertuples()),[]))
b.to_csv(D/'kick_start.csv',index=False)
print(b[b.score>.8].pivot(index='end',columns='dt',values='dist').round().dropna(subset=[0]).query('index>0').to_string())
