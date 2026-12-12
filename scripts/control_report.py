"""Summarize independent windows and check decoder against a synthetic run."""
from control_decode import *
import matplotlib.pyplot as plt

def check():
    t=np.arange(27)
    for m in range(17):
        v=0j
        z=[0j]
        for _ in t[1:]:
            g=0 if m==0 else (.108 if m<=8 else .154)*W/60*np.exp(1j*(m-1)*np.pi/4)
            v=g+(v-g)*np.exp(-(16 if m else 10)/60)
            z.append(z[-1]+v)
        train=(t<10)|(t>15)
        z=np.array(z)
        q,path=decode(t,z,train)
        z[~train]=1e6
        q2,path2=decode(t,z,train)
        assert np.allclose(q,q2) and path==path2
        assert np.max(abs(q[train]-z[train]))<1
if __name__=='__main__':
    check()
    a=pd.read_csv(D/'control_validation.csv')
    anchors=pd.read_csv(D/'megaball_akashi_response_samples.csv').frame_0_based
    independent=a[~a.apply(lambda r:anchors.between(r['first'],r['last']).any(),axis=1)]
    rows=[]
    for label,table in [('all',a),('nonoverlap',independent)]:
        for (model,test),g in table.groupby(['model','test']):
            rows.append(dict(sample=label,model=model,test=test,n=len(g),median=g.rmse.median(),below1=(g.rmse<=1).sum(),
                             **{col:np.sqrt((g[col]**2).mean()) for col in ['rmse','interp','linear']}))
    res=pd.DataFrame(rows)
    print(res.round(3).to_string(index=False))
    res.to_csv(D/'control_summary.csv',index=False)
    s=pd.read_csv(D/'control_steady.csv')
    e=pd.read_csv(D/'control_events.csv').merge(pd.read_csv(D/'control_turns.csv'),on='frame')
    fig,ax=plt.subplots(1,3,figsize=(14,4.4),layout='constrained')
    fig.suptitle('Akashi   /   Свободное движение на записи рефери',fontsize=16,weight='bold')
    blue,orange='#156387','#c55823'
    x=((s.angle+22.5)%45)-22.5
    ax[0].hist(x,bins=np.linspace(-22.5,22.5,16),color=blue,rwidth=.9)
    ax[0].set(title='107 прямых отрезков',xlabel='Отклонение от сетки 45°, градусы',ylabel='Число отрезков')
    e=e.sort_values('dip')
    ax[1].bar(np.arange(len(e)),e.dip,color=np.where(e.coast<e.diagonal,orange,blue))
    ax[1].axhline(2**-.5,color='#303030',ls='--')
    ax[1].set(xticks=np.arange(len(e)),xticklabels=e.frame.astype(str),title='Повороты около 90°',ylabel='Минимум / входная скорость',xlabel='Опорный кадр')
    ax[1].tick_params(axis='x',rotation=50)
    ax[1].text(.03,.93,'Пауза',transform=ax[1].transAxes,color=orange)
    ax[1].text(.26,.93,'Диагональ',transform=ax[1].transAxes,color=blue)
    g=res.query("sample=='nonoverlap' and model=='base'").sort_values('test',ascending=False)
    for delta,key,col,label in [(-.18,'rmse',blue,'17 режимов'),(.18,'interp',orange,'Интерполяция')]:
        bars=ax[2].bar(np.arange(2)+delta,g[key],.35,color=col,label=label)
        ax[2].bar_label(bars,fmt='%.2f',padding=3)
    ax[2].set(xticks=[0,1],xticklabels=['По одному','Блок 100 мс'],title='122 окна вне калибровки',ylabel='RMSE по скрытым кадрам, px',ylim=(0,2.1))
    ax[2].legend(frameon=False)
    for axis in ax:
        axis.spines[['top','right']].set_visible(False)
        axis.grid(axis='y',alpha=.15)
        axis.set_axisbelow(True)
    fig.savefig(D.parent/'docs/control.png',dpi=150)
