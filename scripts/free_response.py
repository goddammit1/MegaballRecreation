"""Predict both bodies with the JS lab, selecting constant controls only on pre-contact samples."""
import json
import subprocess
from itertools import product
import numpy as np
from check_ball_events import collect_events, EventFit
from replay_ball_physics import ROOT,Physics
from contact_steps import save

W=Physics().width
def controls(t,p):
    ticks=np.rint((t-t[0])*60)
    best=float('inf')
    for x,y in product((-1,0,1),repeat=2):
        for sprint in ([False,True] if x or y else [False]):
            speed=.154 if sprint else .108
            target=np.array([x,y])*speed*W/max(1,np.hypot(x,y))
            decay=np.exp(-(16 if x or y else 10)/60)
            d=decay*(1-decay**ticks)/(1-decay)/60
            A=np.c_[np.ones(len(t)),d]
            residual=p-target*(ticks/60-d)[:,None]
            origin,v=np.linalg.lstsq(A,residual,rcond=None)[0]
            error=np.mean(np.sum((residual-A@np.stack([origin,v]))**2,axis=1))**.5
            if error<best:
                best=error
                velocity=target+(v-target)*decay**ticks[-1]
                result=dict(direction=[x,y],sprint=sprint,velocity=(velocity/W).tolist(),pre_px=error)
    return result

JS="""
const P=require('./lab/physics.js'), R=P.REFERENCE;
const output=JSON.parse(require('fs').readFileSync(0,'utf8')).map(test=>{
  const s=P.makeState();
  for(const key of ['player','ball']){
    s[key].position=test[key].map((v,j)=>v/R+[.5,P.HEIGHT/2][j]);
  }
  s.player.velocity=test.velocity;s.ball.velocity=test.vb;
  const samples=[];
  for(let i=0;i<test.length;i++){
    P.step(s,test);
    samples.push([s.ball,s.player].map(o=>o.position.map((v,j)=>(v-[.5,P.HEIGHT/2][j])*R)));
  }
  return {samples,hits:s.contactCount,ms:s.firstImpactMs,rebounds:s.rebounds};
});
console.log(JSON.stringify(output));
"""
cases=[]
events=[]
for f,event in collect_events(True,quiet=True):
    if not event or event.kind!='contact':continue
    ball=EventFit(event,Physics()).state
    ticks=np.rint(event.post.time*60).astype(int)
    np.testing.assert_allclose(ticks,event.post.time*60,atol=1e-4)
    for window in (5,7,9):
        fit=controls(event.pre.time[-window:],event.pre.player[-window:])
        for refine in (False,True):
            cases.append(dict(**fit,frame=f,window=window,refine=refine,length=int(ticks.max()),
                player=event.pre.player[-1].tolist(),ball=ball.position.tolist(),vb=(ball.velocity/W).tolist()))
            events.append((event,ticks))
results=json.loads(subprocess.check_output(['node','-e',JS],input=json.dumps(cases),text=True,cwd=ROOT))
rows=[]
for c,r,(e,ticks) in zip(cases,results,events):
    predicted=np.array(r.pop('samples'))[ticks-1]
    obs=np.stack([e.post.ball,e.post.player],axis=1)
    err=np.mean(np.sum((predicted[~e.early]-obs[~e.early])**2,axis=2),axis=0)**.5
    rows.append(dict(frame=c['frame'],window=c['window'],refine=c['refine'],input=c['direction'],sprint=c['sprint'],
                pre_px=c['pre_px'],ball_px=err[0],player_px=err[1],**r))
save('free_response',rows)
for window in (5,7,9):
    for mode in (False,True):
        subset=[r for r in rows if r['window']==window and r['refine']==mode]
        print(window,mode,np.mean(np.array([[r['ball_px'],r['player_px']] for r in subset])**2,axis=0)**.5)
