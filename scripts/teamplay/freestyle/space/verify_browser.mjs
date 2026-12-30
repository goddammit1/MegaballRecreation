import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { verifyReplay } from '../../../../prototype/js/replay_verify.js';
import { createReplayRecorder } from '../../../../prototype/js/replay_record.js';
import { createMatch } from '../../../../prototype/js/match.js';
import { makeTestFactory } from '../../../../prototype/js/freestyle/factory.mjs';
import { botAssets } from '../../../../prototype/js/node_bots.mjs';

const record=JSON.parse(readFileSync(process.argv[2]));
const {seed,botTags,seconds,human}=record.meta;
const weights=JSON.parse(readFileSync('prototype/js/freestyle/space/weights.json'));
const recorder=createReplayRecorder(record.meta);
const match=createMatch('3v3',human,seconds,undefined,{
  seed,botTags,recorder,defenderRole:'bot',preventDoubleKick:true,
  controllerFactory:makeTestFactory(botTags,human,seed,botAssets,weights)
});
assert.equal(human,false);
const verification=await verifyReplay(record);
assert.equal(verification.activeTicks,7200);
while (match.phase!=='finished') match.step({x:0,y:0,quick:false,release:false,shift:false,charging:false});
const replay=recorder.finish(match);
assert.equal(replay.final.liveTicks,record.final.liveTicks);
assert.equal(replay.final.totalTicks,record.final.totalTicks);
for (let q=0;q<replay.ticks.length;q++) {
  const a=replay.ticks[q], b=record.ticks[q];
  assert.deepEqual(a.commands,b.commands,'commands at '+q);
  assert.deepEqual(a.after,b.after,'trajectory at '+q);
}
console.log('Browser vs Node',verification);
