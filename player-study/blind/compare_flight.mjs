import {createMatch} from './prototype/js/match.js';
import {createArena,physics} from './prototype/js/arena.js';
import {PLAYER_RADIUS,PLAYER_MOVEMENT} from './prototype/js/config.js';
import {writeFileSync} from 'node:fs';
for(const [seed,start,length,mode] of JSON.parse(process.argv[2])){
 let s=seed;
 const m=createMatch('3v3',false,120,()=>((s=Math.imul(s,1664525)+1013904223>>>0)/4294967296));
 while(m.phase==='countdown')m.step();
 const tape=[];
 for(let i=0;i<length;i++){
   if(physics.configure)physics.configure(i<start?'weak':mode);
   m.step();
   if(m.phase!=='playing')break;
   const {players,ball}=m.arena;
   const xy=p=>[Math.round(p.x*100),Math.round(p.y*100)];
   tape.push([xy(ball),...players.map(p=>[...xy(p),p.kickRing,p.strikeFlash?.kind,p.strikeFlash?.progress,p.sprintTrail.map(q=>[...xy(q),Math.round(q.life*100)]),Math.round(p.facingX*100),Math.round(p.facingY*100)])]);
 }
 writeFileSync(seed+'-'+mode+'.json',JSON.stringify(tape));
}
if(physics.configure){
 const rows=[];
 for(const mode of ['stock','weak','mass','bounce']){
   physics.configure(mode);
   const ps=[762,990].map((x,i)=>({x,y:405,vx:0,vy:0,team:i?'red':'blue',
       r:PLAYER_RADIUS,sprintTrail:[],...PLAYER_MOVEMENT}));
   const a=createArena(ps);
   for(let i=1;i<=105;i++){
     a.step([i===14?{action:'kick'}:{},{}]);
     rows.push([mode,i,ps[1].x-990,a.ball.x,a.ball.vx,ps[1].vx*1630]);
   }
 }
 writeFileSync('pass.csv','mode,tick,player_shift,ball_x,ball_vx,player_vx\n'+rows.map(r=>r.join(',')).join('\n')+'\n');
}
