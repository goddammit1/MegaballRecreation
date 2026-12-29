import assert from 'node:assert/strict';
import test from 'node:test';
import { DT, physics } from '../prototype/js/arena.js';
import { FIELD, PLAYER_RADIUS } from '../prototype/js/config.js';
import { displayBall, frameBall } from '../prototype/js/gameplay.js';
import { createMatch } from '../prototype/js/match.js';
import { replayState } from '../prototype/js/replay_record.js';

function ready(format = 'solo') {
  const m = createMatch(format, true, 120, Math.random, { seed: 6424091 });
  while (m.phase === 'countdown') m.step();
  const { ball, players: [p] } = m.arena;
  p.x = ball.x - 55;
  p.y = ball.y;
  return m;
}

function step(m, input = {}) {
  const { ball, tick } = m.arena;
  const before = { x: ball.x, y: ball.y, tick };
  m.step(input);
  return displayBall(before, m, DT, physics.DAMPING);
}

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + ' vs ' + b);

test('all formats ease into a shot over multiple ticks without reducing the impulse', () => {
  for (const format of ['solo', '1v1', '2v2', '3v3']) {
    const m = ready(format);
    const { ball } = m.arena;
    const dx = [];
    let x = ball.x;
    for (let i = 0; i < 5; i++) {
      const shown = step(m, { quick: i === 0 });
      if (!i) near(ball.vx, physics.KICK * FIELD.width);
      dx.push(shown.x - x);
      x = shown.x;
    }
    const full = physics.KICK * FIELD.width * DT;
    assert.ok(dx[0] > 0 && dx[0] < full * 0.3);
    for (let i = 1; i < 4; i++) {
      assert.ok(dx[i] > dx[i - 1] && dx[i] - dx[i - 1] < full * 0.4, format + ' ' + dx);
    }
    assert.ok(dx[4] > full * 0.9 && dx[4] < full);
  }
});

test('diagonal, reverse and charged shots stay on the flight line and settle onto the ball', () => {
  for (const hold of [0, 15, 61]) for (const angle of [0, Math.PI / 3, Math.PI, -Math.PI / 2]) {
    const m = ready();
    const { ball, players: [p] } = m.arena;
    const nx = Math.cos(angle), ny = Math.sin(angle);
    const start = { ...ball };
    p.x = ball.x - 55 * nx;
    p.y = ball.y - 55 * ny;
    for (let i = 0; i < hold; i++) step(m, { charging: true });
    const strength = hold >= 60 ? 1.3 : 1;
    let shown = step(m, { release: hold > 0, quick: !hold });
    near(ball.speed, strength * physics.KICK * FIELD.width);
    const lengths = [distance(shown, start)];
    for (let i = 1; i <= 16; i++) {
      const next = step(m);
      near((next.x - start.x) * ny, (next.y - start.y) * nx);
      assert.ok(distance(next, ball) <= 4.000001);
      lengths.push(distance(shown, next));
      shown = next;
    }
    assert.ok(lengths[0] < lengths[1] && lengths[1] < lengths[2] && lengths[2] < lengths[3]);
    assert.strictEqual(shown, ball);
  }
});

test('subframes advance during free flight and never change physics, even on repeated draws', () => {
  for (const hz of [60, 75, 90, 120, 144, 165, 240]) {
    const m = ready();
    step(m);
    let time = 0, kick = true;
    let x = m.arena.ball.x;
    const dx = [];
    for (let i = 0; i < Math.ceil(hz * 0.35); i++) {
      time += 1 / hz;
      if (time >= DT - 1e-12) {
        step(m, { quick: kick });
        kick = false;
        time = Math.max(0, time - DT);
      }
      const state = replayState(m.arena);
      const shown = frameBall(m, time);
      assert.deepEqual(frameBall(m, time), shown);
      assert.deepEqual(replayState(m.arena), state);
      if (!kick) dx.push(shown.x - x);
      x = shown.x;
    }
    assert.ok(dx.every(d => d > 0), hz + ' Hz, repeated or reversed motion');
    assert.ok(dx[0] < dx[1] && dx[1] < dx[2], hz + ' Hz, abrupt start');
  }
});

test('the first step stays consistent when a kick falls between screen refreshes', () => {
  for (const hz of [60, 75, 120, 144, 240]) {
    const interval = 1 / hz;
    for (const part of [0, 0.1, 0.5, 0.8, 0.999]) {
      const m = ready();
      step(m);
      const start = frameBall(m, DT - interval + interval * part).x;
      step(m, { quick: true });
      const first = frameBall(m, interval * part);
      const fraction = (first.x - start) / (m.arena.ball.speed * interval);
      assert.ok(fraction > 0.22 && fraction < 0.28, [hz, part, fraction].join(' '));
    }
  }
});

test('a running kick keeps the forward speed of a dribble', () => {
  const m = ready();
  for (let i = 0; i < 10; i++) step(m, { x: 1 });
  const start = m.arena.ball.x;
  const shown = step(m, { x: 1, quick: true });
  const carried = m.arena.ball.x - start;
  assert.ok(carried > 1);
  assert.ok(shown.x - start > carried && shown.x - start < carried + 3);
  const next = step(m, { x: 1 });
  assert.ok(next.x - shown.x > shown.x - start);
});

test('an immediate rebound stays inside the pitch and drops the launch correction', () => {
  const m = ready();
  const { ball, players: [p] } = m.arena;
  const wall = physics.INSET * FIELD.width;
  p.x = ball.x;
  p.y = ball.y + 55;
  step(m, { quick: true });
  for (let i = 0; i < 160 && ball.y > wall + 6; i++) step(m);
  assert.ok(ball.y <= wall + 6);
  p.y = ball.y + 55;
  step(m, { quick: true });
  assert.equal(ball.lastKickTick, m.arena.tick);
  for (let i = 0; i < 12; i++) assert.ok(frameBall(m, i * DT / 12).y >= wall - 1e-8);
  const rebound = step(m);
  assert.equal(ball.lastWallBounceTick, m.arena.tick);
  assert.strictEqual(rebound, ball);
  assert.ok(frameBall(m, DT / 2).y > ball.y);
});

test('a defender stops the visual lead and a passive deflection clears it', () => {
  const m = ready();
  const { ball, players: [p], ballRadius } = m.arena;
  step(m, { quick: true });
  p.x = ball.x + PLAYER_RADIUS + ballRadius + 5;
  const shown = frameBall(m, DT * 0.99);
  near(p.x - shown.x, PLAYER_RADIUS + ballRadius);
  const touched = step(m);
  assert.equal(m.arena.lastStepEvents.contactPlayerId, p.id);
  assert.strictEqual(touched, ball);
  assert.strictEqual(frameBall(m, DT * 0.5), ball);
});

test('misses, a restart and an opposite shot cannot inherit a previous launch', () => {
  const m = ready();
  const { ball, players: [p] } = m.arena;
  p.x -= 100;
  assert.strictEqual(step(m, { quick: true }), ball);
  assert.strictEqual(frameBall(m, DT * 0.7), ball);
  p.x = ball.x - 55;
  step(m, { quick: true });
  step(m);
  const fresh = ready();
  assert.strictEqual(frameBall(fresh, DT * 0.5), fresh.arena.ball);
  p.x = ball.x + 60;
  const returned = step(m, { quick: true });
  assert.ok(ball.vx < 0 && returned.x < ball.x);
  assert.ok(frameBall(m, DT * 0.75).x < returned.x);
});
