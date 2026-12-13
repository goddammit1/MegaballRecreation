"""Check the offline two-body equations against the JS solver, patched in RAM only."""
import json
import subprocess
import numpy as np
from ball_sensitivity import R,M,out,replay

js = """
const fs = require('node:fs'), vm = require('node:vm');
const source = fs.readFileSync('lab/physics.js','utf8');
const {grid, cases} = JSON.parse(fs.readFileSync(0,'utf8'));
const all = grid.map(([radius,mass])=>{
  const code = source.replace('9.8 / REFERENCE',radius+' / REFERENCE')
                     .replace('PLAYER_INVERSE_MASS = 0.5','PLAYER_INVERSE_MASS = '+1/mass);
  const sandbox={module:{exports:{}}};
  vm.runInNewContext(code,sandbox);
  const s=sandbox.module.exports, W=s.REFERENCE;
  return cases.map(([x,v,y,u])=>{
    const make = (q,w)=>({position:q.map(a=>.5+a/W),velocity:w.map(a=>a/W)});
    const state={ball:make(x,v),contact:{restitution:0},extents:[1,1],rebounds:0};
    const p=make(y,u);
    return Array.from({length:8},()=>{
      for(let j=0;j<2;j++) {
        const target=u[j]/W, diff=p.velocity[j]-target;
        p.position[j]+=target*s.DT-diff*Math.expm1(-16*s.DT)/16;
        p.velocity[j]=target+diff*Math.exp(-16*s.DT);
      }
      s.stepArena(state,[p],0);
      return [state.ball,p].flatMap(b=>b.position.map(a=>(a-.5)*W));
    });
  });
});
console.log(JSON.stringify(all));
"""

if __name__=='__main__':
    rng = np.random.default_rng(42)
    cases = [(rng.uniform([46,-25],[75,25]),rng.uniform([-480,-120],[0,120]),
              np.zeros(2),rng.uniform([0,-180],[220,180])) for _ in range(100)]
    payload = dict(grid=np.column_stack([R,M]).tolist(),cases=np.array(cases).tolist())
    raw = subprocess.check_output(['node','-e',js],cwd=out.parents[1],input=json.dumps(payload),text=True)
    reference = np.array(json.loads(raw)).transpose(1,0,2,3)
    zeros = np.zeros((8,2))
    actual = replay([(0,)*6+c+(zeros,zeros) for c in cases],'drive',coordinates=True)
    print('cases',actual.shape,'max difference',np.max(abs(actual-reference)))
    np.testing.assert_allclose(actual,reference,atol=1e-8,rtol=0)
