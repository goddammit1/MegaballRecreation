// Compare production modules with the user-approved offline build under identical inputs.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { createMatch } from '../prototype/js/match.js';
import { DT, physics, goal } from '../prototype/js/arena.js';
import { displayBall } from '../prototype/js/gameplay.js';

const html = readFileSync(new URL('../player-study/blind/Play.html', import.meta.url), 'utf8');
const src = html.split('<script type="module">')[1];
const bundle = src.slice(0, src.indexOf('const $=')) +
  src.slice(src.indexOf('function live('), src.indexOf('function view()'));
// Keep the approved movement, controller, kick and display logic. Both arenas
// need the same goal geometry and solver for their inputs to stay comparable.
const approved = runInNewContext("const window=globalThis;"+bundle.replace(/const goal = [{] top: GOAL_TOP.*?;/, "const goal = matchGoal;") + `
  physics.setReception('bounce');
  physics.advanceBall = current.advanceBall;
  physics.solveContacts = current.solveContacts;
  physics.stepArena = (state, players, kick) => {
    state.contact = { restitution: 0 };
    current.stepArena(state, players, kick);
  };
  ({createMatch,live})`, {current: physics, matchGoal: goal});
function rng(seed = 642) {
  return () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
}

function compare(format, seed, ticks, randomize) {
  const random = rng(seed ^ 0xabcdef);
  let remaining = 0, commands = {};
  const match = createMatch(format, true, 120, rng(seed));
  const ref = approved.createMatch(format, true, 120, rng(seed));
  for (let i = 0; i < ticks; i++) {
    if (randomize && remaining-- <= 0) {
      const wasCharging = commands.charging;
      remaining = Math.floor(random() * 110);
      commands = {
        x: Math.floor(random()*3)-1, y: Math.floor(random()*3)-1,
        shift: random() < 0.5, charging: !wasCharging && random() < 0.3,
        action: wasCharging ? 'release' : undefined
      };
    } else if (randomize) {
      commands.action = !commands.charging && random() < 0.05 ? 'quick' : undefined;
    }
    const input = randomize ? commands : {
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
    const label = format + ' seed ' + seed + ' tick ' + i;
    assert.equal(match.phase, ref.phase, label);
    assert.deepEqual({ ...ref.score }, match.score, label);
    // The old banner deliberately flattened vy. check_goals.mjs covers the new net.
    if (match.phase !== 'goal') {
      assert.equal(displayed.x, expected.x, label);
      assert.equal(displayed.y, expected.y, label);
    }
    for (const [j, body] of [match.arena.ball, ...match.arena.players].entries()) {
      if (!j && match.phase === 'goal') continue;
      const other = j ? ref.arena.players[j-1] : ref.arena.ball;
      for (const key of ['x','y','vx','vy','stamina','charge']) assert.equal(body[key], other[key], label+' '+key);
    }
  }
}

const stress = process.argv.includes('--stress');
for (const format of ['solo', '1v1', '3v3']) {
  compare(format, 642, 1800, false);
  if (stress) {
    for (let seed = 1; seed <= 48; seed++) compare(format, seed, 7200, true);
  }
  console.log(format, stress ? 1800 + 48 * 7200 : 1800, 'ticks matched');
}
