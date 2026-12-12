from pov_rates import *
import matplotlib.pyplot as plt
a=pd.read_csv(D/'pov_bars.csv')
g=pd.read_csv(D/'pov_motion.csv')
t=pd.read_csv(D/'pov_long_hold.csv')
fig,axes=plt.subplots(2,2,figsize=(13,7.8),layout='constrained')
blue,red,green='#195781','#c23c36','#217853'
fig.suptitle('Эль Манжо   /   Спринт и заряд удара',fontsize=17,weight='bold')
for ax,mode,title,c in zip(axes[0],['drain','recover'],['Расход запаса','Восстановление'],[blue,green]):
    for i,k in enumerate('ABC'):
        data=g[(g.group==k)&(g['mode']==mode)].full_s
        q=data.quantile([.25,.5,.75]).values
        ax.plot([q[0],q[2]],[i,i],lw=6,color=c,solid_capstyle='round',alpha=.5)
        ax.scatter(q[1],i,color=c,s=70)
        ax.text(q[2]+.07,i,f'{q[1]:.2f} с   (n={len(data)})',va='center')
    ax.set(title=title,xlabel='Время на 100% шкалы, медиана и средние 50% отрезков',
           yticks=[0,1,2],yticklabels=['A · выпуск 1','B · выпуск 1','C · выпуск 2'],xlim=(.8,4.35),ylim=(2.6,-.6))
ax=axes[1,0]
s=a.query("source=='gWQGfvGPWBA' and 4196<=frame<=4251")
for bar,c,name in [('red',red,'Заряд'),('green',green,'Спринт')]:
    b=s[s.bar==bar]
    ax.scatter((b.frame-4199)/25,2*b.px,color=c,s=21,label=name)
ax.set(title='2:47,960 · обе шкалы растут одновременно',xlabel='Секунды от появления кольца',ylabel='Видимое заполнение, %',ylim=(-3,108))
ax.legend(frameon=False,loc='lower right')
ax=axes[1,1]
b=t.query('10529<=frame<=10584')
ax.axvspan(0,44/25,color=red,alpha=.12,label='Красная шкала заполнена')
ax.plot((b.frame-10533)/25,b.separation*1629.5/1669.5,'o-',color=blue,ms=3,label='Расстояние')
ax.axhline(62,color='#455665',ls='--',label='Радиус v1')
ax.set(title='7:01,320 · мяч остаётся рядом после зарядки',xlabel='Секунды от полного заряда',ylabel='Между центрами, px v1',ylim=(35,180))
ax.legend(frameon=False,loc='upper left')
for ax in axes.ravel():
    ax.spines[['top','right']].set_visible(False)
    ax.grid(alpha=.14)
    ax.set_axisbelow(True)
fig.savefig(D.parent/'docs/pov_gauges.png',dpi=150)
