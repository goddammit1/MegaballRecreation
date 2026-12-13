"""New paired starts, retain all playing ticks following the first 1.5 s."""
from compare_flight import setup,here,run
from flight import variants
import gzip,tempfile,json
from pathlib import Path
import numpy as np
modes=['stock','weak','mass','bounce']
if __name__=='__main__':
    with tempfile.TemporaryDirectory() as d,gzip.open(here/'expanded_sim.json.gz','wt') as f:
        w=Path(d)
        setup(w)
        for start in range(41000,41096,4):
            games=run(w,[(s,0,900,m)for s in range(start,start+4) for m in modes])
            for (s,m),tape in games.items():
                if len(tape)<2:continue
                smooth=variants(tape)[1][2]
                xy=np.array([[p[:2]for p in row] for row in tape],float)/100
                xy[:,0]=smooth
                f.write(json.dumps([s,m,np.round(xy[90:],2).tolist()],separators=(',',':'))+'\n')
                (w/f'{s}-{m}.json').unlink()
            print(start,flush=True)
