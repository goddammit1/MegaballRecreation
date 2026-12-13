import fs from 'node:fs';
import assert from 'node:assert/strict';
import {replay,names} from '../prototype/js/reference.js';
import cases from '../prototype/reference.json' with {type:'json'};

// Only the ball-player separation used in the contact solver is varied.
// Load private copies so the game, kick range, walls and player radius stay intact.
const source=fs.readFileSync(new URL('../lab/physics.js',import.meta.url),'utf8');
function load(radius, mass=.5,rest=.3){
 const mod={exports:{}};
 const needle='isBall ? SEPARATION : 2 * PLAYER_RADIUS';
 assert.ok(source.includes(needle));
 new Function('module',source.replace('PLAYER_INVERSE_MASS = 0.5;', 'PLAYER_INVERSE_MASS = '+mass+';').replace('CONTACT_RESTITUTION = 0.30;', 'CONTACT_RESTITUTION = '+rest+';').replace(needle,'isBall ? '+radius+' / REFERENCE : 2 * PLAYER_RADIUS'))(mod);
 return mod.exports;
}
const base=load(45.5), W=base.REFERENCE, dt=base.DT, k=base.DAMPING;
const length=[1,810/1630], h=t=>-Math.expm1(-k*t)/k;
const mix=(a,b,f)=>a.map((v,j)=>v+(b[j]-v)*f);
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])*W;
const rms=v=>Math.sqrt(v.reduce((t,x)=>t+x*x,0)/v.length);
function prepare(sample){
 const map=new Map(sample.frames.map(row=>[row[1],row]));
 const start=sample.frames.find(r=>r[0]===sample.start)[1];
 const t0=sample.frames[0][1], rows=[];
 for(const [t,row] of map){
  const prev=rows.at(-1);
  if(prev)for(let l=prev[1]+1;l<t;l++)rows.push(mix(prev,row,(l-prev[1])/(t-prev[1])));
  rows.push(row);
 }
 const n=start-t0;
 const velocity=length.map((_,j)=>{
  let sum=0,sq=0;
  for(let i=0;i<n;i++){const u=h((i-n)*dt);sum+=u*(rows[i][2+j]-rows[n][2+j]);sq+=u*u}
  return sum/(sq*W);
 });
 const pos=rows.map(r=>Array.from({length:7},(_,i)=>length.map((v,a)=>v/2+r[2+2*i+a]/W)));
 return {sample,rows,pos,n,velocity,map};
}
const data=cases.map(prepare);
function run(id,P,{phase=0,offset=[],skip=[],lag=0,reverse=false,omit=[],extra=null,drift=null,aimFixed=false,smooth=0,logs=false}={}){
 const {sample,rows,pos,n,velocity,map}=data[id];
 const state={ball:{position:[...pos[n][0]],velocity:[...velocity],goal:{top:242/1630+P.BALL_RADIUS,bottom:568/1630-P.BALL_RADIUS}},extents:length,range:P.RANGE,rebounds:0};
 const b=state.ball;
 const playerAt=(t,j)=>{
  t=Math.min(pos.length-1,Math.max(0,t+(Array.isArray(lag)?(lag[j]||0):lag)));
  const l=Math.floor(t),u=Math.ceil(t);
  return mix(pos[l][j+1],pos[u][j+1],t-l).map((v,a)=>v+(drift?drift(t-n,j,a):(offset[j]?.[a]??0))/W);
 };
 const err=[],contacts=[],track=[],walls=[];
 // Fractional launch on the locally free flight. Back-project analytically
 // to the original time grid. This does not move later contact checks.
 if(sample.kicks.length){
  const t=phase*dt;
  const u=b.velocity.slice();
  b.position=b.position.map((v,a)=>v+u[a]*h(t));
  b.velocity=u.map(v=>v*Math.exp(-k*t));
  const origin=playerAt(n+phase,0);
  P.kickBall(state,{position:aimFixed?playerAt(n,0).map((v,a)=>v+u[a]*h(t)):origin});
  assert.ok(state.kick.hit);
  b.position=b.position.map((v,a)=>v+b.velocity[a]*h(-t));
  b.velocity=b.velocity.map(v=>v*Math.exp(k*t));
 }
 for(let i=n;i<rows.length;i++){
  const bodies=names.map((name,j)=>{
   const p=playerAt(i,j),q=playerAt(i-1-smooth,j),r=smooth?playerAt(i+smooth,j):p;
   return {id:name,position:p,inset:0,velocity:r.map((v,a)=>(v-q[a])/((1+2*smooth)*dt))};
  });
  const ordered=reverse?bodies.slice().reverse():bodies;
  const step=i-n;
  const old=state.rebounds;
  if(sample.pair)P.solveContacts(state,ordered,false);
  else if(step){
   P.stepArena(state,ordered.filter(p=>!skip.includes(p.id)&&!omit.some(([j,start,end])=>p.id===names[j]&&step>=start&&step<=end)),0);
   if(state.lastContact)contacts.push([step,state.lastContact]);
   if(state.rebounds!==old)walls.push(step);
   if(extra)for(const [time,index] of extra)if(step===time) { P.kickBall(state,bodies[index]); if(!state.kick.hit)throw Error("miss"); }
  }
  const target=pos[i][0];
  const e=sample.pair?Math.abs(dist(bodies[2].position,bodies[5].position)-dist(playerAt(i,2),playerAt(i,5))):dist(b.position,target);
  if(step||sample.pair)err.push(e);
  if(logs)track.push({step,frame:rows[i][0],observed:map.has(rows[i][1]),e,x:(b.position[0]-target[0])*W,y:(b.position[1]-target[1])*W,v:b.velocity.map(v=>v*W)});
 }
 return {err,rms:rms(err),peak:Math.max(...err),contacts,walls,track};
}
function halton(i,b){let x=0,f=1;while(i){f/=b;x+=f*(i%b);i=Math.floor(i/b)}return x}
const radii=[45.5,44,43,42.5,42];
const phases=[-1,-.75,-.5,-.25,0,.25,.5,.75,1];
const N=Number(process.argv[2]||1024);
const quant=(v,f)=>v.slice().sort((x,y)=>x-y)[Math.floor(f*v.length)];
if(N>0){
const results=[];
for(let id=0;id<4;id++){
 const a=replay(cases[id]),rev=replay(cases[id],true);
 assert.deepEqual(a,rev);
 const r=run(id,base,{logs:true});
 assert.ok(a.every((v,i)=>Math.abs(v.error-r.track[i].e)<1e-8));
 console.error('order OK',id+1,r.rms,r.peak);
}
for(const radius of radii){
 const P=load(radius);
 for(const id of [0,1,2,3]){
  const nominal=run(id,P,{logs:true});
  const tests=[];
  for(const phase of id===2?phases:[0]){
   const plain=run(id,P,{phase});
   const trials=[],nearest=plain.err.slice();
   let best=plain,params={},peak=plain.peak,near=0,inside=0;
   const count=id===1?1:id===3?Math.min(N,128):N;
   for(let i=0;i<count;i++){
    const offset=[];
    const actors=[[1,5],[0,1,2,3,4,5],[0,4,2],[2,5]][id];
    actors.forEach((j,m)=>{
     const r=2*Math.sqrt(halton(i,[2,5,11,17,23,31][m])),t=2*Math.PI*halton(i,[3,7,13,19,29,37][m]);
     offset[j]=[r*Math.cos(t),r*Math.sin(t)];
    });
    const v=run(id,P,{phase,offset});
    trials.push(v.rms);
    v.err.forEach((x,j)=>nearest[j]=Math.min(nearest[j],x));
    if(v.rms<best.rms){best=v;params={offset}}
    if(v.peak<peak)peak=v.peak;
    if(v.rms<=5)near++;
    if(v.peak<=5)inside++;
   }
   tests.push({phase,plain:plain.rms,median:quant(trials,.5),p05:quant(trials,.05),p95:quant(trials,.95),best:best.rms,params,peak,near,inside,count,nearest,trace:run(id,P,{phase,...params,logs:true})});
  }
  results.push({radius,id,nominal,tests});
  const best=tests.reduce((a,b)=>a.best<b.best?a:b);
  const envelope=nominal.err.map((_,i)=>Math.min(...tests.map(t=>t.nearest[i])));
  console.error(radius,id+1,'nominal/best/phase/minimax/envelope worst/count5',...[nominal.rms,best.best,best.phase,Math.min(...tests.map(t=>t.peak)),Math.max(...envelope),tests.reduce((t,v)=>t+v.inside,0)].map(x=>x.toFixed(2)));
 }
}
console.log(JSON.stringify(results));
}
export {run,base,data,load};
