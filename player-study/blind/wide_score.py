"""Block bootstrap. Equal weight per outcome, fixed reference thresholds."""
import csv,numpy as np
from expand_sim import here,modes
groups=['video',*modes]
def load(name):
    with open(here/f'wide_{name}.csv')as f:
        rows=list(csv.reader(f))[1:]
    return [np.array([r[1:]for r in rows if r[0]==m],float) for m in groups]
contacts=load('contacts')
launches=load('launches')
def evaluate(scope):
    rng=np.random.default_rng(4137)
    size=2000
    draws=[]
    for blocks in [np.unique(np.r_[contacts[0][:,0],launches[0][:,0]]),np.arange(41000,41096)]:
        counts=rng.multinomial(len(blocks),np.ones(len(blocks))/len(blocks),size)
        draws.append((blocks,np.vstack([np.ones(len(blocks)),counts])))
    scores=[]
    stats=[]
    for k,(a,b) in enumerate(zip(contacts,launches)):
        if scope=='crowd':a=a[a[:,2]==1];b=b[b[:,-1]==1]
        if scope=='approach':a=a[(a[:,3]>=.5)&(a[:,3]<6)]
        stats.append([groups[k],len(a),len(b),np.median(b[:,4]),np.median(a[:,4]),np.median(a[:,5]),np.mean(a[:,6])])
        blocks,w=draws[int(k>0)]
        if k==0:cuts=[np.quantile(x,np.arange(1,10)/10) for x in [b[:,4],a[:,4],a[:,5]]]+[[.5]]
        metrics=[]
        for (arr,col),thresholds in zip([(b,4),(a,4),(a,5),(a,6)],cuts):
            idx=np.searchsorted(blocks,arr[:,0])
            hist=np.zeros((len(blocks),len(thresholds)+1))
            np.add.at(hist,idx,np.column_stack([np.ones(len(arr)),arr[:,col,None]<=thresholds]))
            sums=w@hist
            metrics.append(sums[:,1:]/sums[:,:1])
        if k==0:ref=metrics
        else:scores.append(np.stack([np.abs(x-y).mean(1)for x,y in zip(metrics,ref)],1))
    scores=np.array(scores)
    total=scores.mean(2)
    win=np.bincount(total[:,1:].argmin(0),minlength=4)/size
    print(scope)
    for k,row in enumerate(stats):
        if k:row.extend([*scores[k-1,0],total[k-1,0],win[k-1]])
        print(row[0],np.round(row[1:],3))
        writer.writerow([scope,row[0],*np.round(row[1:],5),*(['']*6 if not k else [])])
with open(here/'wide_summary.csv','w',newline='')as f:
    writer=csv.writer(f,lineterminator='\n')
    writer.writerow('scope mode contacts launches launch3 exit6 recoil near6 error_launch error_exit error_recoil error_near mean_error bootstrap_first'.split())
    for scope in ['all','crowd','approach']:evaluate(scope)
