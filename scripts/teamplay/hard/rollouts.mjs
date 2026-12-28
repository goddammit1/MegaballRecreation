// Fresh, local simulations on the installed 3v3 rules. No archives or human replays.
import { readFileSync } from 'node:fs';
import { Worker, parentPort } from 'node:worker_threads';
import { setPriority, constants } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

export const root = fileURLToPath(new URL('../../../', import.meta.url));
export const work = resolve(root, 'scratch/h1_hard');
export const load = path => JSON.parse(readFileSync(resolve(root, path),'utf8'));
export const digest = path => createHash('sha256').update(readFileSync(resolve(root,path))).digest('hex');
export const base = 'prototype/js/h1';
export const sides = ['blue','red'];

export async function parallel(jobs, url, workers = 3) {
  setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL);
  if (!Number.isInteger(workers) || workers < 1 || workers > 8) throw Error('workers must be 1..8');
  const results = new Array(jobs.length);
  const started = Date.now();
  let next = 0, completed = 0;
  await Promise.all(Array.from({length:Math.min(workers,jobs.length)},()=>new Promise((done,fail)=>{
    const w = new Worker(new URL(url));
    function run() {
      if(next < jobs.length) w.postMessage({id:next, job:jobs[next++]});
      else w.postMessage(null);
    }
    w.on('message',({id,result})=>{
      results[id]=result;
      if(++completed%10===0 || completed===jobs.length) {
        console.error(completed+'/'+jobs.length+' '+((Date.now()-started)/1000).toFixed(1)+'s');
      }
      run();
    });
    w.on('error',fail);
    w.on('exit',code=>code ? fail(Error('worker '+code)) : done());
    run();
  })));
  return results;
}

export function worker(fn) {
  parentPort.on('message', async msg=>{
    if(msg===null) {parentPort.close(); return;}
    parentPort.postMessage({id:msg.id,result:await fn(msg.job)});
  });
}
