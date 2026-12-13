// Sweep initial separation through roughly one tick of relative travel.
// No direct access to private state. Let the first player kick from 53 px.
import {createArena,physics as P} from '../prototype/js/arena.js';
import {PLAYER_MOVEMENT,PLAYER_RADIUS} from '../prototype/js/config.js';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const W=P.REFERENCE, scale=1630/W;
const lines=['case,index,tick,d_before_tick,d_after_tick,ball_step_prev,ball_step_hit,ball_step_next,vy_in,vy_out,player_vy_out,correction'];
for(const moving of [false,true]) for(let i=0;i<60;i++){
  const make=(team,y,vy)=>({team,x:815,y,r:PLAYER_RADIUS,vx:0,vy,sprintTrail:[],...PLAYER_MOVEMENT});
  const target=make('red',500+i/60*(moving?11:8)*scale,moving?-.108:0);
  const a=createArena([make('blue',352,0),target]);
  const input=moving?{x:0,y:-1}:{};
  a.step([{action:'kick'},input]);
  let prev=0;
  for(let tick=2;tick<=20;tick++){
    const y=a.ball.y, d=(target.y-y)/scale;
    const free=a.ball.vy/scale*(-Math.expm1(-P.DAMPING/60))/P.DAMPING;
    const vin=a.ball.vy/scale*Math.exp(-P.DAMPING/60);
    a.step([{},input]);
    const step=(a.ball.y-y)/scale;
    if(Math.abs(a.ball.vy/scale-vin)>1){
      const after=(target.y-a.ball.y)/scale;
      const correction=after-(d-free+(input.y||0)*.108*W/60);
      const out=a.ball.vy/scale, p=target.vy*W;
      assert.ok(Math.abs(out+2*p-vin-2*(input.y||0)*.108*W)<1e-6);
      const pos=a.ball.y;
      a.step([{},input]);
      lines.push([moving?'incoming':'still',i,tick,d,after,prev,step,(a.ball.y-pos)/scale,vin,out,p,correction]
        .map(x=>typeof x==='number'?+x.toFixed(6):x).join(','));
      break;
    }
    prev=step;
  }
}
assert.equal(lines.length,121);
writeFileSync('bench_phase.csv',lines.join('\n')+'\n');
