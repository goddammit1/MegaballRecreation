from active_kick import D,np,pd
import matplotlib.pyplot as plt
m=pd.read_csv(D/'active_models.csv').query("sample=='all'").set_index('model')
t=pd.read_csv(D/'active_transfer.csv')
s=pd.read_csv(D/'active_limit.csv').query("frame==8982 and window=='all' and clock=='estimated_time_s' and cap>=.4 and cap<=.5")
blue='#165b83';orange='#be5429'
fig,axs=plt.subplots(1,3,figsize=(14,4.4),layout='constrained')
ax=axs[0]
values=m.loc[['add','reset_n','reset_t','reset'],'rmse']
bars=ax.barh(['Сложение','Сброс нормали','Сброс касательной','Полный сброс'],values,color=[blue]+['#9bacb9']*3)
ax.invert_yaxis()
ax.bar_label(bars,fmt='%.3f',padding=3)
ax.set(xlim=(0,.145),xlabel='RMSE скорости, поля/с',title='33 удара из трёх записей')
ax=axs[1]
for subset,c,label in [('all',blue,'Все 33'),('pre',orange,'Игрок до удара, 30')]:
    a=t[t['sample']==subset]
    ax.plot(a.beta,a.rmse,'o-',color=c,label=label)
ax.set(title='Передача скорости игрока',xlabel='Доля скорости игрока',ylabel='RMSE скорости, поля/с')
ax.legend(frameon=False)
ax=axs[2]
for k,c in [(1.2,'#9bacb9'),(1.33,blue),(1.45,orange)]:
    a=s[s.k==k]
    ax.plot(a.cap,a.rmse,'o-',color=c,label=f'k = {k}')
ax.set(xlabel='Предел скорости, поля/с',ylabel='RMSE координат, px',title='Akashi · 2:29,700 · 30 кадров')
ax.legend(frameon=False)
for ax in axs:
    ax.spines[['top','right']].set_visible(False)
    ax.grid(alpha=.15)
    ax.set_axisbelow(True)
fig.savefig(D.parent/'docs/active_kick.png',dpi=150)
