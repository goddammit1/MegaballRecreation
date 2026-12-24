import assert from 'node:assert/strict';
import spec from '../data/megaball_physics_v1.json' with { type: 'json' };
import { createArena, DT } from '../prototype/js/arena.js';
import { FIELD, PLAYER_MOVEMENT } from '../prototype/js/config.js';
import { QUICK_KICK } from '../prototype/js/gameplay.js';

const center = FIELD.width / 2;
const scale = FIELD.width / spec.reference_field_width_px;
const idle = { x: 0, y: 0 };
const quick = { ...idle, action: 'quick' };
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b);
const player = offset => ({
  x: center + offset * scale, y: FIELD.height / 2, vx: 0, vy: 0, sprintTrail: [],
  runSpeed: PLAYER_MOVEMENT.runSpeed, sprintSpeed: PLAYER_MOVEMENT.sprintSpeed
});
const damping = spec.ball_damping_s_inverse;
const travel = velocity => FIELD.width * velocity * -Math.expm1(-damping * DT) / damping;
const kick = QUICK_KICK;
const chargeBase = spec.kick_velocity_increment_field_per_s;
const range = spec.kick_range_center_distance_ref_px;
near(DT, 1 / spec.step_hz);

for (const distance of [range, range + 0.01]) {
  const arena = createArena([player(-distance)]);
  arena.step(quick);
  arena.step(idle);
  near(arena.ball.x, center + (distance <= range ? travel(kick) : 0));
}

const double = createArena([player(-48)]);
double.step(quick);
double.step(quick);
double.step(idle);
near(double.ball.x, center + travel(kick) * (2 + Math.exp(-damping * DT)));

for (const ticks of [0, 1, 30, 59, 60, 90]) {
  const charged = createArena([player(-50)]);
  for (let i = 0; i < ticks; i++) charged.step({ ...idle, charging: true });
  near(charged.ball.x, center);
  charged.step({ ...idle, action: 'release' });
  near(charged.players[0].charge, 0);
  charged.step(idle);
  near(charged.ball.x, center + travel(chargeBase * (ticks >= 60 ? 1.3 : 1)));
}

const players = [-50, -190, -270, 100, 190, 270].map(player);
const group = createArena(players);
group.step(quick);
group.step(idle);
near(group.ball.x, center + travel(kick));
for (let i = 0; i < 10; i++) group.step(idle);
assert.ok(players[3].vx > 0);

const runner = player(-400);
const sprint = createArena([runner]);
const drainTicks = Math.ceil(1.4699272967614017 / DT);
for (let i = 1; i < drainTicks; i++) sprint.step({ x: 0, y: -1, shift: true });
assert.ok(runner.stamina > 0);
sprint.step({ x: 0, y: -1, shift: true });
near(runner.stamina, 0);
sprint.step(idle);
near(runner.stamina, DT / 1.99603043334436);
sprint.step({ x: 0, y: 1, shift: true });
near(runner.stamina, 0);
console.log('Arena checks passed.');
