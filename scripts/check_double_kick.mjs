// Run with node --test scripts/check_double_kick.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createArena, DT, physics } from '../prototype/js/arena.js';
import { FIELD, PLAYER_MOVEMENT } from '../prototype/js/config.js';
import { CONTACT_PRESETS, QUICK_KICK } from '../prototype/js/gameplay.js';
import { createMatch } from '../prototype/js/match.js';

const W = FIELD.width;
const quick = { quick: true };
const release = { release: true };
const hold = { charging: true };
const fullSpeed = physics.KICK * 1.3 * W;
const normalSpeed = QUICK_KICK * W;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} vs ${b}`);
const distance = (arena, p) => Math.hypot(arena.ball.x - p.x, arena.ball.y - p.y);
const player = (team, dx, dy = 0) => ({
  team, x: W / 2 + dx, y: FIELD.height / 2 + dy, vx: 0, vy: 0, sprintTrail: [],
  runSpeed: PLAYER_MOVEMENT.runSpeed, sprintSpeed: PLAYER_MOVEMENT.sprintSpeed
});
const arenaFor = (players, options = {}) => createArena(players, { preventDoubleKick: true, ...options });

test('keyboard flags work with either value of the switch', () => {
  for (const preventDoubleKick of [true, false]) {
    for (const [command, ticks, speed] of [
      [quick, 0, normalSpeed], [release, 20, physics.KICK * W], [release, 60, fullSpeed]
    ]) {
      const match = createMatch('solo', true, 120, () => 0.5, { preventDoubleKick });
      while (match.phase === 'countdown') match.step();
      for (let i = 0; i < ticks; i++) match.step(hold);
      match.step(command);
      assert.equal(match.arena.lastStepEvents.kicks.length, 1);
      near(match.arena.ball.vx, speed);
    }
    const a = arenaFor([player('blue', -48)], { preventDoubleKick });
    a.step(quick);
    a.step(quick);
    assert.equal(a.lastStepEvents.kicks.length, preventDoubleKick ? 0 : 1);
  }
});

test('the controller can explicitly request a normal shot even at full charge', () => {
  for (const action of ['quick', 'release']) {
    const a = arenaFor([player('blue', -50)]);
    for (let i = 0; i < 60; i++) a.step(hold);
    a.step({ action, charging: false });
    const kick = a.lastStepEvents.kicks[0];
    assert.equal(kick.kind, action === 'quick' ? 'quick' : 'super');
    near(a.ball.vx, action === 'quick' ? normalSpeed : fullSpeed);
  }
});

test('one E + Space impulse in either order, including the last tick before full charge', () => {
  for (const contact of Object.keys(CONTACT_PRESETS)) {
    for (const ticks of [0, 1, 30, 59, 60, 90]) {
      for (const [first, second] of [[{ ...release, ...quick }, {}], [release, quick], [{ ...hold, ...quick }, release]]) {
        const p = player('blue', -48);
        const a = arenaFor([p], { contact });
        for (let i = 0; i < ticks; i++) a.step(hold);
        a.step(first);
        const speed = ticks >= 60 ? fullSpeed : normalSpeed;
        near(a.ball.vx, speed);
        assert.equal(a.lastStepEvents.kicks.length, 1);
        a.step(second);
        assert.ok(distance(a, p) <= physics.RANGE, 'second input must be in range');
        assert.equal(a.lastStepEvents.kicks.length, 0);
        near(a.ball.vx, speed * Math.exp(-physics.DAMPING * DT));
        near(a.ball.x, W / 2 - speed * Math.expm1(-physics.DAMPING * DT) / physics.DAMPING);
      }
    }
  }
});

test('a fresh E press starts a new charge immediately, even in the release tick', () => {
  for (const sameTick of [false, true]) {
    const p = player('blue', -50);
    const a = arenaFor([p]);
    for (let i = 0; i < 60; i++) a.step(hold);
    a.step({ release: true, charging: sameTick });
    near(a.ball.vx, fullSpeed);
    near(p.charge, sameTick ? DT : 0);
    for (let i = sameTick ? 1 : 0; i < 60; i++) a.step(hold);
    assert.equal(p.charge, 1);
    assert.equal(a.ball.lastKickTick, 61);
    p.x = a.ball.x - 50;
    a.step(release);
    assert.equal(a.lastStepEvents.kicks[0]?.kind, 'super');
  }
});

test('a spent hold stays spent until release, but a missed quick kick does not consume it', () => {
  const p = player('blue', -80);
  const a = arenaFor([p]);
  for (let i = 0; i < 60; i++) a.step(hold);
  a.step({ ...hold, ...quick });
  assert.equal(p.charge, 1);
  p.x = a.ball.x - 50;
  a.step({ ...hold, ...quick });
  near(a.ball.vx, fullSpeed);
  for (let i = 0; i < 65; i++) a.step(hold);
  assert.equal(p.charge, 0);
  assert.equal(a.ball.lastKickTick, 62);
});

test('an opposing kick cannot unlock a blocked attempt earlier or later in the same tick', () => {
  for (const reverse of [false, true]) {
    const left = player('blue', -50), right = player('red', 60);
    const a = arenaFor(reverse ? [right, left] : [left, right]);
    a.step(a.players.map(p => p === left ? quick : {}));
    a.step([quick, quick]);
    assert.deepEqual(a.lastStepEvents.kicks.map(k => k.playerId), [right.id]);
    near(a.ball.vx, normalSpeed * (Math.exp(-physics.DAMPING * DT) - 1));
    a.step(a.players.map(p => p === left ? quick : {}));
    assert.deepEqual(a.lastStepEvents.kicks.map(k => k.playerId), [left.id]);
  }
});

test('simultaneous opponents are both locked, and a third player can still kick', () => {
  for (const reverse of [false, true]) {
    const left = player('blue', -55), right = player('red', 55), third = player('blue', 0, 55);
    const a = arenaFor(reverse ? [right, third, left] : [left, third, right]);
    a.step([quick, {}, quick]);
    assert.equal(a.lastStepEvents.kicks.length, 2);
    near(a.ball.vx, 0);
    a.step([quick, quick, quick]);
    assert.deepEqual(a.lastStepEvents.kicks.map(k => k.playerId), [third.id]);
    near(a.ball.vy, -normalSpeed);
  }
});

test('a shuffled replay preserves the exact impulse sequence for a three-way kick', () => {
  const match = createMatch('2v2', false, 120, () => 0.5);
  const offsets = [[-55, 0], [-200, 0], [35, 43], [29, -45]];
  const roster = match.arena.players.map((p, i) => ({ ...p, ...player(p.team, ...offsets[i]) }));
  function replay(reverse, preventDoubleKick) {
    const players = structuredClone(roster);
    if (reverse) players.reverse();
    const a = arenaFor(players, { preventDoubleKick });
    a.step(players.map(() => ({ action: 'quick' })));
    assert.equal(a.lastStepEvents.kicks.length, 3);
    return a.lastStepEvents.kicks.map(({ playerX, playerY, postVx, postVy }) =>
      [playerX, playerY, postVx, postVy]);
  }
  const expected = replay(false, false);
  assert.deepEqual(replay(false, true), expected);
  assert.deepEqual(replay(true, true), expected);
});

test('a weaker simultaneous passive touch unlocks the original kicker', () => {
  const p = player('blue', -60), q = player('red', 60), r = player('red', 0, -49.5);
  const a = arenaFor([p, q, r]);
  const chase = { y: 1, shift: true };
  for (let i = 0; i < 60; i++) a.step([{}, hold, {}]);
  a.step([{}, release, chase]);
  a.step([quick, {}, chase]);
  assert.equal(a.lastStepEvents.kicks[0]?.playerId, p.id);
  a.step([{}, {}, chase]);
  assert.equal(a.lastStepEvents.contactPlayerId, p.id, 'the strongest touch still drives stats');
  assert.ok(r.vx > 0 && Math.abs(distance(a, r) - 47.5) < 0.01, 'other player received recoil');
  a.step([quick, {}, {}]);
  assert.equal(a.lastStepEvents.kicks[0]?.playerId, p.id);
});

test('exiting the kick radius by a fraction of a pixel allows a fresh approach', () => {
  const p = player('blue', -70.9);
  const a = arenaFor([p, player('red', 50)]);
  a.step([{}, quick]);
  a.step([quick, {}]);
  assert.equal(a.lastStepEvents.kicks[0]?.playerId, p.id);
  a.step([]);
  assert.ok(distance(a, p) > physics.RANGE && distance(a, p) < physics.RANGE + 1);
  a.step([{ x: 1, quick: true }, {}]);
  assert.equal(a.lastStepEvents.kicks[0]?.playerId, p.id);
});

test('staying exactly at the boundary and an opponent missing do not lift the lock', () => {
  const p = player('blue', -48);
  const a = arenaFor([p, player('red', 200)]);
  a.step([quick, {}]);
  for (let i = 0; i < 4; i++) {
    const [next] = a.predictBallPath(DT, 1, 1);
    p.x = next.x - physics.RANGE;
    a.step([quick, quick]);
    near(distance(a, p), physics.RANGE);
    assert.equal(a.lastStepEvents.kicks.length, 0);
  }
});

test('a single kick with a passive contact keeps movement, ball motion and AI touch data identical', () => {
  for (const contact of Object.keys(CONTACT_PRESETS)) {
    const arenas = [true, false].map(preventDoubleKick =>
      arenaFor([player('blue', -52), player('red', 2, -44)], { contact, preventDoubleKick }));
    for (let t = 0; t < 180; t++) {
      const inputs = t === 0 ? [quick, {}] : [{ x: 1, shift: t < 90 }, { y: 1, charging: t < 60 }];
      for (const a of arenas) a.step(inputs);
      const [a, b] = arenas;
      if (t === 0) {
        assert.equal(a.lastStepEvents.kicks.length, 1);
        assert.equal(a.lastStepEvents.contactPlayerId, a.players[1].id);
      }
      assert.deepEqual(a.ball, b.ball);
      assert.deepEqual(a.lastStepEvents, b.lastStepEvents);
      for (const [i, p] of a.players.entries()) {
        for (const key of ['x', 'y', 'vx', 'vy', 'stamina', 'charge']) assert.equal(p[key], b.players[i][key]);
      }
    }
  }
});

test('during a goal banner, an old passive touch cannot re-enable E + Space', () => {
  // The opponent touches on the first step only. Both inputs stay within reach.
  const p = player('blue', -52), q = player('red', 2, -47);
  const a = arenaFor([p, q]);
  a.stepGoal([release, {}]);
  assert.equal(a.ball.lastKickTick, 1);
  near(distance(a, q), 47.5);
  const speed = a.ball.speed;
  a.stepGoal([quick, {}]);
  assert.ok(distance(a, q) > 47.51 && distance(a, p) < physics.RANGE);
  assert.equal(a.ball.lastKickTick, 1);
  near(a.ball.speed, speed * Math.exp(-physics.DAMPING * DT));
});

test('a post rebound allows an immediate follow-up without leaving kick range', () => {
  // Shoot and follow the straight line from the center to the upper-right post.
  const dx = W / 2 + FIELD.postOffset, dy = -FIELD.goalHeight / 2;
  const length = Math.hypot(dx, dy), x = dx / length, y = dy / length;
  const p = player('blue', -50 * x, -50 * y);
  const a = arenaFor([p]);
  a.step(quick);
  for (let t = 1; t <= 260; t++) {
    const walk = t <= 97 || t > 110;
    if (t === 260) {
      assert.equal(a.ball.lastKickTick, a.tick);
      assert.ok(distance(a, p) < physics.RANGE);
    }
    a.step({ x: walk ? x : 0, y: walk ? y : 0, shift: true, quick: t === 97 || t >= 259 });
  }
  assert.ok(a.lastStepEvents.rebounded);
  assert.ok(a.ball.y > FIELD.height / 2 + dy);
  assert.equal(a.lastStepEvents.kicks.length, 1);
});
