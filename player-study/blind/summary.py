"""Use the same measurable events across all variants."""
import pandas as pd
p=pd.read_csv('pairs.csv')
x=p.query('paired').dropna(subset=['rebound_50ms'])
ids=set.intersection(*(set(g.id) for _,g in x.groupby(['mode','source'])))
print('Matched',len(ids),'missing',sorted(set(p.query('paired').id)-ids))
print('Reference',pd.read_csv('../recovery.csv').query('id in @ids').rebound_50ms.median())
print(x.query('id in @ids').groupby(['mode','source']).rebound_50ms.median())
print(p.groupby(['mode','source']).dmin.agg(['median','min',lambda x:(x<68).sum()]))
