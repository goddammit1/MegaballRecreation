"""Remove one change at a time in disposable copies. Measure the first 150 ticks."""
import tempfile,json,csv,subprocess
from pathlib import Path
import numpy as np
import pack
from audit import longest
rows=[]
with tempfile.TemporaryDirectory() as d:
    work=Path(d)
    cases=[c for c in pack.impulse_clips if c[0] not in (522,526)]
    pack.simulate(work,cases,True)
    solver=work/'lab/physics.js'
    arena=work/'prototype/js/arena.js'
    src=solver.read_text(encoding='utf8')
    js=arena.read_text(encoding='utf8')
    for tag in ['full','no_gap','instant','no_recoil','no_reflection','gap_only']:
        a,b=src,js
        if tag=='no_gap':a=a.replace(' * 1.6 / REFERENCE',' * 0 / REFERENCE')
        if tag in ('no_reflection','gap_only'):a=a.replace('if (state.impact) {','if (false) {')
        if tag in ('no_recoil','gap_only'):b=b.replace('.05 * dv','0 * dv')
        if tag in ('instant','gap_only'):
            for factor in ['.6','.35','.25']:b=b.replace(factor+' * dv','0 * dv')
        if tag=='gap_only':b=b.replace('      physics.solveContacts(state,bodies);','      // No post-kick projection.')
        assert tag=='full' or a!=src or b!=js
        solver.write_text(a,encoding='utf8')
        arena.write_text(b,encoding='utf8')
        if tag!='full':subprocess.run(['node','record.mjs',json.dumps(cases),'save'],cwd=work,check=True,stdout=subprocess.DEVNULL)
        for seed,_,_,_,t in cases:
            tapes=json.loads((work/f'{seed}.json').read_text())
            for mode,tape in zip(['base',tag],tapes):
                if mode=='base' and tag!='full':continue
                a=np.array([[p[:2]for p in row] for row in tape[t:t+150]])/100
                assert len(a)==150 or mode=="gap_only"
                rows.append([seed,mode,len(a),longest(a,2)[0],longest(a,6)[0]])
with open(pack.here/'ablation.csv','w',newline='') as f:
    w=csv.writer(f,lineterminator='\n');w.writerow('seed mode frames still_ticks_2px still_ticks_6px'.split());w.writerows(rows)
