import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {createRecorder, HZ, SECONDS} from '../prototype/js/recorder.js';
import {createMatch} from '../prototype/js/match.js';

const events = [];
const rec = createRecorder('1v1', e=>events.push(e));
const m = createMatch('1v1',true,120,()=>.5);
const {players,ball} = m.arena;
const [p,q] = players;
const record = n => {for (let i=0;i<n;i++) rec.record(m);};
p.x=ball.x-46; q.x=ball.x+46;
record(40);
m.phase='playing';
record(29);
assert.equal(events.length,0);
record(1);
assert.equal(events.length,1);
assert.equal(events[0].start,41);
assert.deepEqual(events[0].pair,['blue0','red1']);
const snap=rec.snapshot(true,'stadium');
assert.equal(snap.events[0].samples,30);
q.x+=100;
record(2);
q.x-=100;
record(5);
assert.equal(events.length,1);
q.x+=100;
record(3);
assert.equal(events[1].samples,35);
assert.equal(events[1].end,77);
assert.equal(snap.events[0].samples,30);
assert.equal(snap.frames.at(-1).players[1].x,q.x-100);
record(SECONDS*HZ);
assert.equal(rec.snapshot(true,'stadium').events.length,0);
ball.x=22.6;p.x=69;
record(35); // open goal mouth
assert.equal(events.length,2);
ball.y=p.y=125;
record(35);
assert.equal(events.length,3);
assert.equal(events[2].pair[1],'left');
m.phase='goal';
record(1);
assert.equal(events.length,4);

for (const format of ['1v1','3v3']) {
  const match=createMatch(format,false,120,()=>.45);
  const rec=createRecorder(format,()=>{});
  let n=0, markers=0;
  while (match.phase!=='finished') {
    const commands=match.step();
    rec.record(match,commands);
    n++;
    if (n%300===0) {
      const c=rec.snapshot(false,'stadium');
      if(c.events.length && !markers++ && process.argv[2]) writeFileSync(process.argv[2]+'/'+format+'.json',JSON.stringify(c));
    }
  }
  const clip=rec.snapshot(false,'stadium');
  assert.equal(clip.frames.length,HZ*SECONDS);
  assert.equal(clip.frames[0].tick,n-HZ*SECONDS+1);
  assert.equal(clip.frames.at(-1).phase,'finished');
  assert.equal(clip.frames.at(-1).ball.x,match.arena.ball.x);
  console.log(format,n,'ticks, sampled clips with markers:',markers);
}
