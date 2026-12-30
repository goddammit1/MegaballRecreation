import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createArena } from '../../../../prototype/js/arena.js';
import { makeH1Factory, seeded } from '../../../../prototype/js/h1_controller.js';
import { botAssets } from '../../../../prototype/js/node_bots.mjs';
import { BOT_TIERS } from '../../../../prototype/js/bots_3v3.mjs';
import { createMatch } from '../../../../prototype/js/match.js';
import { createReplayRecorder, sealReplay } from '../../../../prototype/js/replay_record.js';
import { verifyReplay } from '../../../../prototype/js/replay_verify.js';
import { createFreestyle } from '../../../../prototype/js/freestyle/policy.mjs';
import { makeTestFactory } from '../../../../prototype/js/freestyle/factory.mjs';
import { proposals, VALUE_INPUTS, WALL_INPUTS, wallInput } from '../../../../prototype/js/freestyle/options.mjs';
import { readScene } from '../../../../prototype/js/freestyle/style.mjs';
import { spaceTargets } from './targets.mjs';

const path = 'prototype/js/freestyle/space/';
const read = p => JSON.parse(readFileSync(p));
const sha = p => createHash('sha256').update(readFileSync(p)).digest('hex');
const weights = read(path+'weights.json'), manifest = read(path+'manifest.json');
const {model,decoder} = botAssets;
const policy = createFreestyle(model,decoder,weights);
const factory = (tags,human=false,seed=129) => makeTestFactory(tags,human,seed,botAssets,weights);
const positions = [[170,310],[430,106],[-245,117],[350,242],[125,140],[-77,-171],[188,361]];
const history = Array.from({length:21},(_,t)=>positions.map(([x,y],i)=>[x+(t-20)*(1+i%3),y]));
const opts = {extra:[[.62,1,1,1],[.81,1,0,1],[.75,1,0,1],[.54,1,0,1],[.2,1,0,1],[.74,1,0,1]],validCount:21};

test('separate from normal tiers and bound to the exact H1 model and dependencies',()=>{
  assert.equal(BOT_TIERS.includes('F1'),false);
  assert.equal(sha('prototype/js/h1/H1.json'),weights.base);
  assert.equal(weights.base,manifest.base);
  assert.equal(sha(path+'weights.json'),manifest.weights);
  assert.equal(sha(path+'gallery.json'),manifest.gallery);
  for (const [file,digest] of Object.entries(manifest.sources)) {
    assert.equal(sha('prototype/'+file),digest,file);
  }
  assert.equal(weights.config.defense,undefined);
  assert.throws(()=>factory(['F1','unknown']));
  assert.throws(()=>factory(['F1','H1'])('2v2'));
});

test('rejects broken layers, decoder, base and cooldown',()=>{
  const bad = structuredClone(weights.value);
  bad[1].weight[13] = NaN;
  for (const change of [{base:'bad'}, {schema:'bad'}, {value:bad}, {motion:[]}, {wall:[]},
    {config:{...weights.config,interval:0}},{config:{...weights.config,effects:[2]}}]){
    assert.throws(()=>createFreestyle(model,decoder,{...weights,...change}));
  }
  assert.throws(()=>createFreestyle(model,{...decoder,quickThreshold:.5},weights));
});

test('attack direction is symmetric, partner slots follow player identities',()=>{
  for (const idx of [[3,4,5,0,1,2,6],[1,2,0,5,3,4,6]]) {
    const flip=idx[0]===3;
    const past=history.map(frame=>idx.map(i=>[frame[i][0]*(flip?-1:1),frame[i][1]]));
    const a=policy.start(), b=policy.start(), u=seeded(2817), v=seeded(2817);
    for(let t=0;t<27;t++) {
      const first=a(history,0,u,opts);
      const next=b(past,+flip,v,{validCount:21,extra:idx.slice(0,6).map(i=>opts.extra[i])});
      const order=flip?[0,1,2]:idx.slice(0,3);
      assert.deepEqual([...next],order.flatMap(i=>[...first.subarray(i*3,i*3+3)]));
    }
  }
});

test('cooldown and physical eligibility apply to every local choice',()=>{
  const a=policy.start(), random=seeded(137);
  // An unobstructed shot is a positive control for the interval test.
  const lane=history.map((frame,t)=>frame.map((p,i)=>
    i===0 ? [584+t-20,0] : i===6 ? [637+t-20,0] : p));
  let prev=-999, kicks=0;
  for(let t=0;t<160;t++) {
    const extra=structuredClone(opts.extra);
    extra[0][2]=+(t%4!==0);
    const plan=a(lane,0,random,{extra});
    assert.equal(plan[5]+plan[8],0);
    if (plan[2]) {
      assert.equal(extra[0][2],1);
      assert.ok(t-prev>=weights.config.interval);
      kicks++; prev=t;
    }
  }
  assert.ok(kicks>0);
  const scene=readScene(history,0,opts.extra,21), plans=proposals(scene,0,true);
  assert.ok(plans.some(p=>p.rail));
  assert.ok(plans.some(p=>!p.release));
  assert.ok(plans.some(p=>p.delay>0 && p.release));
  for (const p of plans) {
    assert.equal(p.input.length,VALUE_INPUTS);
    assert.ok(p.input.every(Number.isFinite));
    if (p.rail) {
      assert.equal(wallInput(p).length,WALL_INPUTS);
      assert.ok(wallInput(p).every(Number.isFinite));
    }
  }
});

test('same as H1 off the ball, 60 Hz human commands pass through unmodified',()=>{
  const roster=createMatch('3v3',true,3,seeded(1),{seed:1}).arena.players;
  const arena=createArena(structuredClone(roster),{preventDoubleKick:true});
  const tags=['F1','F1'], a=factory(tags,true,732)('3v3');
  const b=makeH1Factory(['H1','H1'],true,732,model,decoder)();
  const input=Object.freeze({x:1,y:0,quick:true,charging:true,shift:false});
  for(let t=0;t<14;t++) {
    const u=a(arena,input), v=b(arena,input);
    assert.equal(u[0],input);
    assert.deepEqual(u,v);
    arena.step(u);
  }
});

test('no reception or match result is required for forward space, retreat costs survive a rebound',()=>{
  const z = {hit:true, attempted:true, late:0, vx:505,vy:0,dx:220,dy:61,before:17,net35:137,
    gain:210,speed:535,close:0,open:.89,lead:0,back:0,obstacle:0,edge:false,gather:0,
    angle:.21,danger:0,safe:1,room:1,separation:120,controlled:1,distance:250,timeout:0,cross:0,
    pinned:0,steepLift:0};
  const calc = overrides => spaceTargets({...z,...overrides},{bx:-234,by:409});
  const base=calc({});
  assert.ok(base[5]>.8 && base[6]===0);
  assert.deepEqual(calc({scored:true,win:true}),base);
  assert.ok(calc({net35:-72,resetVal:1})[1]>.8);
  assert.ok(calc({vx:-400})[1]>0);
  assert.ok(calc({speed:120})[2]>0);
  assert.ok(calc({back:1})[3]>1);
  assert.ok(calc({edge:true,dy:120})[9]>.9);
  assert.equal(calc({edge:true,dy:0,gain:0,gather:0})[9],0);
  assert.ok(calc({gain:-145,net35:-103})[1]>1);
});

test('deterministic full match with replay integrity, literal F1 source and human input',async()=>{
  for (const tags of [['F1','H1'],['hard','F1'],['F1','easy'],['F1','F1']]) {
    const run=()=>{
      const seed=197312, human=true;
      const recorder=createReplayRecorder({botTags:tags,human,format:'3v3',seconds:6,seed,
        preventDoubleKick:true,source:'synthetic'});
      const match=createMatch('3v3',human,6,seeded(seed),{
        seed,botTags:tags,recorder,defenderRole:'bot',controllerFactory:factory(tags,human,seed)});
      while(match.phase!=='finished') match.step({x:1,y:0,shift:true,quick:match.arena.tick%27===4});
      const record=recorder.finish(match);
      assert.equal(record.final.liveTicks,360);
      assert.deepEqual(record.ticks[0].sources,['human',tags[0],tags[0],tags[1],tags[1],tags[1]]);
      return record;
    };
    const a=run(), b=run();
    assert.equal(a.final.chain,b.final.chain);
    await verifyReplay(await sealReplay(a));
  }
});
