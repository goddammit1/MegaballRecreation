"""Measure sweeps using temporary copies, leaving the lab solver unchanged."""
import csv
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
src = (root / 'lab/physics.js').read_text(encoding='utf-8')
marker = 'const MAX_PASSES = 4;'
assert src.count(marker) == 1
rows = []
with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp)
    (path/'lab').mkdir()
    (path/'scripts').mkdir()
    test = path/'scripts/check_wall.cjs'
    shutil.copyfile(root/'scripts/check_wall.cjs', test)
    for count in range(1, 5):
        (path/'lab/physics.js').write_text(src.replace(marker, f'const MAX_PASSES = {count};'),encoding='utf-8')
        result = path/'metrics.json'
        subprocess.run(['node', str(test)], check=True, env=dict(os.environ,RESULTS=str(result),
                       EXPECT_ONE_PASS_FAILURES=str(int(count==1))))
        data = json.loads(result.read_text())
        rows.extend(dict(passes=count,**r) for r in data['corners'])

for filename, records in [('wall_corners',rows),('wall_offsets',data['offsets'])]:
    with (root/f'data/{filename}.csv').open('w',newline='',encoding='utf-8') as f:
        writer=csv.DictWriter(f, fieldnames=records[0],lineterminator='\n')
        writer.writeheader()
        writer.writerows(records)
