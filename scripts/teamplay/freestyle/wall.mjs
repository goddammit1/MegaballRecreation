// Distil second-touch alternatives for the same launch on the side rail.
import { isMainThread } from 'node:worker_threads';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parallel, worker } from '../hard/rollouts.mjs';
import { seeded } from '../../../prototype/js/h1_controller.js';
import { readScene } from '../../../prototype/js/freestyle/style.mjs';
import { proposals, WALL_INPUTS, wallInput } from '../../../prototype/js/freestyle/options.mjs';
import { list, readMatch, work } from './traces.mjs';
import { makeTrial, simulateChoice } from './teacher.mjs';

function sample({file,out,id,budget}) {
  const {meta,frame,observation}=readMatch(file);
  const random=seeded(meta.seed*977+id*173);
  const rows=[];
  let positions=0, positive=0;
  for (let k=62;k<meta.frames-1;k++) {
    const row=frame(k);
    if (row[40]<=60 || row[40]%3 || row[44]>=0) continue;
    const nearSide=Math.abs(row[1])>=225;
    const nearCorner=Math.abs(row[0])>=490 && Math.abs(row[1])>=145;
    if (!nearSide && !nearCorner) continue;
    const d=Array.from({length:6},(_,i)=>Math.hypot(row[4+6*i]-row[0],row[5+6*i]-row[1]));
    for (const side of [0,1]) {
      const best=Math.min(...d.slice(3*side,3*side+3));
      const actor=d.indexOf(best,3*side);
      if (best>121 || Math.min(...d.slice(3-3*side,6-3*side))<58) continue;
      const {history,extra,validCount}=observation(k);
      const scene=readScene(history,side,extra,validCount);
      const plans=proposals(scene,actor%3,random()<.45).filter(p=>p.rail && (p.rail.corner || p.rail.kx > -210));
      if (!plans.length) continue;
      const trial=makeTrial(row,actor,scene.flip);
      positions++;
      const pool=plans.map(p=>[p,random()+(p.delay===0 ? .35 : 0)+
        (p.rail.corner ? .55 : 0)+
        (p.rail.ky>300 && p.rail.kx<260 && p.rail.kx>-180 ? .55 : 0)+
        (p.rail.kx<330 && p.rail.kx>0 ? .3 : 0)]).sort((a,b)=>b[1]-a[1]);
      for (const [plan] of pool.slice(0,budget)) {
        const input=wallInput(plan);
        const scores=Array.from({length:9},(_,d)=>simulateChoice(trial,plan,false,d));
        if (input.length!==WALL_INPUTS || !input.every(Number.isFinite) ||
            !scores.every(x=>Number.isFinite(x) && x>=0 && x<=1)) throw Error('Bad recovery example');
        if (Math.max(...scores)>.35) positive++;
        rows.push(...input,...scores);
      }
    }
  }
  writeFileSync(join(out,id.toString().padStart(4,'0')+'.f32'),Buffer.from(Float32Array.from(rows).buffer));
  return {id,seed:meta.seed,tags:meta.tags,positions,positive,count:rows.length/(WALL_INPUTS+9)};
}

if (isMainThread) {
  const {values:opts,positionals}=parseArgs({allowPositionals:true,options:{
    out:{type:'string',default:'wall-labels'},limit:{type:'string'},workers:{type:'string',default:'4'},
    budget:{type:'string',default:'6'}
  }});
  const out=join(work,opts.out);
  mkdirSync(out,{recursive:true});
  const files=(positionals.length ? positionals : ['train','train2','train4']).flatMap(list);
  const jobs=files.slice(0,Number(opts.limit||files.length)).map((file,id)=>({file,out,id,budget:+opts.budget}));
  const results=await parallel(jobs,import.meta.url,+opts.workers);
  writeFileSync(join(out,'sources.json'),JSON.stringify(results));
  console.log(results.length,'games',results.reduce((a,r)=>a+r.positions,0),'positions',
    results.reduce((a,r)=>a+r.count,0),'launches',results.reduce((a,r)=>a+r.positive,0),'viable');
} else worker(sample);
