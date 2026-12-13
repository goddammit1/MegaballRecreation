import {createMatch} from './prototype/js/match.js';
import {physics} from './prototype/js/arena.js';
import {writeFileSync} from 'node:fs';

import assert from 'node:assert/strict';

// Isolate the normal and sliding components before simulating full matches.
const W=physics.REFERENCE;
for(const mode of ['base','soft','grip','both']){
  physics.mode=mode;
  const body=(x,vx,vy)=>({position:[.4+x/W,.25],velocity:[vx/W,vy/W]});
  const a=body(0,100,100),b=body(65,-100,-100);
  physics.solveContacts({extents:[1,.5]},[a,b],false);
  const gap=(b.position[0]-a.position[0])*W;
  const soft=mode==='soft'||mode==='both',grip=mode==='grip'||mode==='both';
  assert.ok(Math.abs(gap-(2*physics.PLAYER_RADIUS*W-(soft?4:0)))<1e-5);
  assert.ok(Math.abs(a.velocity[1]*W-(grip?55:100))<1e-5);
  assert.ok(Math.abs(a.velocity[1]+b.velocity[1])<1e-10);
  const ball=body(0,420,0),target=body(45,0,0);
  physics.solveContacts({ball,extents:[1,.5],rebounds:0},[target],true);
  assert.ok(Math.abs(target.velocity[0]*W-20)<1e-5);
  assert.ok(Math.abs(ball.velocity[0]*W-20)<1e-5);
}

import {press} from './press.mjs';
import {adjust} from './wall_control.mjs';
function record(seed,start,length,mode,focus=0){
  physics.setDrag?.(1.33);
  let s=seed;
  const match=createMatch('3v3',false,120,()=>((s=Math.imul(s,1664525)+1013904223>>>0)/4294967296));
  physics.mode='base';
  while(match.phase==='countdown')match.step();
  if(mode==='counter'){
    const {arena}=match,step=arena.step;
    arena.step=commands=>{
      const {ball:b,players}=arena;
      if(arena.tick>=start+focus && b.speed>200 &&
        players.filter(p=>Math.hypot(p.x-b.x,p.y-b.y)<140).length>=3){
        commands=commands.map((cmd,i)=>{
          const dx=b.x-players[i].x,dy=b.y-players[i].y;
          if(cmd.action && b.vx*dx+b.vy*dy < -0.25*b.speed*Math.hypot(dx,dy)){
            return {...cmd,action:undefined};
          }
          return cmd;
        });
      }
      return step(commands);
    };
  }
  if(mode==='lag'){
    const {arena}=match, step=arena.step,queue=[];
    let last;
    arena.step=commands=>{
      if(arena.tick<start+focus){
        last=commands.map(({x,y,shift})=>({x,y,shift}));
        return step(commands);
      }
      queue.push(commands);
      return step(queue.length<=4?last:queue.shift());
    };
  }
  const frames=[],kicks=[],contacts=[],duels=[],path=[];
  for(let t=0;t<start+length;t++){
    if(t===start+focus && mode==='ice')physics.setDrag(.45);
    if(t===start+Math.max(0,focus-6))physics.mode=mode==='drive'?'base':mode;
    if(t===start){adjust(match.arena,mode);press(match.arena,mode);}
    match.step();
    if(match.phase!=='playing')break;
    if(t<start)continue;
    const {players,ball,tick}=match.arena;
    const i=t-start;
    if(ball.lastKickTick===tick)kicks.push(i);
    const dist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
    if(players.some(p=>dist(p,ball)<45.6))contacts.push(i);
    if(players.some((p,j)=>players.slice(j+1).some(q=>p.team!==q.team && dist(p,q)<71.6 && dist(p,ball)<210)))duels.push(i);
    if(i%120===0)path.push([Math.round(ball.x),Math.round(ball.y)]);
    const xy=p=>[Math.round(p.x*100),Math.round(p.y*100)];
    frames.push([xy(ball),...players.map(p=>[...xy(p),p.kickRing,p.strikeFlash?.kind,p.strikeFlash?.progress,p.sprintTrail.map(q=>[...xy(q),Math.round(q.life*100)]),Math.round(p.facingX*100),Math.round(p.facingY*100)])]);
  }
  return {frames,kicks,contacts,duels,path};
}
function holds(frames,mid=false){
 const runs=[];
 let streak=0;
 for(let i=0;i<frames.length;i++){
   const [[x,y],...ps]=frames[i];
   const near=([u,v])=>Math.hypot(u-x,v-y)<6300;
   if((!mid||x>20000&&x<143000) && y<4100 && ps.slice(0,3).some(near) && ps.slice(3).some(near))streak++;
   else streak=0;
   if(streak===1)runs.push({start:i,n:0});
   if(streak)runs.at(-1).n++;
 }
 return runs.sort((a,b)=>b.n-a.n)[0]??{n:0};
}
function repeated(frames){
 const runs=[];
 for(let i=0;i<frames.length;i++){
   const [[x,y],...ps]=frames[i];
   const near=([u,v])=>Math.hypot(u-x,v-y)<6300;
   if(!ps.slice(0,3).some(near)||!ps.slice(3).some(near))continue;
   const ex=Math.min(x,163000-x),ey=Math.min(y,81000-y);
   const area=Math.max(ex,ey)<9000?(x<81500?'L':'R')+(y<40500?'T':'B'):ey<4300&&ex>20000?'line':'field';
   let r=runs.at(-1);
   if(!r||i>r.end+3||area!==r.area){
     r={start:i,area,kicks:0};runs.push(r);
   }
   r.end=i;
   r.kicks+=ps.filter(p=>p[3] && p[4]===0).length;
 }
 return runs.filter(r=>r.kicks>=3 && r.end-r.start>=20).sort((a,b)=>b.kicks-a.kicks);
}
function midfield(frames){
 const events=[];
 let crowd=0;
 for(let i=0;i<frames.length;i++){
   const [[x,y],...ps]=frames[i];
   if(x<41500||x>121500||y<19000||y>62000)continue;
   const near=ps.map(([u,v])=>Math.hypot(u-x,v-y));
   if(near.filter(d=>d<14000).length<3)continue;
   crowd++;
   ps.forEach((p,j)=>{if(p[3]&&p[4]===0)events.push([i,j]);});
 }
 return [crowd,events.length,new Set(events.map(e=>e[1])).size];
}
if(process.argv[2]==='flight'){
 for(const [seed,start] of JSON.parse(process.argv[3])){
  const {frames}=record(seed,start,900,'base');
  if(frames.length===900)writeFileSync(seed+'.json',JSON.stringify(frames));
 }
}else if(process.argv[2]==='mid-scan'){
 for(let seed=913;seed<4000000000;seed+=29123457){
  const {frames}=record(seed,0,1200,'base');
  for(let t=0;t<=frames.length-900;t+=100){
   const m=midfield(frames.slice(t+45,t+345));
   if(m[0]>65&&m[1]>=6&&m[2]>=3)console.log(seed,t,...m);
  }
 }
}else if(process.argv[2]==='impulse-scan'){
 for(let seed=500;seed<590;seed++){
   const {frames}=record(seed,0,1450,'base');
   for(const r of repeated(frames).filter(r=>r.start>=120&&r.start<=740&&r.start+700<=frames.length&&r.area!=='field').slice(0,2))
    console.log(seed,r.area,r.start,r.end-r.start,r.kicks);
 }
}else if(process.argv[2]==='scan'){
 for(let seed=371;seed<=465;seed++){
  const {frames}=record(seed,0,1420,'base');
  const {start,n}=holds(frames,true);
  if(n>=15 && frames.length>start+600)console.log(seed,start,n,frames[start][0]);
 }
}else for(const [seed,start,length,kind,focus] of JSON.parse(process.argv[2])){
 const pair=['base',kind].map(mode=>record(seed,start,length,mode,focus));
 const diff=pair[0].frames.findIndex((f,i)=>JSON.stringify(f)!==JSON.stringify(pair[1].frames[i]));
 if(['lag','ice','counter'].includes(kind)){
   if(pair.some(p=>p.frames.length<900))continue;
   const stats=pair.map(p=>midfield(p.frames.slice(45,345)));
   if(!process.argv[3] && stats[1][0]<65)continue;
   const delta=pair[0].frames.map((f,i)=>Math.hypot(...f[0].map((x,j)=>x-pair[1].frames[i][0][j]))/100);
   const still=pair.map(({frames})=>{
     let longest=0;
     for(let i=0;i<frames.length;i++){
       const [[x,y],...ps]=frames[i];
       if(Math.min(x,163000-x)>10000||Math.min(y,81000-y)>10000)continue;
       let n=i;
       while(n<frames.length&&Math.hypot(frames[n][0][0]-x,frames[n][0][1]-y)<300)n++;
       longest=Math.max(longest,n-i);
     }
     return longest;
   });
   console.log(kind,seed,start,...stats[1],delta.findIndex(d=>d>10),...still);
 }
 else if(kind==='slip')console.log(seed,start,diff,...pair.map(p=>[p.frames.length,...midfield(p.frames.slice(45,345))].join('/')));
 else if(kind==='transfer') console.log(seed,start,diff,...pair.map(p=>{
   const r=repeated(p.frames).find(x=>Math.abs(x.start-focus)<15);
   return [p.frames.length,r?.area,r?.start,r?.end-r?.start,r?.kicks].join('/');
 }));
 else console.log(seed,start,diff,...pair.map(p=>[p.frames.length,p.kicks.length,p.duels.length,JSON.stringify(holds(p.frames,kind!=="angle"))].join(' ')));
 if(process.argv[3])for(const p of pair){
   assert.ok((['angle','pinch','drive','transfer','slip','ice','lag','counter'].includes(kind) || p.duels.length>=100) && p.kicks.length>=10);
   for(const frame of p.frames)for(const [x,y] of frame)assert.ok(Number.isFinite(x+y));
 }
 if(process.argv[3])writeFileSync(seed+'.json',JSON.stringify(pair.map(p=>p.frames)));
}
