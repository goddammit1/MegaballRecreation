import * as solver from '../../lab/physics.js';
import { FIELD, BALL_RADIUS, GOAL_TOP, GOAL_BOTTOM } from './config.js';
import { stepPlayerMovement } from './player_movement.js';

export const physics = solver.default ?? globalThis.CourtPhysics;
export const DT = physics.DT;
const { width, height } = FIELD;
const radius = physics.PLAYER_RADIUS * width;
export const SPRINT_SECONDS = 1.7;
const goal = { top: GOAL_TOP / width + physics.BALL_RADIUS, bottom: GOAL_BOTTOM / width - physics.BALL_RADIUS };

function move(p, { x = 0, y = 0, shift, charging, action }) {
  if (!shift) p.sprintLocked = false;
  const sprint = shift && !p.sprintLocked && !charging && Boolean(x || y);
  if (sprint) {
    p.stamina -= DT / SPRINT_SECONDS;
    if (p.stamina < 1e-10) {
      p.stamina = 0;
      p.sprintLocked = true;
    }
  } else p.stamina = Math.min(1, p.stamina + DT / 2.4);

  const full = action === 'release' && p.charge >= 1;
  p.charge = charging ? Math.min(1, p.charge + DT) : 0;
  p.kickRing = charging ? (p.charge >= 1 ? 'super' : 'normal') : null;
  stepPlayerMovement(p, x, y, sprint, DT, 0);
  return action ? physics.KICK * (full ? 1.3 : 1) : 0;
}

// Equal-mass players share the correction and cancel relative closing speed.
function separate(players) {
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i], b = players[j];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      if (d >= 2 * radius) continue;
      const nx = d ? (b.x - a.x) / d : 1, ny = d ? (b.y - a.y) / d : 0;
      const impulse = Math.max(0, (a.vx - b.vx) * nx + (a.vy - b.vy) * ny) / 2;
      for (const p of [a, b]) {
        const sign = p === a ? -1 : 1;
        p.x = Math.min(width, Math.max(0, p.x + sign * nx * (radius - d / 2)));
        p.y = Math.min(height, Math.max(0, p.y + sign * ny * (radius - d / 2)));
        p.vx += sign * impulse * nx;
        p.vy += sign * impulse * ny;
      }
    }
  }
}

export function createArena(players) {
  const state = {
    ball: { position: [0.5, height / (2 * width)], velocity: [0, 0], goal },
    extents: [1, height / width], range: physics.RANGE, rebounds: 0
  };
  const ball = { x: width / 2, y: height / 2, r: BALL_RADIUS, vx: 0, vy: 0, speed: 0,
    lastKickTick: -Infinity, lastWallBounceTick: -Infinity };
  const bodies = players.map((p, i) => {
    Object.assign(p, { id: p.team + i, stamina: 1, charge: 0 });
    return { id: p.id, inset: 0, position: [0, 0], velocity: [0, 0] };
  });
  let tick = 0;

  function predictBallPath(dt, count, stride) {
    const copy = { ball: { position: [...state.ball.position], velocity: [...state.ball.velocity], goal }, rebounds: 0 };
    const path = [];
    for (let i = 1; i <= count * stride; i++) {
      physics.advanceBall(copy, dt, state.extents);
      if (i % stride === 0 || copy.concedingTeam) {
        path.push({ x: copy.ball.position[0] * width, y: copy.ball.position[1] * width,
          time: i * dt, concedingTeam: copy.concedingTeam });
      }
      if (copy.concedingTeam) break;
    }
    return path;
  }

  // The result is locked, but bodies coast during the goal banner.
  function afterGoal() {
    for (const p of players) {
      move(p, {});
      p.strikeFlash = null;
    }
    separate(players);
    const dir = state.concedingTeam === 'red' ? 1 : -1;
    ball.x += dir * Math.min(500, Math.abs(ball.vx)) * DT;
    ball.x = Math.min(width + FIELD.goalDepth - ball.r, Math.max(ball.r - FIELD.goalDepth, ball.x));
    ball.vx *= Math.exp(-4 * DT);
    ball.speed = Math.abs(ball.vx);
    ball.vy = 0;
  }

  function step(inputs) {
    if (!Array.isArray(inputs)) inputs = [inputs];
    tick++;
    const kicks = players.map((p, i) => move(p, inputs[i] ?? {}));
    separate(players);
    for (const [i, p] of players.entries()) {
      bodies[i].position = [p.x / width, p.y / width];
      bodies[i].velocity = [p.vx, p.vy];
    }
    const before = state.rebounds;
    state.lastContact = null;
    physics.stepArena(state, bodies, 0);
    if (state.rebounds !== before) {
      ball.lastWallBounceTick = tick;
      ball.lastWallKickerId = ball.lastKickPlayerId;
    }
    for (const [i, body] of bodies.entries()) {
      const p = players[i];
      p.x = body.position[0] * width;
      p.y = body.position[1] * width;
      [p.vx, p.vy] = body.velocity;
      if (state.lastContact === p.id) ball.lastTouchedBy = p.team;
      if (p.strikeFlash && (p.strikeFlash.progress += DT / 0.16) >= 1) p.strikeFlash = null;
      if (kicks[i] && !state.concedingTeam) {
        physics.kickBall(state, body, kicks[i]);
        if (state.kick.hit) {
          p.strikeFlash = { kind: kicks[i] > physics.KICK ? 'super' : 'normal', progress: 0 };
          ball.lastKickTick = tick;
          ball.lastKickPlayerId = p.id;
          ball.lastTouchedBy = p.team;
        }
      }
    }
    ball.x = state.ball.position[0] * width;
    ball.y = state.ball.position[1] * width;
    ball.vx = state.ball.velocity[0] * width;
    ball.vy = state.ball.velocity[1] * width;
    ball.speed = Math.hypot(ball.vx, ball.vy);
    return state.concedingTeam;
  }
  return { players, ball, step, afterGoal, predictBallPath, get tick() { return tick; } };
}
