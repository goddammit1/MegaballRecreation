// Compare production modules with the user-approved offline build under identical inputs.
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { createMatch } from '../prototype/js/match.js';
import { DT, physics } from '../prototype/js/arena.js';
import { displayBall } from '../prototype/js/gameplay.js';

const html = readFileSync(new URL('../player-study/weight-study/Weight-Play.html', import.meta.url), 'utf8');
const src = html.split('<script type="module">')[1];
const bundle = src.slice(0, src.indexOf('const $ ='));
const approved = runInNewContext(
  "const window=globalThis;\n" + bundle + `
  const preset = PRESETS.find(p => p.id === 'm8_e25');
  applyTuning(preset);
  ({ createMatch, createFixedDisplayBall, DT, physics })`,
  {},
);

function rng(seed = 642) {
  return () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296;
}

function compare(format, seed, ticks, randomize) {
  const random = rng(seed ^ 0xabcdef);
  let remaining = 0, commands = {};
  const match = createMatch(format, true, 120, rng(seed));
  const ref = approved.createMatch(format, true, 120, rng(seed));
  const refDisplay = approved.createFixedDisplayBall();
  for (let i = 0; i < ticks; i++) {
    if (randomize && remaining-- <= 0) {
      const wasCharging = commands.charging;
      remaining = Math.floor(random() * 110);
      commands = {
        x: Math.floor(random() * 3) - 1, y: Math.floor(random() * 3) - 1,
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
    const previous = { x: match.arena.ball.x, y: match.arena.ball.y, tick: match.arena.tick };
    const refPrev = { x: ref.arena.ball.x, y: ref.arena.ball.y, tick: ref.arena.tick };
    ref.step(input);
    match.step(input);
    const expected = refDisplay(refPrev, ref, approved.DT, approved.physics.DAMPING);
    const displayed = displayBall(previous, match, DT, physics.DAMPING);
    const label = format + ' seed ' + seed + ' tick ' + i;
    assert.equal(match.phase, ref.phase, label);
    assert.deepEqual({ ...ref.score }, match.score, label);
    assert.equal(displayed.x, expected.x, label + ' display x');
    assert.equal(displayed.y, expected.y, label + ' display y');
    for (const [j, body] of [match.arena.ball, ...match.arena.players].entries()) {
      const other = j ? ref.arena.players[j - 1] : ref.arena.ball;
      for (const key of ['x', 'y', 'vx', 'vy', 'stamina', 'charge']) {
        assert.equal(body[key], other[key], label + ' ' + key);
      }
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
