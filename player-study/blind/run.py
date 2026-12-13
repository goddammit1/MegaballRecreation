"""Run from this directory. Only temporary copies receive the patch."""
from pathlib import Path
from baseline import copy_engine
import tempfile, shutil, subprocess, os
import pandas as pd

here=Path.cwd()
root=here.parents[1]
def run(*args, cwd=None):
    subprocess.run(args,cwd=cwd,check=True)
with tempfile.TemporaryDirectory() as tmp:
    t=Path(tmp)
    for folder in ['lab','prototype/js','contact-lab/preprocessing','player-study']:
        shutil.copytree(root/folder,t/folder,ignore=shutil.ignore_patterns('blind','*.mp4','.git'))
    copy_engine(t)
    run('git','apply',str(here/'arena.patch'),cwd=t)
    study=t/'player-study'
    shutil.copy('test.mjs',study)
    run('node','test.mjs',cwd=study)
    for file in ['phase_ab.csv','replay.json','pressure.csv']:
        shutil.copy(study/file,here)
    run('g++','-O3','-shared','-fPIC','fast.cpp','-o','fast.so',cwd=study)
    os.environ.setdefault('CHROME','/usr/bin/chromium')
    # Keep the original frame detector. Skip unrelated wall/kick logging.
    bench=(study/'bench.py').read_text()
    bench=bench[:bench.index("    if path=='prototype")] + bench[bench.index("    route.fulfill(content_type='text/javascript'"):]
    bench=bench[:bench.index('ticks=pd')] + bench[bench.index('im=np.full'):]
    (study/'control.py').write_text(bench)
    js=(study/'bench.js').read_text()
    js=js[:js.index('  for(const [scene')] + js[js.index('  const canvas'):]
    rows=[]
    for mode in ['base','e25','e50','diameter','half','slow']:
        (study/'bench.js').write_text(js.replace('r:PLAYER_RADIUS','r:35.7').replace('createArena(pair)',f"createArena(pair,'{mode}')"))
        run('python','control.py',cwd=study)
        run('python','metrics.py',cwd=study)
        f=pd.read_csv(study/'bench_frames.csv').set_index(['id','tick'])
        m=pd.read_csv(study/'bench_metrics.csv')
        if mode=='base':
            baseline=pd.read_csv('../bench_metrics.csv')
            cols=['id','n','dmin','rebound_50ms']
            pd.testing.assert_frame_equal(m[m.source=='state'][cols],baseline[baseline.source=='state'][cols],atol=.00002)
            ids=set(baseline.dropna().query("source=='m'").id)&set(pd.read_csv('../recovery.csv').id)
            assert len(ids)==15
        m['mode']=mode
        m['paired']=m.id.isin(ids)
        def growth(r):
            col='md' if r.source=='m' else 'd'
            if r.n<=18:return f.loc[(r.id,r.n+6),col]-f.loc[(r.id,r.n),col]
        m['growth100']=m.apply(growth,axis=1)
        rows.append(m)
    result=pd.concat(rows)
    result.round(5).to_csv('pairs.csv',index=False)
    print(result.query('paired').groupby(['mode','source'])[['rebound_50ms','growth100','max_step_dvn']].median())
