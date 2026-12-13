"""Simulate the centre pass in isolated copies of the prototype."""
from pathlib import Path
from baseline import copy_engine
import json
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]

def passes():
    result = {}
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        copy_engine(work)
        source = (work/'lab/physics.js').read_text(encoding='utf8')
        for mode, mass, bounce in [('original', '0.5', '0.30'), ('light', '0.05', '0')]:
            code = source
            for key, old, new in [('PLAYER_INVERSE_MASS','0.5',mass), ('CONTACT_RESTITUTION','0.30',bounce)]:
                token = f'const {key} = {old};'
                assert code.count(token) == 1
                code = code.replace(token, f'const {key} = {new};')
            (work/'lab/physics.js').write_text(code, encoding='utf8')
            result[mode] = json.loads(subprocess.check_output(['node','--input-type=module','-e',"""
import {createArena} from './prototype/js/arena.js';
import {PLAYER_MOVEMENT, PLAYER_RADIUS} from './prototype/js/config.js';
const players=[762,990].map((x,i)=>({x,y:405,vx:0,vy:0,team:i?'red':'blue',
    r:PLAYER_RADIUS,sprintTrail:[],...PLAYER_MOVEMENT}));
const arena=createArena(players);
const frames=[];
for(let k=0;k<=105;k++){
  if(k) arena.step([k===14?{action:'kick'}:{},{}]);
  frames.push([...players,arena.ball].map(p=>[+p.x.toFixed(5),+p.y.toFixed(5)]));
}
console.log(JSON.stringify(frames));
"""],cwd=work))
    a,b=result.values()
    assert a[:32] == b[:32] and a[30][2][0] > 937
    assert all(v[31][1][0] == 990 < v[32][1][0] for v in (a,b))
    assert 0 < max(f[1][0]-990 for f in b) < 3 < max(f[1][0]-990 for f in a)
    return result
