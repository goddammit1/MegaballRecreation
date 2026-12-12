"""Measure the yellow outline independently of the two HUD bars."""
from charge_scan import D,frames,luma,np,pd,ThreadPoolExecutor
from scipy.signal import fftconvolve
yy,xx=np.mgrid[-26:27,-26:27]
kernel=(abs(np.hypot(xx,yy)-20.5)<3.2).astype(float)
def read(z):
    x,y=z.px//2,z.py//2
    row=dict(source=z.source,end=z.end,kind=z.kind)
    for i,f in enumerate(frames(z.source,z.end-2,11)):
        u,v=f[2073600:].reshape(2,540,960)
        mask=(luma(f)[::2,::2]>176)&(u<62)&(v>116)
        r=16 if i==0 else 8
        m=fftconvolve(mask[y-r-26:y+r+27,x-r-26:x+r+27],kernel,mode='valid')
        j,k=np.unravel_index(m.argmax(),m.shape)
        if m.max()>140:x,y=x+k-r,y+j-r
        row['ring'+str(i-2)]=round(m.max())
    return row
if __name__=='__main__':
    a=pd.concat([pd.read_csv(D/f'kick_{kind}_tracks.csv').query('dt==0') for kind in ['charge','short']])
    with ThreadPoolExecutor(4) as pool:
        pd.DataFrame(pool.map(read,a.itertuples())).to_csv(D/'kick_ring.csv',index=False)
