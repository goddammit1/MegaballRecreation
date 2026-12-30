// Short, local "what if" replays. Only the original kicker is replaced.
// Every other command (including the human's) stays exactly as recorded.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { work } from '../traces.mjs';
import { botAssets } from '../../../../prototype/js/node_bots.mjs';
import { createArena as currentEngine } from '../../../../prototype/js/arena.js';
import { seeded } from '../../../../prototype/js/h1_controller.js';
import { createPolicy } from '../../../../prototype/js/h1/runtime_actor.mjs';
import { createFreestyle } from '../../../../prototype/js/freestyle/policy.mjs';
import { replayState, stateHash } from '../../../../prototype/js/replay_record.js';
import { verifyReplay } from '../../../../prototype/js/replay_verify.js';

const {values: opts} = parseArgs({options: {
  weights: {type:'string', default:'prototype/js/freestyle/space/weights.json'},
  folder: {type:'string', default:join(homedir(),'Downloads')},
  legacy: {type:'string', default:join(work,'replay28/prototype/js')},
  out: {type:'string', default:join(work,'space/branches')}
}});
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = readFileSync(opts.weights);
const adapter = createFreestyle(botAssets.model,botAssets.decoder,JSON.parse(bytes));
const h1 = createPolicy(botAssets.model,botAssets.decoder);
const recordings = ['2026-12-28T21-50-03-468Z','2026-12-29T14-52-24-315Z','2026-12-29T14-56-53-183Z'];
const dir = Array.from({length:9},(_,j)=>j ?
  [Math.round(Math.cos(Math.PI*(j-1)/4)),Math.round(Math.sin(Math.PI*(j-1)/4))] : [0,0]);
const pose = arena => [...arena.players,arena.ball].map(p=>[p.x-815,p.y-405]);
const can = (arena,p) => !p.kickLock && Math.hypot(p.x-arena.ball.x,p.y-arena.ball.y)<=62+1e-9;
const getExtra = arena => arena.players.map(p=>[p.stamina,1,+can(arena,p),1]);
const flatten = arena => pose(arena).flat().map(x=>Math.round(x*10)/10);
const compatible = (p,c) => p.x===c.x && p.y===c.y && !!p.shift===!!c.shift && p.action===c.action;

function command(plan,i,t) {
  const offset = (i%3)*3, d=plan[offset], [x,y]=dir[d];
  return {x:i>=3 ? -x : x, y, shift:!!(d && plan[offset+1]),
          action:!t && plan[offset+2] ? 'quick' : undefined};
}

// H1 and Hard consume one shared-mode draw followed by three slot draws
// for each side. The current policy has no memory of fictitious past kicks.
function stream(seed,segment,tick,side) {
  const rng=seeded(seed+101*(segment+1));
  for (let j=0;j<tick/3*8+4*side;j++) rng();
  return rng;
}

function branch(rec,n,engine,i) {
  const row=rec.ticks[n], segment=rec.segments[row.segment], side=+(i>=3);
  const arena=engine(structuredClone(segment.initial),segment.options);
  const tick=row.after.tick-1;
  if (tick%3 || row.kind!=='step') throw Error('Not a decision');
  const history=Array(21).fill(pose(arena));
  for (let m=segment.at;m<n;m++) {
    arena.step(rec.ticks[m].commands);
    if (arena.tick%3===0 && arena.tick>=tick-60) {
      history.shift(); history.push(pose(arena));
    }
  }
  if (stateHash(replayState(arena))!==row.before) throw Error('Different starting state '+n);
  const rng=()=>stream(rec.meta.seed,row.segment,tick,side);
  const validCount=Math.min(21,1+tick/3);
  if (row.sources[i]==='H1') {
    const plan=h1(history,side,rng(),{validCount,extra:getExtra(arena)});
    if (!compatible(command(plan,i,0),row.commands[i])) throw Error('H1 parity failed '+n);
  }
  const policy=adapter.start(side===0);
  const random=rng(), frames=[flatten(arena)], kicks=[], contacts=[], walls=[];
  let plan, stopReason='window';
  for(let t=0;t<45;t++) {
    const recorded=rec.ticks[n+t];
    if (!recorded || recorded.segment!==row.segment || recorded.kind!=='step') {
      stopReason='end'; break;
    }
    const phase=t%3;
    if (!phase) {
      if (t) {
        history.shift(); history.push(pose(arena));
        for (let j=0;j<4;j++) random();
      }
      plan=policy(history,side,random,{validCount:Math.min(21,validCount+t/3),extra:getExtra(arena)});
    }
    const inputs=recorded.commands.slice();
    inputs[i]=command(plan,i,phase);
    const goal=arena.step(inputs);
    const e=arena.lastStepEvents;
    frames.push(flatten(arena));
    for (const k of e.kicks) kicks.push([t,Number(k.playerId.at(-1))]);
    if (e.contactPlayerId) contacts.push([t,Number(e.contactPlayerId.at(-1))]);
    if (e.rebounded) walls.push(t);
    if (goal) {stopReason='goal'; break;}
  }
  return {k:row.active-1,i,source:row.sources[i],frames,kicks,contacts,walls,stopReason};
}

mkdirSync(opts.out,{recursive:true});
for (const date of recordings) {
  const f='megaball-manual-'+date;
  const raw=readFileSync(join(opts.folder,f+'.json')), record=JSON.parse(raw);
  const legacy=record.meta.versions['./js/gameplay.js']!==botAssets.versions['./js/gameplay.js'];
  const oldModule = name=>import(pathToFileURL(resolve(opts.legacy,name)));
  const verify=legacy ? (await oldModule('replay_verify.js')).verifyReplay : verifyReplay;
  const engine=legacy ? (await oldModule('arena.js')).createArena : currentEngine;
  await verify(record);
  const cases=[];
  for(const [n,row] of record.ticks.entries()) {
    const hits=row.physicalEvents?.kicks;
    if(row.kind!=='step' || hits?.length!==1) continue;
    const i=Number(hits[0].playerId.at(-1));
    if (row.sources[i]==='human') continue;
    cases.push(branch(record,n,engine,i));
  }
  const report={weights:sha(bytes),record:sha(raw),legacy,cases};
  writeFileSync(join(opts.out,f+'.json'),JSON.stringify(report));
  console.log(date,cases.length,'isolated single kicks',cases.filter(s=>s.kicks.some(([t,a])=>!t && a===s.i)).length,'same-tick kicks');
}
