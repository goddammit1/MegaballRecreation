"""Diagnostic local slopes and crops for manual review of mixed.csv."""
from charge_scan import D,frames,np,pd,rgb,Image,ImageDraw
d=pd.read_csv(D/'mixed.csv').set_index('frame')
checks=[]
for i,f in [(3269,3272),(3935,3942),(5311,5318),(5427,5433)]:
    z=d.loc[i]
    n=np.array([z.x-z.px,z.y-z.py])
    n=n/np.linalg.norm(n)
    def slope(lo,hi,player=False):
        g=d.loc[lo:hi]
        p=g[['px','py'] if player else ['x','y']].values-g[['cx','cy']].values
        return np.polyfit((g.index.values-i)/25,p/1669.5,1)[0]
    for h in (3,4,5):
        for stop in (f-1,f):
            v=slope(i-h,i)
            vp=slope(i-h,i,True)
            w=slope(i,stop)
            checks.append(dict(frame=i,h=h,stop=stop,pre_x=v[0],pre_y=v[1],post_x=w[0],post_y=w[1],
              change=np.linalg.norm(w-v),passive=1.30/1.5*max(0,(vp-v)@n),relative=np.linalg.norm(vp-v)))
c=pd.DataFrame(checks)
c.to_csv(D/'mixed_slopes.csv',index=False,float_format='%.5f')
print(c.groupby('frame')[['change','passive','relative']].agg(['min','max']))
groups=[[3238,3239,3240,3241,3242],[3268,3269,3270,3271,3272],[3933,3934,3935,3936,3938],
        [5279,5304,5311,5312,5316],[5338,5341,5343,5344,5347],[5354,5355,5356,5358,5359],
        [5368,5369,5370,5371,5372],[5373,5374,5375,5376,5377],[5384,5385,5386,5390,5400],
        [5422,5427,5428,5429,5430]]
for name,items in [('early',groups[:3]),('sequence',groups[3:])]:
    sheet=Image.new('RGB',(1100,len(items)*210),'#171f2c')
    for j,ids in enumerate(items):
        buf=frames('gWQGfvGPWBA',ids[0],ids[-1]-ids[0]+1)
        for k,f in enumerate(ids):
            z=d.loc[f]
            x,y=int(z.px),int(z.py)
            if np.isfinite(z.x):
                x+=int((z.x-x)*.42)
                y+=int((z.y-y)*.42)
            crop=rgb(buf[f-ids[0]]).crop((x-109,y-89,x+109,y+89))
            dx,dy=k*220,j*210
            sheet.paste(crop,(dx,dy+29))
            ImageDraw.Draw(sheet).text((dx+7,dy+5),f'{f}   {f//1500}:{f/25%60:05.2f}',font_size=16,fill='#ffdd52' if z.arc>=5 else 'white')
    sheet.save(D.parent/f'docs/mixed_{name}.jpg',quality=95)
