import assert from 'node:assert/strict';
import test from 'node:test';
import { DT, physics } from '../prototype/js/arena.js';
import { FIELD, PLAYER_RADIUS } from '../prototype/js/config.js';
import { createDisplayBall, displayBall } from '../prototype/js/gameplay.js';
import { createMatch } from '../prototype/js/match.js';
import { GameRenderer } from '../prototype/js/renderer.js';
import { replayState } from '../prototype/js/replay_record.js';

const views = new WeakMap();
const frameBall = (m, elapsed) => views.get(m).sampleView(elapsed).ball;
const travel = -Math.expm1(-physics.DAMPING * DT) / physics.DAMPING;

function ready(format = 'solo') {
  const m = createMatch(format, true, 120, Math.random, { seed: 6424091 });
  while (m.phase === 'countdown') m.step();
  const { ball, players: [p] } = m.arena;
  p.x = ball.x - 55;
  p.y = ball.y;
  const view = Object.assign(Object.create(GameRenderer.prototype), { panX: 0, panY: 0 });
  view.updateMatch(m, ball);
  views.set(m, view);
  return m;
}

function step(m, input = {}) {
  const { ball, tick } = m.arena;
  const before = { x: ball.x, y: ball.y, tick };
  m.step(input);
  const shown = displayBall(before, m, DT, physics.DAMPING);
  views.get(m).updateMatch(m, shown, DT);
  return shown;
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
    // Recorded 60 Hz positions from the pre-AI match (b666310).
    assert.deepEqual(dx.map(n => +n.toFixed(2)), [2.96, 7.64, 8.04, 8.18, 8.17], format);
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
    assert.ok(dx[0] < dx[Math.ceil(hz / 60)], hz + ' Hz, abrupt start');
  }
});

test('a different screen phase cannot front-load or interrupt a clean launch', () => {
  for (const hz of [60, 75, 90, 120, 144, 165, 240]) {
    const interval = 1 / hz;
    for (const part of [0, 0.1, 0.5, 0.8, 0.999]) {
      const m = ready();
      step(m);
      let t = DT - interval + interval * part;
      let x = frameBall(m, t).x;
      const steps = [];
      while (steps.length < Math.ceil(3 * hz / 60)) {
        t += interval;
        if (t >= DT - 1e-12) {
          step(m, { quick: !steps.length });
          t = Math.max(0, t - DT);
        }
        const shown = frameBall(m, t);
        steps.push(shown.x - x);
        x = shown.x;
      }
      const first = 0.33 * physics.KICK * FIELD.width * travel * interval / DT;
      if (hz % 60 === 0) near(steps[0], first);
      assert.ok(steps[0] > 0 && steps[0] <= first + 1e-7);
      assert.ok(steps.every((d, i) => !i || d >= steps[i - 1] - 1e-7), [hz, part, steps].join(' '));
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
  const halfTravel = -Math.expm1(-physics.DAMPING * DT / 2) / physics.DAMPING;
  near(frameBall(m, DT / 2).y, ball.y + ball.vy * halfTravel);
  assert.ok(frameBall(m, DT / 2).y > ball.y);
  const y = ball.y;
  assert.ok(step(m).y > y);
});

test('a passive reception keeps the correction through the forward step and drops it on reversal', () => {
  const m = ready();
  const { ball, players: [p], ballRadius } = m.arena;
  const start = ball.x;
  const kick = step(m, { quick: true });
  p.x = ball.x + PLAYER_RADIUS + ballRadius + 5;
  near(frameBall(m, DT * 0.99).x, kick.x);
  const touched = step(m);
  assert.equal(m.arena.lastStepEvents.contactPlayerId, p.id);
  assert.ok(ball.x > start && ball.vx < 0);
  near(touched.x - ball.x, (kick.x - start) * 0.55);
  near(frameBall(m, DT * 0.5).x, touched.x);
  assert.strictEqual(step(m), ball);
});

test('misses, a restart and an opposite shot cannot inherit a previous launch', () => {
  const m = ready();
  const { ball, players: [p] } = m.arena;
  p.x -= 100;
  assert.strictEqual(step(m, { quick: true }), ball);
  assert.deepEqual(frameBall(m, DT * 0.7), ball);
  p.x = ball.x - 55;
  step(m, { quick: true });
  step(m);
  const fresh = ready();
  assert.deepEqual(frameBall(fresh, DT * 0.5), fresh.arena.ball);
  p.x = ball.x + 60;
  const returned = step(m, { quick: true });
  assert.ok(ball.vx < 0);
  assert.strictEqual(returned, ball);
  near(frameBall(m, DT * 0.75).x, returned.x);
});

test('free flight follows the fractional physics time on high-refresh screens', () => {
  for (const hz of [120, 144, 240]) {
    const m = ready();
    step(m);
    let elapsed = 0, kicked = false, previous = m.arena.ball.x, checked = 0;
    for (let i = 0; i < Math.ceil(hz * 0.6); i++) {
      elapsed += 1 / hz;
      while (elapsed >= DT - 1e-12) {
        step(m, { quick: !kicked });
        kicked = true;
        elapsed = Math.max(0, elapsed - DT);
      }
      const state = replayState(m.arena);
      const ball = m.arena.ball, shown = frameBall(m, elapsed);
      assert.deepEqual(frameBall(m, elapsed), shown);
      assert.deepEqual(replayState(m.arena), state);
      assert.ok(shown.x >= previous - 1e-7, hz + ' Hz, reverse');
      previous = shown.x;
      // The launch animation retains its original first few ticks. Once
      // flight settles, compare with the current fractional time, not just
      // the last completed integer physics tick.
      if (m.arena.tick - ball.lastKickTick < 10 || ball.vx < 100) continue;
      const expected = ball.x - ball.vx * Math.expm1(-physics.DAMPING * elapsed) / physics.DAMPING;
      const lag = (expected - shown.x) / ball.vx;
      assert.ok(lag >= -1e-6 && lag <= 0.001, hz + ' Hz, lag ' + lag);
      checked++;
    }
    assert.ok(checked > 20);
  }
});

test('fractional prediction stops before an upcoming player contact', () => {
  const hz = 144, m = ready(), { ball, players: [p], ballRadius } = m.arena;
  let elapsed = 0, kicked = false;
  while (m.arena.tick < 16) {
    elapsed += 1 / hz;
    while (elapsed >= DT - 1e-12) {
      step(m, { quick: !kicked });
      kicked = true;
      elapsed = Math.max(0, elapsed - DT);
    }
    frameBall(m, elapsed);
  }
  // Place a receiver just ahead of the next free step. This is a geometric
  // fixture only, not a human movement command.
  p.x = ball.x + PLAYER_RADIUS + ballRadius + 14;
  p.y = ball.y;
  let sawContact = false;
  for (let i = 0; i < 40; i++) {
    elapsed += 1 / hz;
    while (elapsed >= DT - 1e-12) {
      step(m);
      elapsed = Math.max(0, elapsed - DT);
    }
    const before = replayState(m.arena);
    const shown = frameBall(m, elapsed);
    if (m.arena.lastStepEvents?.contactPlayerId != null) sawContact = true;
    assert.ok(distance(shown, p) >= PLAYER_RADIUS + ballRadius - 0.05, 'displayed ball goes through receiver');
    assert.deepEqual(replayState(m.arena), before);
  }
  assert.ok(sawContact);
});

test('kicking 1 px from the sideline keeps displayBall inside the pitch', () => {
  const m = ready();
  const { ball, players: [p] } = m.arena;
  const wall = physics.INSET * FIELD.width;
  p.x = ball.x;
  p.y = ball.y + 55;
  step(m, { quick: true });
  for (let i = 0; i < 200 && ball.y > wall + 2; i++) step(m);
  assert.ok(ball.y <= wall + 2);
  p.y = ball.y + 55;
  const shown = step(m, { quick: true });
  assert.equal(ball.lastKickTick, m.arena.tick);
  assert.ok(shown.y >= wall - 1e-8, `shown.y=${shown.y} < wall=${wall}`);
});

test('60 Hz browser rAF jitter stays smooth without lagging or rubber-banding', () => {
  const m = ready();
  step(m);
  let elapsed = 0, kicked = false, prevX = m.arena.ball.x;
  const jitters = [-0.6, 0.7, -0.7, 0.6, -0.4, 0.5, -0.8, 0.8, -0.5, 0.4];
  for (let f = 0; f < 40; f++) {
    elapsed += DT + jitters[f % jitters.length] / 1000;
    while (elapsed >= DT) {
      step(m, !kicked && f >= 3 ? { quick: true } : {});
      if (!kicked && f >= 3) kicked = true;
      elapsed -= DT;
    }
    const v = frameBall(m, elapsed);
    const b = m.arena.ball;
    if (kicked && f > 4) {
      const dx = v.x - prevX;
      assert.ok(dx > 4.0 && dx < 11.0, `60 Hz jitter step out of range at f=${f}: ${dx}`);
      const expected = b.x - b.vx * Math.expm1(-physics.DAMPING * elapsed) / physics.DAMPING;
      assert.ok(Math.abs(expected - v.x) < 1.0, `60 Hz jitter lag at f=${f}: ${expected - v.x}`);
    }
    prevX = v.x;
  }
});

test('144 Hz wall rebound and frame-drop recovery stay smooth without freezing', () => {
  const m = ready();
  const { ball, players: [p] } = m.arena;
  let elapsed = 0;
  const interval = 1 / 144;
  for (let w = 0; w < 10; w++) {
    elapsed += interval;
    while (elapsed >= DT - 1e-12) {
      step(m);
      elapsed = Math.max(0, elapsed - DT);
    }
    frameBall(m, elapsed);
  }
  for (let k = 0; k < 2; k++) {
    p.x = ball.x;
    p.y = ball.y + 55;
    step(m, { quick: true });
    for (let s = 0; s < 30 && ball.y > 90; s++) step(m);
  }
  p.y = 700;
  elapsed = 0;
  let prevY = ball.y, sawBounce = false;
  for (let f = 0; f < 40; f++) {
    const dt = f === 28 ? 0.035 : interval;
    elapsed += dt;
    while (elapsed >= DT - 1e-12) {
      step(m);
      elapsed = Math.max(0, elapsed - DT);
    }
    const v = frameBall(m, elapsed);
    if (ball.lastWallBounceTick === m.arena.tick) sawBounce = true;
    if (f > 0) {
      assert.ok(Math.abs(v.y - prevY) > 0.5, `freeze at f=${f}, dy=${v.y - prevY}`);
    }
    assert.ok(v.y >= physics.INSET * FIELD.width - 1e-7);
    prevY = v.y;
  }
  assert.ok(sawBounce);
});
