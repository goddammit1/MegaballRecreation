import pandas as pd,numpy as np,json
s=pd.read_json('squeeze.json')
m=pd.read_csv('mirror.csv')
assert len(m)==44 and m[['mirrorX','mirrorY','rot180','swap']].abs().max().max()<1e-8
rms=lambda v: np.sqrt(np.mean(v**2))
assert np.allclose([rms(m.plus),rms(m.minus)],[27.82,37.27],atol=.01)
assert not set([36093,36524,38031,38269,39057,39380]).intersection(map(int,json.load(open('tracks.json'))))
a=s[s.group=='test']
assert len(a)==40 and len(set(a.frame))==10
assert np.allclose([rms(a[a.tag==j].rmse) for j in ('v1','soft','fine','r48')],[28.75,34.98,34.98,35.19],atol=.01)
for suf,m1,m2 in [('',16.38,16.69),('48',16.52,17.33)]:
 x=pd.read_csv('glide'+suf+'.csv');x=x[x.group=='main']
 assert len(x)==10 and np.allclose([rms(x.hard),rms(x.soft)],[11.72,m1],atol=.01)
 z=pd.read_csv('passive'+suf+'.csv')
 assert len(z)==12 and np.allclose([rms(z['0']),rms(z['16'])],[9.10,m2],atol=.01)
print('OK')
