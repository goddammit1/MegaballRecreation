// Compare production modules with the user-approved offline build under identical inputs.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { createMatch } from '../prototype/js/match.js';
import { DT, physics } from '../prototype/js/arena.js';
import { displayBall } from '../prototype/js/gameplay.js';

const html = readFileSync(new URL('../player-study/blind/Play.html', import.meta.url), 'utf8');
const src = html.split('<script type="module">')[1];
const bundle = src.slice(0, src.indexOf('const $=')) +
  src.slice(src.indexOf('function live('), src.indexOf('function view()'));
const approved = runInNewContext("const window=globalThis;"+bundle + "\nphysics.setReception('bounce'); ({createMatch,live})");
function rng() {
  let seed = 642;
  return () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
}

for (const format of ['solo', '1v1', '3v3']) {
  const match = createMatch(format, true, 120, rng());
  const ref = approved.createMatch(format, true, 120, rng());
  for (let i = 0; i < 1800; i++) {
    const input = {
      x: i % 240 < 170 ? 1 : -1,
      y: i % 300 < 220 ? 0 : (i % 300 < 260 ? -1 : 1),
      shift: i % 150 < 60,
      charging: i % 350 >= 280,
      action: i % 350 === 0 ? 'release' : i % 13 === 0 ? 'quick' : undefined
    };
    const previous = { ...match.arena.ball, tick: match.arena.tick };
    const last = { ball: { ...ref.arena.ball }, match: { arena: { tick: ref.arena.tick } } };
    ref.step(input);
    match.step(input);
    const expected = approved.live(last, { ...ref.arena, match: ref }).ball;
    const displayed = displayBall(previous, match, DT, physics.DAMPING);
    const label = format + ' tick ' + i;
    assert.equal(match.phase, ref.phase, label);
    assert.deepEqual({ ...ref.score }, match.score, label);
    assert.equal(displayed.x, expected.x, label);
    assert.equal(displayed.y, expected.y, label);
    for (const [j, body] of [match.arena.ball, ...match.arena.players].entries()) {
      const other = j ? ref.arena.players[j-1] : ref.arena.ball;
      for (const key of ['x','y','vx','vy','stamina','charge']) assert.equal(body[key], other[key], label+' '+key);
    }
  }
  console.log(format, '1800 ticks matched');
}
