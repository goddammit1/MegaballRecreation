"""Run production code directly and compare against the stored Flight replays."""
import json,base64,gzip,tempfile,shutil,subprocess,csv
from pathlib import Path
from baseline import copy_engine
import numpy as np
from flight import cases,variants,root,here

def run(work,requests):
    subprocess.run(['node','compare_flight.mjs',json.dumps(requests)],cwd=work,check=True)
    return {(seed,mode):json.loads((work/f'{seed}-{mode}.json').read_text()) for seed,_,_,mode in requests}

def setup(w):
    copy_engine(w)
    shutil.copy(here/'compare_flight.mjs',w)
    src=(w/'lab/physics.js').read_text(encoding='utf8')
    clips=json.loads(gzip.decompress(base64.b64decode((here/'Flight.html').read_text(encoding='utf8').split("atob('")[1].split("'")[0])))
    stock=run(w,[(s,0,900,'stock')for s,_ in cases])
    # Deliberately omit every experimental patch and change only two constants.
    weak=src.replace('const PLAYER_INVERSE_MASS = 0.5;', 'const PLAYER_INVERSE_MASS = 0.05;').replace('const CONTACT_RESTITUTION = 0.30;', 'const CONTACT_RESTITUTION = 0;')
    (w/'lab/physics.js').write_text(weak,encoding='utf8')
    games=run(w,[(s,0,900,'weak')for s,_ in cases])
    for (s,_),c in zip(cases,clips,strict=True):
        a,b=stock[s,'stock'],games[s,'weak']
        assert len(b)==900 and [p[1:]for p in b]==c['players']
        assert [p[0]for p in b]==c['balls'][0]
        assert np.rint(variants(b)[1][2]*100).astype(int).tolist()==c['balls'][2]
        print(s,len(a),next(i for i,(x,y) in enumerate(zip(a,b))if x!=y))
    src=src.replace('const PLAYER_INVERSE_MASS =','let PLAYER_INVERSE_MASS =').replace('const CONTACT_RESTITUTION =','let CONTACT_RESTITUTION =')
    src=src.replace('const api = {',"""const api = {
      configure(mode){
        PLAYER_INVERSE_MASS=['weak','mass'].includes(mode) ? .05 : .5;
        CONTACT_RESTITUTION=['weak','bounce'].includes(mode) ? 0 : .30;
      },""")
    (w/'lab/physics.js').write_text(src,encoding='utf8')
    return stock,games

def build(w):
    stock,weak=setup(w)
    modes=['stock','weak','mass','bounce']
    games=run(w,[(s,0,900,m)for s,_ in cases for m in modes])
    data=[];rows=[]
    for seed,_ in cases:
        assert games[seed,'stock']==stock[seed,'stock'] and games[seed,'weak']==weak[seed,'weak']
        original=stock[seed,'stock']
        first=next(i for i,(a,b) in enumerate(zip(original,weak[seed,'weak'])) if a!=b)
        clip=dict(first=first,games={})
        for mode in modes:
            tape=games[seed,mode]
            assert len(tape)==900 and tape[:first]==original[:first]
            hits,vs=variants(tape)
            shots=[i for i in hits if 4<=i<895 and abs(tape[i][0][0]-81500)<42000 and abs(tape[i][0][1]-40500)<24000]
            clip['games'][mode]=dict(players=[a[1:]for a in tape],balls=[])
            for j in [0,2]:
                path=vs[j]
                assert np.isfinite(path).all()
                clip['games'][mode]['balls'].append(np.rint(path*100).astype(int).tolist())
                for i in shots:
                    delta=np.diff(path[i-3:i+4],axis=0)
                    peak=np.linalg.norm(np.diff(delta,axis=0),axis=1).max()
                    rows.append([seed,mode,i,int(j==2),round(peak,5)])
        data.append(clip)
    with open(here/'isolate_stats.csv','w',newline='')as f:
        out=csv.writer(f,lineterminator='\n');out.writerow('seed mode tick smooth peak'.split());out.writerows(rows)
    passes=list(csv.DictReader((w/'pass.csv').open()))
    with open(here/'isolate_summary.csv','w',newline='') as f:
        out=csv.writer(f,lineterminator='\n')
        out.writerow('mode kicks peak_raw peak_smooth player_max_shift player_vx ball_vx'.split())
        for mode in modes:
            pp=[r for r in passes if r['mode']==mode]
            assert abs(float(pp[30]['player_shift']))<1e-8 and float(pp[31]['player_shift'])>0
            stats=[[r[-1] for r in rows if r[1]==mode and r[3]==j]for j in range(2)]
            out.writerow([mode,len(stats[0]),*[round(x,3)for x in [*map(np.median,stats),max(float(r['player_shift'])for r in pp),float(pp[31]['player_vx']),float(pp[31]['ball_vx'])]]])
    src=(here/'Flight.html').read_text(encoding='utf8')
    modules=src.split('<script type="module">')[1].split('const $=id=>')[0]
    refs=src.split('<button id="ref1">')[1].split('</header>\n<nav><button id="m0">')[0]
    html=(here/'isolate.in').read_text(encoding='utf8')
    payload=base64.b64encode(gzip.compress(json.dumps(data,separators=(',',':'),allow_nan=False).encode(),mtime=0)).decode()
    (here/'Isolate.html').write_text(html.replace('GAME_DATA',payload).replace('GAME_MODULES',modules).replace('REF_CONTROLS','<button id="ref1">'+refs),encoding='utf8')

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as d:build(Path(d))
