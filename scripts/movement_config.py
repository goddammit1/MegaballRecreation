"""Generate self-contained config sections for the prototype and offline lab."""
from pathlib import Path
import json,sys
root=Path(__file__).resolve().parents[1]
params=json.loads((root/'data/megaball_physics_v1.json').read_text())['player_movement']
for fn,indent,prefix in [('prototype/js/config.js','','export '),('lab/physics.js','  ','')]:
    path=root/fn
    begin=indent+'// BEGIN movement_config.py'
    end=indent+'// END movement_config.py'
    src=path.read_text()
    assert src.count(begin)==src.count(end)==1
    lines=[begin,indent+prefix+'const PLAYER_MOVEMENT = {']
    for name,p in params.items():
        lines.append(indent+'  '+name+': '+json.dumps(p['value'])+', // '+p['status'])
    lines.append(indent+'};')
    selector=(root/'scripts/movement_input.js').read_text().splitlines()
    lines.extend(indent+(prefix if i==0 else '')+line for i,line in enumerate(selector))
    lines.append(end)
    new=src[:src.index(begin)]+'\n'.join(lines)+src[src.index(end)+len(end):]
    if '--check' in sys.argv:
        if new!=src:raise SystemExit('Outdated: '+fn)
    else:path.write_text(new)
