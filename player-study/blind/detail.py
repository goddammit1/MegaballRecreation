from pathlib import Path
import csv, json
from pass_test import passes
# Symmetry keeps the middle player fixed. Reconstruct the two outer centres.
triples={}
with open('pressure.csv') as f:
    for r in csv.DictReader(f):
        l,h=[float(r[k])*1630/1629.5 for k in ('left_gap','right_gap')]
        frames=triples.setdefault(r['mode'],[[[735,405],[815,405],[895,405]]])
        frames.append([[815-l,405],[815,405],[815+h,405]])
html=Path('detail.in').read_text(encoding='utf8').replace('PASS_DATA',json.dumps(passes(),separators=(',',':'))).replace('REPLAY_DATA',Path('replay.json').read_text())
Path('Detail.html').write_text(html.replace('TRIPLE_DATA',json.dumps(triples,separators=(',',':'))),encoding='utf8')
