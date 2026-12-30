import { isMainThread } from 'node:worker_threads';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parallel, worker } from '../../hard/rollouts.mjs';
import { seeded } from '../../../../prototype/js/h1_controller.js';
import { readScene } from '../../../../prototype/js/freestyle/style.mjs';
import { proposals, VALUE_INPUTS } from '../../../../prototype/js/freestyle/options.mjs';
import { list, readMatch, work } from '../traces.mjs';
import { makeTrial, simulateChoice } from '../teacher.mjs';
import { spaceTargets } from './targets.mjs';

function draw(pool, n, random) {
  const z = pool.slice(), out = [];
  while (z.length && out.length<n) {
    const j = Math.floor(random()*z.length);
    out.push(z[j]);
    z[j] = z[z.length-1];
    z.pop();
  }
  return out;
}

function sample({file, out, id, budget}) {
  const {meta, frame, observation} = readMatch(file);
  const random = seeded((meta.seed*367+id*1247521)>>>0);
  const rows = [], situations = [[],[],[],[]];
  for (let k=62;k<meta.frames-1;k++) {
    const r=frame(k);
    if (r[40]<=60 || r[40]%3 || r[44]>=0) continue;
    const d=Array.from({length:6},(_,i)=>Math.hypot(r[4+i*6]-r[0],r[5+i*6]-r[1]));
    for (const side of [0,1]) {
      const best=Math.min(...d.slice(side*3,side*3+3));
      const actor=d.indexOf(best,side*3);
      if (best>132) continue;
      const rival=Math.min(...d.slice(3-side*3,6-side*3));
      const category=best<=62 && !r[9+6*actor] ? +(rival<118) : best<=82 ? 2 : 3;
      situations[category].push({k,side,actor});
    }
  }
  const cases=situations.flatMap((rows,j)=>draw(rows,budget*[.32,.30,.2,.18][j],random));
  let accepted=0;
  for (const {k,side,actor} of cases) {
    const {history,extra,validCount}=observation(k);
    const scene=readScene(history,side,extra,validCount);
    const plans=proposals(scene,actor%3,random()<.47);
    if (!plans.some(p=>p.release)) continue;
    // Over-sample narrow lanes behind a runner, without changing the label
    // if the ball misses. Index 59 is the visible moving-body lane feature.
    const risky=draw(plans.filter(p=>p.release && p.input[59]>.12),2,random);
    const rest=plans.filter(p=>!risky.includes(p));
    const options=[...risky,...draw(rest.filter(p=>!p.delay),2,random),
      ...draw(rest.filter(p=>p.delay && p.release),7-risky.length,random),
      ...draw(rest.filter(p=>!p.release),3,random)];
    const snapshot=makeTrial(frame(k),actor,scene.flip);
    for (const plan of options) {
      const {z}=simulateChoice(snapshot,plan,true);
      const scores=spaceTargets(z,snapshot);
      if (plan.input.length!==VALUE_INPUTS || scores.length!==12 ||
          !scores.every(Number.isFinite) || !plan.input.every(Number.isFinite)) throw Error('Bad labels');
      rows.push(accepted,...plan.input,...scores);
    }
    accepted++;
  }
  const data=Float32Array.from(rows);
  writeFileSync(join(out,id.toString().padStart(4,'0')+'.f32'),Buffer.from(data.buffer));
  return {id,seed:meta.seed,tags:meta.tags,accepted,count:data.length/(1+VALUE_INPUTS+12),sha:meta.sha};
}

if (isMainThread) {
  const {values: opts,positionals}=parseArgs({allowPositionals:true,options:{
    out:{type:'string',default:'space/labels'},workers:{type:'string',default:'3'},
    budget:{type:'string',default:'695'}
  }});
  const out=join(work,opts.out);
  mkdirSync(out,{recursive:true});
  const files=(positionals.length ? positionals : ['train','train2','train4']).flatMap(list);
  const jobs=files.map((file,id)=>({file,out,id,budget:+opts.budget}));
  const results=await parallel(jobs,import.meta.url,+opts.workers);
  writeFileSync(join(out,'sources.json'),JSON.stringify(results));
  console.log(results.length,'matches',results.reduce((a,r)=>a+r.accepted,0),'states',
    results.reduce((a,r)=>a+r.count,0),'choices');
} else worker(sample);
