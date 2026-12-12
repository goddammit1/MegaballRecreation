from pathlib import Path
import matplotlib.pyplot as plt
import csv
root=Path(__file__).resolve().parents[1]
with (root/'data/steps_events.csv').open() as f:
    rows=list(csv.DictReader(f))
fig,axes=plt.subplots(1,2,figsize=(11,4.7))
fig.subplots_adjust(left=.085,right=.97,top=.72,bottom=.18,wspace=.12)
fig.text(.065,.89,'Как момент касания меняет ошибку повтора',size=18,weight='bold',color='#173249')
fig.text(.065,.805,'Strdzh  ·  3:30,033  ·  32 положения сетки времени  ·  расстояние контакта 45,5 px  ·  μ = 0',size=11,color='#415469')
for ax,hz in zip(axes,['60','120']):
    for mode,color,label in [('base','#bd5314','В конце тика'),('crossing','#007273','Внутри тика')]:
        y=[float(r['rmse_px']) for r in rows if r['test']==f'grid_{mode}_45.5' and r['hz']==hz and r['frame']=='12602']
        ax.plot([(i+1)*1000/1920 for i in range(len(y))],y,'o-',ms=3,color=color,label=label)
    ax.set(title=hz+' Гц',ylim=(0,18),xlim=(0,17),xlabel='Сдвиг общей сетки, мс')
    ax.grid(axis='y',color='#dee6e8')
    ax.spines[['right','top']].set_visible(False)
axes[0].set_ylabel('Ошибка траектории, px')
axes[0].legend(loc='upper right',frameon=False)
fig.savefig(root/'docs/contact_steps.png',dpi=150)
