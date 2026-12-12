from pathlib import Path
import numpy as np
import matplotlib.pyplot as plt

root=Path(__file__).resolve().parents[1]
a=np.genfromtxt(root/'data/friction_profiles.csv',names=True,delimiter=',')
fig,axes=plt.subplots(1,2,figsize=(12,5))
fig.subplots_adjust(left=.07,right=.98,top=.75,bottom=.18,wspace=.22)
fig.text(.07,.9,'Как трение меняет ошибку повтора',fontsize=20,weight='bold',color='#132d42')
fig.text(.07,.825,'Меньше — точнее. Каждое событие имеет одинаковый вес внутри своей выборки.',fontsize=11,color='#42586b')
for ax,title,lines in zip(axes,['24 боковых отскока  ·  вдоль борта','Контакты с игроком  ·  в плоскости поля'],
 [[('wall_sides24','Без дополнительной потери'),('wall_sides24_098','С множителем 0,98')],
  [('f3378','Ведение ingannamorte, 120 Гц'),('player_fast','7 быстрых касаний, 120 Гц'),('player_fast_60','7 быстрых касаний, 60 Гц')]]):
    for (col,label),color,ls in zip(lines,['#006f75','#cd5919','#4857ac'],['-','--',':']):
        ax.plot(a['mu'],a[col],label=label,color=color,ls=ls,lw=2.3)
    ax.set_title(title,loc='left',size=12,pad=10)
    ax.set(xlim=(0,.5),ylim=(0,33 if ax==axes[0] else 21),xlabel='Коэффициент μ',ylabel='RMSE, px')
    ax.grid(axis='y',color='#d9e2e8')
    ax.spines[['top','right']].set_visible(False)
    ax.legend(loc='upper left',fontsize=9,frameon=False)
fig.savefig(root/'docs/friction.png',dpi=150)
