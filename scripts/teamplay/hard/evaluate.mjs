// End-to-end test. Time includes live ticks only. A link is a kick reaching a
// different teammate first, before any other body, within 1.5 s and >=100 px away.
import { isMainThread } from 'node:worker_threads';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { base, digest, load, parallel, sides, work, worker } from './rollouts.mjs';
import { createMatch } from '../../../prototype/js/match.js';
import { makeH1Factory, seeded } from '../../../prototype/js/h1_controller.js';
import { BOT_TIERS, make3v3Factory } from '../../../prototype/js/bots_3v3.mjs';
import { botAssets } from '../../../prototype/js/node_bots.mjs';
import { physics, goal } from '../../../prototype/js/arena.js';
import { FIELD } from '../../../prototype/js/config.js';

const {width:W, height:H}=FIELD;
const d=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
const blank=()=>({
  frames:0, speed:0, ballSpeed:0, minSeparation:0, pinch:0, exposed:0, chase:0,
  width:0, allAhead:0, territory:0, wing:0, central:0, lead:0, behind:0, attacking:0,
  kicks:0, shots:0, reverse:0, links:0, forward:0, cutback:0, lost:0,
  maxBurst:0, maxPerSec:0, maxIn5s:0, maxPin:0, stuck:0, taps:0, fast:0,
  saves:0, ownGoals:0, directOwn:0, early:0, assisted:0, receptions:0,
  midfield:0, outlet:0, balance:0, cover:0, traps:0, afterTrap:0, cleanLinks:0,
  wallShots:0, repeated:0, played:0
});
function heading(k,team) {
  const b={position:[k.ballX/W,k.ballY/W],velocity:[k.postVx/W,k.postVy/W],goal};
  const state={ball:b,rebounds:0};
  physics.advanceBall(state,1.1,[1,H/W]);
  return state.concedingTeam===team && !state.rebounds;
}
function observe(a,stats) {
  const b=a.ball, roster=a.players;
  const ds=roster.map(p=>d(b,p));
  for(let s=0;s<2;s++){
    const q=stats[s], ownX=s?W:0, sx=s?-1:1;
    const ps=roster.slice(s*3,s*3+3), near=ds.slice(3*s,3*s+3).sort((a,b)=>a-b);
    const rival=Math.min(...ds.slice(3-3*s,6-3*s));
    const bx=sx*(b.x-W/2);
    q.frames++;
    q.territory+=+(bx>0);
    q.ballSpeed+=b.speed;
    q.minSeparation+=Math.min(d(ps[0],ps[1]),d(ps[1],ps[2]),d(ps[2],ps[0]));
    q.width+=Math.max(...ps.map(p=>p.y))-Math.min(...ps.map(p=>p.y));
    q.pinch+=+(near[0]<100 && near[1]<140 && near[2]<200);
    q.exposed+=+!ps.some(p=>(p.x-b.x)*sx<=0&&(p.x-ownX)*sx>=0 &&
      Math.abs(p.y-H/2-(p.x-ownX)*(b.y-H/2)/(b.x-ownX||sx))<=165);
    q.allAhead+=+ps.every(p=>(p.x-b.x)*sx>0);
    let toward=0;
    for(const p of ps) {
      const v=Math.hypot(p.vx,p.vy);
      q.speed+=v*W/3;
      if(v*W>25 && (b.x-p.x)*p.vx+(b.y-p.y)*p.vy>v*d(p,b)*Math.SQRT1_2)toward++;
    }
    q.chase+=+(toward===3);
    if(near[0]<132 && near[0]+15<rival) {
      q.attacking++;
      const other=ps.filter(p=>d(b,p)>near[0]+1e-6);
      q.lead+=+other.some(p=>sx*(p.x-b.x)>48);
      q.behind+=+other.some(p=>sx*(p.x-b.x)<-80);
      if(Math.abs(bx)<315){
        const ahead=other.some(p=>sx*(p.x-b.x)>48 && d(p,b)<550);
        const cover=other.some(p=>sx*(p.x-b.x)<-80);
        q.midfield++;
        q.outlet+=+ahead;
        q.cover+=+cover;
        q.balance+=+(ahead&&cover);
      }
      if(bx>185 && Math.abs(b.y-H/2)>=235) {
        q.wing++;
        q.central+=+other.some(p=>sx*(p.x-W/2)>215 && Math.abs(p.y-H/2)<175);
      }
    }
  }
}

export function play({tags,seed,seconds=120,defenderRole,makeFactory,weights,hook,proxy}){
  const model=load(base+'/H1.json'),decoder=load(base+'/decoder.json');
  const stats=[blank(),blank()];
  const factory=makeFactory(tags,!!proxy,seed,model,decoder,weights);
  const partner=proxy?makeH1Factory(['H1','H1'],false,seed+400001,model,decoder):null;
  let segment=0, companion, taps, burst, window, anchor, pending, lastStrike, ticks=0;
  let previous, trap;
  let prevCommands;
  const opts={defenderRole, botTags:tags, preventDoubleKick:true,
    controllerFactory(){
      segment++;
      const control=factory();
      companion=partner?.();
      taps=Array.from({length:6},()=>[]);
      burst=Array(6).fill(0);
      window=[[],[]];
      anchor=Array(6).fill(null);
      previous=Array(6).fill(null);
      trap=[-Infinity,-Infinity];
      pending=lastStrike=null;
      return (a,input)=>{
        const cs=control(a,input);
        if(proxy)assert.equal(cs[0],input);
        if(!a.lastStepEvents?.concedingTeam) {
          for(const [i,c] of cs.entries()){
            const s=+(i>=3),q=stats[s];
            if(proxy&&i===0)continue;
            assert([-1,0,1].includes(c.x)&&[-1,0,1].includes(c.y));
            assert(!c.charging && !c.release && !c.quick);
            if(a.tick%3){
              assert(!c.action && c.x===prevCommands[i].x && c.y===prevCommands[i].y && c.shift===prevCommands[i].shift);
            } else if(c.action){
              assert(c.action==='quick'&&!a.players[i].kickLock&&d(a.players[i],a.ball)<=62.000000001);
              const last=taps[i].at(-1)??-Infinity;
              if(tags[s]==='hard')assert(a.tick-last>=3*weights.interval);
              burst[i]=last===a.tick-3?burst[i]+1:1;
              taps[i]=taps[i].filter(t=>t>a.tick-60);
              taps[i].push(a.tick);
              window[s]=window[s].filter(t=>t>a.tick-300);
              window[s].push(a.tick);
              q.taps++;
              if(a.tick-last<9)q.fast++;
              q.maxBurst=Math.max(q.maxBurst,burst[i]);
              q.maxPerSec=Math.max(q.maxPerSec,taps[i].length);
              q.maxIn5s=Math.max(q.maxIn5s,window[s].length);
            }
          }
        }
        prevCommands=cs;
        return cs;
      };
    }
  };
  const m=createMatch('3v3',!!proxy,seconds,seeded(seed),opts);
  while(m.phase!=='finished'){
    const a=m.arena,live=m.phase==='playing';
    const input=companion&&(live||m.phase==='goal')?companion(a,{})[0]:{};
    m.step(input);
    if(!live)continue;
    ticks++;
    const e=a.lastStepEvents;
    if(a.tick%3===1){
      observe(a,stats);
      for(const [i,p] of a.players.entries()){
        const b=a.ball,q=stats[+(i>=3)];
        if(d(p,b)>55)anchor[i]=null;
        else {
          if(!anchor[i]||d(anchor[i],b)>25)anchor[i]={x:b.x,y:b.y,t:a.tick};
          const duration=(a.tick-anchor[i].t)/60;
          q.maxPin=Math.max(q.maxPin,duration);
          q.stuck+=+(duration>=1.5);
        }
      }
    }
    hook?.(a,m,prevCommands,ticks,segment);
    if(e.rebounded){
      lastStrike=null;
      if(pending)pending.wall=true;
    }
    const hit=id=>{
      if(id==null)return;
      if(lastStrike && lastStrike.id!==id)lastStrike=null;
      if(!pending || pending.id===id)return;
      const {x,y,s,t}=pending,sx=s?-1:1;
      if(a.tick-t<=90 && d(a.ball,pending)>=100) {
        const q=stats[s];
        if(a.players.some(p=>p.id===id&&p.team===sides[s])){
          q.links++;
          q.cleanLinks+=+!pending.wall;
          q.forward+=+(sx*(a.ball.x-x)>60);
          q.cutback+=+(sx*(a.ball.x-W/2)>320&&Math.abs(a.ball.y-H/2)<195&&
            Math.abs(y-H/2)-Math.abs(a.ball.y-H/2)>105);
          q.receptions+=+(a.tick-t<=60);
        } else {
          q.lost++;
          // Opponent's kick next reaches our player in our attacking half.
          // Count non-overlapping 4 s opportunities without a prior wall hit.
          const ours=1-s;
          if(!pending.wall && -sx*(a.ball.x-W/2)>0 && a.tick-trap[ours]>240) {
            stats[ours].traps++;
            trap[ours]=a.tick;
          }
        }
      }
      pending=null;
    };
    hit(e.contactPlayerId);
    for(const k of e.kicks) {
      hit(k.playerId);
      const s=+(k.team==='red'),q=stats[s];
      q.kicks++;
      const owner=a.players.findIndex(p=>p.id===k.playerId);
      const prev=previous[owner];
      if(prev&&a.tick-prev.t<=24&&Math.hypot(prev.x-k.ballX,prev.y-k.ballY)<52)q.repeated++;
      previous[owner]={x:k.ballX,y:k.ballY,t:a.tick};
      const final=k===e.kicks.at(-1);
      q.played+=+final;
      q.shots+=+(final&&heading(k,sides[1-s]));
      const reverse=final&&heading(k,k.team);
      q.reverse+=+reverse;
      pending=lastStrike={x:k.ballX,y:k.ballY,t:a.tick,id:k.playerId,s,reverse};
    }
    if(e.concedingTeam){
      const conceded=+(e.concedingTeam==='red');
      stats[1-conceded].afterTrap+=+(a.tick-trap[1-conceded]<=240);
      stats[1-conceded].wallShots+=+!!pending?.wall;
      if(lastStrike?.reverse&&lastStrike.s===conceded&&a.tick-lastStrike.t<=30)stats[conceded].directOwn++;
      stats[1-conceded].early+=+(a.tick<=120);
      stats[1-conceded].assisted+=+!!m.lastGoal.assistId;
    }
  }
  assert.equal(ticks,seconds*60);
  const summary=m.getSummary();
  for(const [i,name] of sides.entries())for(const p of summary[name]){
    stats[i].saves+=p.saves;
    stats[i].ownGoals+=p.ownGoals;
  }
  return {tags,seed,seconds,defenderRole,proxy,ticks,score:m.score,stats,goals:m.goalsLog};
}

export function summary(games){
  const result={games:games.length,w:0,d:0,l:0,gf:0,ga:0,nil:0};
  for(const {row,side} of games) {
    const a=row.score[sides[side]],b=row.score[sides[1-side]];
    result.gf+=a;result.ga+=b;
    result[a>b?'w':a<b?'l':'d']++;
    result.nil+=+(a+b===0);
  }
  const metrics=[0,1].map(rel=>{
    const all=games.map(({row,side})=>row.stats[rel^side]);
    const sum=k=>all.reduce((n,z)=>n+z[k],0);
    const out={};
    for (const k of Object.keys(blank())){
      let v=sum(k);
      if(k.startsWith('max'))v=Math.max(...all.map(z=>z[k]));
      else if(['speed','ballSpeed','minSeparation','width'].includes(k))v/=sum('frames');
      else if(['pinch','exposed','chase','allAhead','territory','stuck'].includes(k))v*=100/sum('frames');
      else if(['lead','behind'].includes(k))v*=100/(sum('attacking')||1);
      else if(['outlet','balance','cover'].includes(k))v*=100/(sum('midfield')||1);
      else if(k==='central')v*=100/(sum('wing')||1);
      out[k]=Math.round(v*100)/100;
    }
    return out;
  });
  return {...result,team:metrics[0],opponent:metrics[1]};
}

async function run({file,job,side}){
  const weights=file==='H1'?botAssets.hard?.weights:load(file);
  const makeFactory=(tags,human,seed)=>make3v3Factory(tags,human,seed,{...botAssets,hard:{weights}});
  return {side,row:play({...job,makeFactory,weights})};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(isMainThread){
    const [label='smoke',file='prototype/js/hard/weights.json',opponent='H1',n='16',start='4310000',workers='4',format='both',duration='120',partner='none',stride='1']=process.argv.slice(2);
    assert(/^[a-z0-9_-]+$/i.test(label));
    assert(BOT_TIERS.includes(opponent));
    assert(['none','mate','rival'].includes(partner));
    assert(['both','plain','bot','human'].includes(format));
    assert(Number.isSafeInteger(+n)&&+n>0&&Number.isSafeInteger(+stride)&&+stride>0);
    assert([120,300].includes(+duration));
    const jobs=[];
    const name=file==='H1'?'H1':'hard';
    for(let i=0;i<+n;i++)for(let side=0;side<2;side++){
      if(partner==='none' ? name===opponent&&side===1 : side!==+(partner==='rival'))continue;
      const tags=side?[opponent,name]:[name,opponent];
      const defenderRole=format==='both'?(i%2?'bot':null):format==='plain'?null:format;
      const seed=(+start+Math.imul(i,+stride))>>>0;
      assert(seed>0);
      jobs.push({file,side,job:{tags,seed,seconds:+duration,defenderRole,proxy:partner!=='none'}});
    }
    const games=await parallel(jobs,import.meta.url,+workers);
    const totals=summary(games);
    const hashes=Object.fromEntries([base+'/H1.json',base+'/decoder.json','lab/physics.js','prototype/js/arena.js',
      'prototype/js/match.js','prototype/js/gameplay.js','prototype/js/h1_controller.js',
      base+'/runtime_actor.mjs',base+'/h_geometry.mjs','scripts/teamplay/hard/evaluate.mjs',
      'prototype/js/bots_3v3.mjs','prototype/js/bot_tiers.js',
      ...(opponent==='easy'?['prototype/js/easy/weights.json','prototype/js/easy/policy.mjs']:[]),
      ...(file==='H1'&&opponent!=='hard'?[]:[file==='H1'?'prototype/js/hard/weights.json':file,
        ...['policy','context','vision'].map(n=>'prototype/js/hard/'+n+'.mjs')])].map(k=>[k,digest(k)]));
    mkdirSync(work,{recursive:true});
    writeFileSync(resolve(work,label+'.json'),JSON.stringify({hashes,totals,games},null,2),{flag:'wx'});
    console.log(JSON.stringify(totals));
  } else worker(run);
}
