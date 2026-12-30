// For each on-policy state sample near, delayed and control alternatives.
// Score each with the actual contacts and ball integrator from the game.
import { isMainThread } from 'node:worker_threads';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parallel, worker } from '../hard/rollouts.mjs';
import { seeded } from '../../../prototype/js/h1_controller.js';
import { readScene } from '../../../prototype/js/freestyle/style.mjs';
import { proposals, VALUE_INPUTS } from '../../../prototype/js/freestyle/options.mjs';
import { list, readMatch, work } from './traces.mjs';
import { makeTrial, simulateChoice } from './teacher.mjs';

function pick(pool, random, n) {
  const copy = pool.slice();
  const result = [];
  while (copy.length && result.length<n) {
    const j = Math.floor(random()*copy.length);
    result.push(copy[j]);
    copy[j] = copy[copy.length-1];
    copy.pop();
  }
  return result;
}

function sample({file, out, budget, id}) {
  const {meta, frame, observation} = readMatch(file);
  const random = seeded((meta.seed*367 + id*1247521)>>>0);
  const rows = [], now = [], later = [], approach = [], free = [];
  for (let k=62; k<meta.frames-1; k++) {
    const r = frame(k);
    if (r[40] <= 60 || r[40]%3 || r[44]>=0) continue;
    const d = Array.from({length:6}, (_, i) => Math.hypot(r[4+i*6]-r[0],r[5+i*6]-r[1]));
    for (const side of [0,1]) {
      const best = Math.min(...d.slice(side*3,side*3+3));
      const actor = d.indexOf(best, side*3);
      if (best>132) continue;
      const rival = Math.min(...d.slice(3-side*3,6-side*3));
      const candidate = {k,side,actor};
      if (best<=62 && !r[9+6*actor]) (rival>118 ? free : now).push(candidate);
      else if (best<=82) later.push(candidate);
      else approach.push(candidate);
    }
  }
  const cases = [...pick(free,random,budget*.31), ...pick(now,random,budget*.31),
    ...pick(later,random,budget*.19), ...pick(approach,random,budget*.19)];
  let accepted = 0;
  for (const {k,side,actor} of cases) {
    const {history,extra,validCount} = observation(k);
    const scene = readScene(history,side,extra,validCount);
    const choices = proposals(scene,actor%3,random() < .47);
    const launch = choices.filter(o => o.release);
    if (!launch.length) continue;
    const rails = pick(launch.filter(o => o.rail), random, 2);
    const seen = new Set(rails);
    const rest = launch.filter(o => !seen.has(o));
    const options = [...rails, ...pick(rest.filter(o=>!o.delay),random,2),
      ...pick(rest.filter(o=>o.delay),random,Math.max(5, 7-rails.length)), ...pick(choices.filter(o => !o.release),random,3)];
    const snapshot = makeTrial(frame(k),actor,scene.flip);
    for (const opt of options) {
      const scores = simulateChoice(snapshot,opt);
      if (opt.input.length!==VALUE_INPUTS || scores.length!==12 ||
          !scores.every(Number.isFinite) || !opt.input.every(Number.isFinite)) throw Error('Bad labels');
      rows.push(accepted,...opt.input,...scores);
    }
    accepted++;
  }
  const data = Float32Array.from(rows);
  writeFileSync(join(out,id.toString().padStart(4,'0')+'.f32'),Buffer.from(data.buffer));
  return {id, seed:meta.seed, tags:meta.tags, accepted, count:data.length/(1+VALUE_INPUTS+12)};
}

if (isMainThread) {
  const {values:opts,positionals} = parseArgs({allowPositionals:true,options:{
    out:{type:'string',default:'labels'}, limit:{type:'string'}, workers:{type:'string',default:'4'},
    budget:{type:'string',default:'530'}
  }});
  const out = join(work,opts.out);
  mkdirSync(out,{recursive:true});
  const files=(positionals.length ? positionals : ['train','train2']).flatMap(list);
  const jobs=files.slice(0,Number(opts.limit||files.length)).map((file,id)=>({file,out,id,budget:+opts.budget}));
  const results=await parallel(jobs,import.meta.url,+opts.workers);
  writeFileSync(join(out,'sources.json'),JSON.stringify(results));
  console.log(results.length,'matches',results.reduce((a,r)=>a+r.accepted,0),'states',
    results.reduce((a,r)=>a+r.count,0),'choices');
} else worker(sample);
