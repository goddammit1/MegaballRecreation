import test from 'node:test';
import assert from 'node:assert/strict';
import { base, digest, load } from './rollouts.mjs';
import { createArena, physics } from '../../../prototype/js/arena.js';
import { makeH1Factory, seeded } from '../../../prototype/js/h1_controller.js';
import { createMatch } from '../../../prototype/js/match.js';
import { createReplayRecorder, sealReplay } from '../../../prototype/js/replay_record.js';
import { verifyReplay } from '../../../prototype/js/replay_verify.js';
import { BOT_TIERS, make3v3Factory } from '../../../prototype/js/bots_3v3.mjs';
import { botAssets } from '../../../prototype/js/node_bots.mjs';
import { createHardPolicy, H1_SHA } from '../../../prototype/js/hard/policy.mjs';

const file=process.env.HARD_WEIGHTS||'prototype/js/hard/weights.json';
const weights=load(file),model=load(base+'/H1.json'),decoder=load(base+'/decoder.json');
const hard=createHardPolicy(model,decoder,weights);
const options={extra:[[.62,1,1,1],[.81,1,0,1],[.75,1,0,1],[.54,1,0,1],[.2,1,0,1],[.74,1,0,1]]};
const positions=[[590,28],[440,-186],[123,19],[410,284],[295,-43],[225,-274],[642,21]];
const history=Array.from({length:21},(_,t)=>positions.map(([x,y],i)=>[x+(t-20)*(i%3+1),y]));
const make=(tags,human=false,seed=154697)=>make3v3Factory(tags,human,seed,{...botAssets,hard:{weights}});

test('the approved H1 weights, settings, runtime and physics are intact',()=>{
  const manifest=load(base+'/manifest.json');
  assert.equal(digest(base+'/H1.json'),H1_SHA);
  assert.equal(manifest.modelSha,weights.base);
  assert.equal(digest(base+'/decoder.json'),manifest.decoderSha);
  for(const key of manifest.strict){
    assert.equal(digest(key.startsWith('/')?key.slice(1):'prototype/'+key),manifest.files[key],key);
  }
  assert.equal(physics.DT,1/60);
});

test('rejects invalid networks or a faster kick cadence',()=>{
  for(const change of [{base:''},{schema:1},{temperature:NaN},{interval:3},{layers:[]}]){
    assert.throws(()=>createHardPolicy(model,decoder,{...weights,...change}));
  }
  const layers=structuredClone(weights.layers);
  layers[2].weight[15]=Infinity;
  assert.throws(()=>createHardPolicy(model,decoder,{...weights,layers}));
});

test('swapping teams and mirroring x preserves all decisions',()=>{
  const a=hard.start(false),b=hard.start(false),u=seeded(2817),v=seeded(2817);
  const swap=[3,4,5,0,1,2,6];
  const past=history.map(frame=>swap.map(i=>[-frame[i][0],frame[i][1]]));
  const opt={extra:swap.slice(0,6).map(i=>options.extra[i])};
  for(let t=0;t<45;t++)assert.deepEqual(a(history,0,u,options),b(past,1,v,opt));
});

test('slot permutation reorders the decision and its input history',()=>{
  const a=hard.start(false),b=hard.start(false),u=seeded(8493),v=seeded(8493);
  const order=[2,0,1,4,5,3,6];
  const past=history.map(frame=>order.map(i=>frame[i]));
  const opt={extra:order.slice(0,6).map(i=>options.extra[i])};
  for(let t=0;t<45;t++){
    const cmd=a(history,0,u,options),changed=b(past,0,v,opt);
    assert.deepEqual([...changed],order.slice(0,3).flatMap(i=>[...cmd.slice(i*3,i*3+3)]));
  }
});

test('even an always-on shot head must respect eligibility and recovery',()=>{
  // Deliberately saturate the test copy so a voluntary dribble cannot
  // masquerade as a successful test of input restrictions.
  const probe=structuredClone(weights);
  probe.layers[2].bias[10]=1000;
  const policy=createHardPolicy(model,decoder,probe).start(false),rng=seeded(3157);
  let count=0,last=-Infinity;
  const blocked={extra:options.extra.map(row=>[row[0],1,0,1])};
  for(let t=0;t<151;t++){
    const opt=t%17<4?blocked:options;
    const cmd=policy(history,0,rng,opt);
    assert.equal(cmd[5]+cmd[8],0);
    assert.equal(cmd[2],+(opt===options&&t-last>=weights.interval));
    if(cmd[2]){
      assert.equal(opt,options);
      assert(t-last>=weights.interval);
      last=t;
      count++;
    }
  }
  assert(count>0);
});

test('a second team never changes H1 random draws on a common observation',()=>{
  for(const side of [0,1]){
    const tags=['H1','H1'];
    tags[1-side]='hard';
    const mixed=make(tags);
    const approved=makeH1Factory(['H1','H1'],false,154697,model,decoder);
    for(let n=0;n<2;n++){
      const arena=createMatch('3v3',false,120,seeded(22792+n)).arena;
      const one=mixed(),two=approved();
      for(let t=0;t<240;t++){
        const a=one(arena,{}),b=two(arena,{});
        assert.deepEqual(a.slice(3*side,3*side+3),b.slice(3*side,3*side+3));
        if(arena.step(a))break;
      }
    }
  }
});

test('all three levels preserve the exact human input object',()=>{
  const input=Object.freeze({x:-1,y:1,charging:true,shift:true,release:false,quick:true});
  for(const first of BOT_TIERS)for(const second of BOT_TIERS){
    const control=make([first,second],true)();
    const arena=createMatch('3v3',true,120,seeded(57907)).arena;
    for(let t=0;t<12;t++){
      const cmds=control(arena,input);
      assert.equal(cmds[0],input);
      arena.step(cmds);
    }
  }
});

test('20 Hz plans, 60 Hz native physics, deterministic replay and restarts',async()=>{
  const seed=6424091,tags=['hard','hard'];
  const recorder=createReplayRecorder({format:'3v3',seed,source:'synthetic',human:true,
    seconds:120,botTags:tags,preventDoubleKick:true,policy:{hardSha:digest(file)}});
  const m=createMatch('3v3',true,120,seeded(seed),{
    recorder,botTags:tags,preventDoubleKick:true,
    controllerFactory:make(tags,true,seed),defenderRole:'bot'
  });
  let arena,previous,taps,t=0,kicks=0;
  while(m.phase!=='finished'){
    assert(t++<30000);
    if(m.arena!==arena){arena=m.arena;taps=Array(6).fill(-Infinity);}
    const input={x:t%233<120?1:-1,y:t%413<190?-1:1,shift:t%71<29,
      quick:t%53===1,charging:t%283<110,release:t%283===110};
    const tick=arena.tick;
    const live=m.phase==='playing';
    m.step(input);
    if(!live)continue;
    const row=recorder.record.ticks.at(-1),cmd=row.commands;
    assert.deepEqual(cmd[0],input);
    assert.deepEqual(row.sources,['human','hard','hard','hard','hard','hard']);
    for(let i=1;i<6;i++){
      const c=cmd[i];
      assert([-1,0,1].includes(c.x)&&[-1,0,1].includes(c.y));
      assert(!c.charging&&!c.release&&!c.quick);
      if(tick%3!==0){
        assert.equal(c.x,previous[i].x);
        assert.equal(c.y,previous[i].y);
        assert.equal(c.shift,previous[i].shift);
        assert.equal(c.action,undefined);
      }
      if(c.action){
        assert.equal(c.action,'quick');
        assert(tick-taps[i]>=weights.interval*3);
        taps[i]=tick;
        kicks++;
      }
    }
    previous=cmd;
  }
  assert(kicks>0);
  const replay=await sealReplay(recorder.finish(m));
  const checked=await verifyReplay(replay);
  assert(checked.verified&&replay.complete);
  assert.equal(checked.activeTicks,7200);
  assert.equal(checked.goals,m.score.blue+m.score.red);
  const first=createArena(structuredClone(replay.segments[0].initial),replay.segments[0].options);
  const fresh=make(tags,true,seed)();
  for(const row of replay.ticks.slice(0,150)){
    if(row.kind!=='step'||row.segment!==0)break;
    const commands=fresh(first,row.requestedHuman);
    assert.deepEqual(JSON.parse(JSON.stringify(commands)),row.commands);
    first.step(commands);
  }
});
