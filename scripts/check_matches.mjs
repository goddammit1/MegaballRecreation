import assert from 'node:assert/strict';
import { createMatch } from '../prototype/js/match.js';
import { physics, DT } from '../prototype/js/arena.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM } from '../prototype/js/config.js';

function randomFrom(seed) {
  return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

const top = GOAL_TOP / FIELD.width + physics.BALL_RADIUS;
const bottom = GOAL_BOTTOM / FIELD.width - physics.BALL_RADIUS;
for (const direction of [-1, 1]) {
  for (const y of [top - 0.001, top + 0.001, bottom - 0.001, bottom + 0.001]) {
    const ball = { position: [direction > 0 ? 0.98 : 0.02, y], velocity: [direction * 0.5, 0], goal: { top, bottom } };
    const state = { ball, rebounds: 0 };
    physics.advanceBall(state, 0.1, [1, FIELD.height / FIELD.width]);
    if (y > top && y < bottom) {
      assert.equal(state.concedingTeam, direction > 0 ? 'red' : 'blue');
      assert.equal(state.rebounds, 0);
    } else {
      assert.equal(state.concedingTeam, undefined);
      assert.equal(state.rebounds, 1);
    }
  }
}

for (const format of ['1v1', '3v3']) {
  let botGoals = 0;
  for (const [human,seed] of [[true,8],[false,8],[false,42],[false,123]]) {
    const m = createMatch(format, human, 120, randomFrom(seed));
    assert.equal(m.arena.players.length, format === '1v1' ? 2 : 6);
    let active = 0, goals = 0, ticks = 0;
    const moved = new Set();
    while (m.phase !== 'finished') {
      assert.ok(++ticks < 30000);
      const { phase, remaining, arena } = m;
      const before = arena.players.map(p => [p.x, p.y]);
      m.step({ x: 0, y: -1, shift: true, action: 'quick' });
      if (phase === 'playing') {
        active++;
        assert.equal(m.remaining, remaining - 1);
        for (const [i, p] of arena.players.entries()) {
          assert.ok(Number.isFinite(p.x + p.y + p.vx + p.vy));
          if (p.x !== before[i][0] || p.y !== before[i][1]) moved.add(p.id);
        }
        if (human && active === 1) {
          assert.equal(arena.players[0].x, before[0][0]);
          assert.ok(arena.players[0].y < before[0][1]);
        }
        if (m.phase === 'goal') {
          goals++;
          assert.equal(m.delay, 3 / DT);
          assert.equal(m.score.blue + m.score.red, goals);
        }
      } else {
        assert.equal(m.remaining, remaining);
        if (phase === 'countdown') {
          assert.equal(arena.ball.x, FIELD.width / 2);
          assert.equal(arena.tick, 0);
        }
      }
    }
    assert.equal(m.seconds, 0);
    assert.equal(active, 120 / DT);
    assert.equal(moved.size, m.arena.players.length);
    assert.equal(ticks, active + (3 + 6 * goals) / DT);
    if (!human) botGoals += goals;
    const final = JSON.stringify(m);
    m.step({ x: 1 });
    assert.equal(JSON.stringify(m), final);
    console.log(format, human ? 'player' : 'bots', m.score);
  }
  // A single match can legitimately finish 0:0. Exercise scoring across seeds.
  assert.ok(botGoals > 0);
}
