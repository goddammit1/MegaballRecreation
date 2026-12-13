import {createArena,physics as P} from '../prototype/js/arena.js';
import {PLAYER_MOVEMENT,PLAYER_RADIUS} from '../prototype/js/config.js';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
const W=P.REFERENCE, scale=1630/W;
function player(x,y,vx=0,team='blue'){
  return {x,y,vx:vx/W,vy:0,team,r:PLAYER_RADIUS,sprintTrail:[],...PLAYER_MOVEMENT};
}
const modes=['base','e25','e50','entry','half','slow','diameter','display'];
for(const mode of modes){
  const pair=[1,-1].map(s=>({position:[.4-s*35/W,.2],velocity:[s*200/W,0]}));
  P.solveContacts({mode,extents:[1,.5]},pair,false);
  const e=({e25:.25,e50:.5})[mode]??0;
  assert.ok(Math.abs(pair[0].velocity[0]*W+200*e)<1e-8);
  assert.equal(pair[1].velocity[0],-pair[0].velocity[0]||0);
}
// Simultaneous contacts, including unequal approach speeds and reordered input.
for (const [mode,e] of [['e25',.25],['e50',.5]]) {
  for (const speed of [1,200]) for (const ratio of [1,.4]) {
    const v=[speed,0,-speed*ratio], mean=(v[0]+v[2])/3;
    const line=v.map((u,i)=>({position:[.4+i*71.4/W,.2],velocity:[u/W,13/W]}));
    P.solveContacts({mode,extents:[1,.5]},[line[2],line[0],line[1]],false);
    line.forEach((b,i)=>{
      assert.ok(Math.abs(b.velocity[0]*W-(mean-e*(v[i]-mean)))<1e-6);
      assert.equal(b.velocity[1],13/W);
    });
  }
}
// Matched phase sweep from phase.mjs, clock from analytic damped flight.
const csv=['moving,index,mode,tick,ms,step,next,out,player,position_error,entries'];
for(const moving of [false,true]) for(let i=0;i<60;i++){
  const u=moving?-.108*W:0;
  let base;
  for(const mode of modes){
    const target=player(815,500+i/60*(moving?11:8)*scale,0,'red');
    target.vy=u/W;
    const a=createArena([player(815,352),target],mode);
    const input=moving?{x:0,y:-1}:{};
    a.step([{action:'kick'},input]);
    for(let k=2;k<=20;k++){
      const y=a.ball.y, v=a.ball.vy/scale, d=(target.y-y)/scale-45.5;
      const travel=t=>-Math.expm1(-P.DAMPING*t)/P.DAMPING;
      const vin=v*Math.exp(-P.DAMPING*P.DT);
      a.step([{},input]);
      const out=a.ball.vy/scale;
      if(Math.abs(out-vin)<1)continue;
      let l=0,h=P.DT;
      for(let j=0;j<52;j++){
        const t=(l+h)/2;
        if(v*travel(t)-u*t<d)l=t;else h=t;
      }
      const hit=v*Math.exp(-P.DAMPING*h);
      const exact=v*travel(h)+(hit-1.3*(hit-u)/1.5)*travel(P.DT-h);
      const pos=a.ball.y,step=(pos-y)/scale,p=target.vy*W,entries=a.entries;
      a.step([{},input]);
      const row=[k,h*1000,step,(a.ball.y-pos)/scale,out,p,step-exact,entries];
      if(mode==='base')base=row;
      if(mode!=='entry')assert.deepEqual(row,base);
      if(entries)assert.ok(Math.abs(step-exact)<1e-5);
      csv.push([+moving,i,mode,...row].join(','));
      break;
    }
  }
}
assert.equal(csv.length,1+120*modes.length);
writeFileSync('phase_ab.csv',csv.join('\n')+'\n');

// One open-loop recording. Two pairs, one releasing at impact, one pressing,
// plus a centre pass. All six players get identical commands across runs.
const tapes={};
for(const mode of modes){
  const ps=[player(660,275,200),player(970,275,-200,'red'),
    player(660,535,200),player(970,535,-200,'red'),
    player(762,405),player(990,405,0,'red')];
  const a=createArena(ps,mode);
  const snap=()=>[...ps,a.ball].map(p=>[p.x,p.y]);
  const frames=[snap()];
  for(let k=1;k<=105;k++){
    const inputs=ps.map((_,i)=>i>=4 ? (i===4&&k===14?{action:'kick'}:{}) :
      k>(i<2?41:71)?{}:{x:i%2?-1:1});
    a.step(inputs);
    frames.push(snap());
  }
  if(mode==='entry')assert.ok(a.entries>0);
  if(mode==='display')assert.deepEqual(frames,tapes.base);
  tapes[mode]=frames;
}
writeFileSync('replay.json',JSON.stringify(tapes,(_,x)=>typeof x==='number'?+x.toFixed(5):x));

// Symmetric three-body pressure, checking the shared-contact passes.
const pressure=['mode,tick,left_gap,right_gap,outer_v'];
for(const mode of modes){
  const ps=[player(390,300,176),player(470,300,0,'red'),player(550,300,-176)];
  const a=createArena(ps,mode);
  for(let k=1;k<=90;k++){
    a.step(k<=60?[{x:1},{},{x:-1}]:[]);
    const l=(ps[1].x-ps[0].x)/scale,r=(ps[2].x-ps[1].x)/scale;
    assert.ok(Math.abs(l-r)<1e-6 && Number.isFinite(l));
    pressure.push([mode,k,l,r,ps[0].vx*W].join(','));
  }
}
writeFileSync('pressure.csv',pressure.join('\n')+'\n');
