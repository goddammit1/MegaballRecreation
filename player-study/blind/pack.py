from pathlib import Path
import csv, json
# Symmetry keeps the middle player fixed. Reconstruct the two outer centres.
triples={}
with open('pressure.csv') as f:
    for r in csv.DictReader(f):
        l,h=[float(r[k])*1630/1629.5 for k in ('left_gap','right_gap')]
        frames=triples.setdefault(r['mode'],[[[735,405],[815,405],[895,405]]])
        frames.append([[815-l,405],[815,405],[815+h,405]])
html=Path('viewer.in').read_text().replace('REPLAY_DATA',Path('replay.json').read_text())
Path('Contact-AB.html').write_text(html.replace('TRIPLE_DATA',json.dumps(triples,separators=(',',':'))))
