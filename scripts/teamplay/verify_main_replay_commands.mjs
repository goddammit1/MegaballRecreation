import assert from 'node:assert/strict';
import {createMatch} from '../../prototype/js/match.js';
import {createReplayRecorder,sealReplay} from '../../prototype/js/replay_record.js';
import {verifyReplay} from '../../prototype/js/replay_verify.js';
function rng(seed){let x=seed;return()=>{x^=x<<13;x^=x>>>17;x^=x<<5;return(x>>>0)/4294967296;};}
let tests=[];
for(const [format,seed] of [['3v3',65257],['1v1',73628],['3v3',112217]]){
 const botTags=['easy','hard'];
 const rec=createReplayRecorder({source:'synthetic',seed,format,human:true,preventDoubleKick:true,botTags});
 const match=createMatch(format,true,120,rng(seed),{seed,botTags,preventDoubleKick:true,recorder:rec});
 let wall=0;
 while(match.phase!=='finished'){
   const t=wall++;
   if(wall>24000)throw Error('match did not end');
   const input={x:t%400<200?1:-1,y:t%271<100?0:1,shift:t%180<80,charging:t%310>130&&t%310<200,quick:t%47===0,release:t%310===200};
   if(t===500){rec.mark('pause',match);const snap=rec.snapshot(match);assert(!snap.complete);assert((await verifyReplay(await sealReplay(snap))).verified);rec.mark('resume',match);}
   match.step(input);
 }
 const record=rec.finish(match,'finish');assert(record.complete);
 for(const row of record.ticks)assert.deepEqual(row.sources,match.botSources());
 const sealed=await sealReplay(record);
 const result=await verifyReplay(sealed);
 assert.equal(result.activeTicks,7200);
 assert(record.ticks.some(r=>r.requestedHuman.quick)&&record.ticks.some(r=>r.requestedHuman.release)&&record.ticks.some(r=>r.requestedHuman.shift));
 if(!tests.length){
  const corrupt=structuredClone(sealed);corrupt.ticks[1].commands[0].x+=1;
  await assert.rejects(verifyReplay(corrupt),/integrity/);
  const recMut=structuredClone(sealed);recMut.ticks[1].after.ball[0]+=1;
  await assert.rejects(verifyReplay(recMut,{requireIntegrity:false}),/trajectory/);
 }
 tests.push({format,seed,...result,actualKicks:record.ticks.reduce((n,r)=>n+(r.physicalEvents?.kicks?.length||0),0),goalTicks:record.ticks.filter(r=>r.kind==='stepGoal').length});
 console.log(JSON.stringify(tests.at(-1)));
}
assert(tests.some(r=>r.goals>0&&r.goalTicks>0));
console.log(JSON.stringify({ok:true,tests}));
