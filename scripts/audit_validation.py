"""Lock estimates from the three reviewed sets and score late referee candidates."""
import numpy as np
from pathlib import Path
data=Path(__file__).resolve().parents[1]/'data'
def load(key):
    a=np.genfromtxt(data/f'impulse_{key}.csv',delimiter=',',skip_header=1)
    d,b,t,u,w,y,z=a[:,3:10].T
    approach=np.maximum(u-b,0)
    n=np.c_[np.ones(len(d)),np.zeros(len(d))]
    return np.c_[y,z],n,[np.c_[u,w],n*approach[:,None],np.c_[b,t]],n*((d<=45.5)*approach*1.3/1.5)[:,None]
train,base,inputs,_=load('reviewed')
test,n,new,passive=load('late')
def score(name,prediction):
    error=np.linalg.norm(prediction-test,axis=1)
    print(name,len(error),round(np.mean(error**2)**.5,5),round(np.median(error),5))
score('fixed',.334*n)
score('mean',train[:,0].mean()*n)
score('passive first',.334*n+passive)
for name,a,b in zip(['transfer','closing','incoming'],inputs,new):
    beta=np.linalg.lstsq(np.c_[base.ravel(),a.ravel()],train.ravel(),rcond=None)[0]
    score(name,n*beta[0]+b*beta[1])
score('reset',n*(train+inputs[2])[:,0].mean()-new[2])
print('near and closing',sum(passive[:,0]>0))
