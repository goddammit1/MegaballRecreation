import assert from 'node:assert/strict';
import { physics as P } from '../prototype/js/arena.js';
import { replay } from '../prototype/js/reference.js';
import samples from '../prototype/reference.json' with { type: 'json' };
import snapshot from '../data/contact_2860.json' with { type: 'json' };

const separation = P.PLAYER_RADIUS + P.BALL_RADIUS;
const gap = (a, b) => Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]);
const tolerance = 0.01 / P.REFERENCE;

function verify(state, players) {
  for (const [i, p] of players.entries()) {
    assert.ok(gap(state.ball, p) >= separation - tolerance);
    for (const q of players.slice(0, i)) assert.ok(gap(p, q) >= 2 * P.PLAYER_RADIUS - tolerance);
  }
}

// A wall bounce on tick 2859 set up a second contact created during tick 2860.
const [, saved, input] = snapshot;
const forward = structuredClone(saved), bodies = structuredClone(input);
P.stepArena(forward, bodies);
verify(forward, bodies);
for (let i = 0; i < input.length; i++) {
  const state = structuredClone(saved);
  const players = structuredClone([...input.slice(i), ...input.slice(0, i)].reverse());
  P.stepArena(state, players);
  assert.deepEqual(state, forward);
  for (const p of players) assert.deepEqual(p, bodies.find(q => q.id === p.id));
}
// Verify the captured velocity sign under legacy M=2, e=0.30, R=9.8 params as well.
const legacySnap = structuredClone(saved);
legacySnap.contact = { restitution: 0.30, playerInverseMass: 0.5, separation: (35.7 + 9.8) / 1629.5 };
P.stepArena(legacySnap, structuredClone(input));
assert.ok(legacySnap.ball.velocity[1] < 0);

const player = (id, x, y, vx, vy) => ({ id, position: [x, y], velocity: [vx, vy], inset: 0 });
const world = (x, y) => ({
  ball: { position: [x, y], velocity: [0, 0] }, extents: [1, 0.5], rebounds: 0
});

// Two players continuously squeezing a stationary ball against each wall.
for (const axis of [0, 1]) for (const sign of [-1, 1]) for (const radial of [true, false]) {
  const s = world(0.5, 0.25);
  const wall = sign < 0 ? (axis === 0 ? P.END_INSET : P.INSET) : s.extents[axis] - (axis === 0 ? P.END_INSET : P.INSET);
  s.ball.position[axis] = wall;
  const players = [-1, 1].map(side => {
    const p = player(String(side), ...s.ball.position, 0, 0);
    p.position[axis] -= sign * 0.6 * separation;
    p.position[1-axis] += side * 0.8 * separation;
    return p;
  });
  for (let t = 0; t < 120; t++) {
    for (const p of players) {
      const distance = gap(p, s.ball);
      if (radial) {
        p.velocity = p.position.map((x, a) => 0.108 * (s.ball.position[a] - x) / distance);
      } else {
        // With a fixed diagonal drive the players roll around the ball.
        p.velocity[axis] = sign * 0.108;
        p.velocity[1-axis] = -Number(p.id) * 0.09;
      }
      for (let a = 0; a < 2; a++) p.position[a] += p.velocity[a] * P.DT;
    }
    P.stepArena(s, players);
    verify(s, players);
    if (radial) assert.ok(Math.abs(s.ball.position[axis] - wall) < tolerance);
    else if (Math.abs(s.ball.position[axis] - wall) > separation) break;
    assert.equal(s.rebounds, 0);
  }
  if (!radial) assert.ok(Math.abs(s.ball.position[axis] - wall) > separation);
}

// An isolated impact must not be damped by contacts elsewhere.
const alone = world(0.5, 0.25);
const busy = structuredClone(alone);
const striker = player('a', 0.5 - separation + 0.001, 0.25, 0.1, 0);
P.stepArena(busy, [structuredClone(striker), ...[0, 1, 2].map(i => player(String(i), 0.1 + i * 0.042, 0.2, 0, 0))]);
P.stepArena(alone, [striker]);
assert.deepEqual(alone.ball, busy.ball);
assert.ok(Math.abs(alone.ball.velocity[0] - 0.1 * (1 + P.CONTACT_RESTITUTION) / (1 + P.PLAYER_INVERSE_MASS)) < 1e-10);

// Dual-criterion verification across all contact presets:
// 1. Strict per-preset regression ceiling to catch accidental breakage.
// 2. Explicit video fidelity check vs legacy_lab (M=2, e=0.30, R=9.8 -> 11914 = 32.1 px);
//    match presets still fail to reproduce clip 11914 (~53-59 px) and log that gap openly.
const PRESET_PROFILES = [
  {
    id: 'legacy_lab (M=2, e=0.30, R=9.8)',
    contact: { restitution: 0.30, playerInverseMass: 0.5, ballRadiusPx: 9.8 },
    ceilings: { 9148: 17, 11874: 5, 11914: 33, 3288: 1 }
  },
  {
    id: 'm8_e25 (M=8, e=0.25, R=9.8)',
    contact: { restitution: 0.25, playerInverseMass: 0.125, ballRadiusPx: 9.8 },
    ceilings: { 9148: 8, 11874: 5, 11914: 60, 3288: 1 }
  },
  {
    id: 'm8_e15_r120 (M=8, e=0.15, R=12.0)',
    contact: { restitution: 0.15, playerInverseMass: 0.125, ballRadiusPx: 12.0 },
    ceilings: { 9148: 6.5, 11874: 5, 11914: 55, 3288: 1 }
  }
];

for (const profile of PRESET_PROFILES) {
  console.log(`\n=== ${profile.id} ===`);
  for (const sample of samples) {
    const rows = replay(sample, false, profile.contact);
    assert.deepEqual(rows, replay(sample, true, profile.contact));
    const test = sample.pair ? rows : rows.slice(1);
    const rms = Math.sqrt(test.reduce((sum, r) => sum + r.error ** 2, 0) / test.length);
    const ceiling = profile.ceilings[sample.start];
    const videoNote = sample.start === 11914 && rms > 33 ? ' [VIDEO GAP: >33 px vs legacy 32.1 px]' : '';
    console.log(`${sample.title} RMSE ${rms.toFixed(3)} px (ceiling < ${ceiling})${videoNote}`);
    assert.ok(rms < ceiling, `${profile.id} ${sample.start}: ${rms.toFixed(3)} >= ${ceiling}`);
    if (sample.start === 9148) assert.ok(new Set(rows.map(r => r.contact).filter(Boolean)).size >= 2);
    if (sample.start === 11874 || sample.start === 11914) assert.equal(rows.filter(r => r.rebound).length, 1);
    assert.equal(rows.filter(r => r.hit).length, sample.kicks.length);
  }
}
