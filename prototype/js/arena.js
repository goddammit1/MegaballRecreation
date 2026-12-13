import * as solver from '../../lab/physics.js';
import { FIELD, BALL_RADIUS, GOAL_TOP, GOAL_BOTTOM } from './config.js';
import { stepPlayerMovement } from './player_movement.js';
import { SPRINT_SECONDS, RECOVERY_SECONDS, QUICK_KICK } from './gameplay.js';

export const physics = solver.default ?? globalThis.CourtPhysics;
export const DT = physics.DT;
const { width, height } = FIELD;
export { SPRINT_SECONDS };
export const goal = {
  top: GOAL_TOP / width, bottom: GOAL_BOTTOM / width,
  endInset: 19 / physics.REFERENCE,
  offset: FIELD.postOffset / width,
  postRadius: FIELD.postRadius / width,
  clearance: (FIELD.postRadius + BALL_RADIUS) / width
};

function move(p, { x = 0, y = 0, shift, charging, action }, ball) {
  if (!shift) p.sprintLocked = false;
  const sprint = shift && !p.sprintLocked && !charging && Boolean(x || y);
  if (sprint) {
    p.stamina -= DT / SPRINT_SECONDS;
    if (p.stamina < 1e-10) {
      p.stamina = 0;
      p.sprintLocked = true;
    }
  } else p.stamina = Math.min(1, p.stamina + DT / RECOVERY_SECONDS);

  const full = action === 'release' && p.charge >= 1;
  p.charge = charging ? Math.min(1, p.charge + DT) : 0;
  p.kickRing = charging ? (p.charge >= 1 ? 'super' : 'normal') : null;
  const carrying = ball && Math.hypot(p.x - ball.x, p.y - ball.y) <= physics.RANGE * width / physics.REFERENCE
    && x * (ball.x - p.x) + y * (ball.y - p.y) > 0;
  stepPlayerMovement(p, x, y, sprint, DT, 0, carrying, charging);
  if (action === 'quick') return QUICK_KICK;
  return action ? physics.KICK * (full ? 1.3 : 1) : 0;
}

export function createArena(players) {
  const state = {
    ball: { position: [0.5, height / (2 * width)], velocity: [0, 0], goal },
    contact: { restitution: 0 },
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
    syncBodies();
    physics.solveContacts(state, bodies, false);
    syncPlayers();
    rollIntoNet(DT);
    syncBall();
  }

  // Both axes travel for the same fraction of the tick. The first net
  // contact catches the whole ball, including a hit between two ticks.
  function rollIntoNet(dt) {
    const { position, velocity } = state.ball;
    const [vx, vy] = velocity;
    if (!vx && !vy) return;
    const travel = -Math.expm1(-physics.DAMPING * dt) / physics.DAMPING;
    const depth = (FIELD.postOffset + FIELD.goalDepth - BALL_RADIUS) / width;
    const side = Math.sqrt(goal.clearance ** 2 - goal.offset ** 2);
    const backX = vx > 0 ? 1 + depth : -depth;
    const sideY = vy > 0 ? goal.bottom - side : goal.top + side;
    const toBack = vx ? (backX - position[0]) / vx : Infinity;
    const toSide = vy ? (sideY - position[1]) / vy : Infinity;
    const contact = Math.max(0, Math.min(toBack, toSide));
    const step = Math.min(travel, contact);
    position[0] += vx * step;
    position[1] += vy * step;
    const decay = contact <= travel ? 0 : Math.exp(-physics.DAMPING * dt);
    velocity[0] = vx * decay;
    velocity[1] = vy * decay;
  }

  function syncBodies() {
    for (const [i, p] of players.entries()) {
      bodies[i].position = [p.x / width, p.y / width];
      bodies[i].velocity = [p.vx, p.vy];
    }
  }

  function syncPlayers() {
    for (const [i, body] of bodies.entries()) {
      const p = players[i];
      p.x = body.position[0] * width;
      p.y = body.position[1] * width;
      [p.vx, p.vy] = body.velocity;
    }
  }

  function step(inputs) {
    if (!Array.isArray(inputs)) inputs = [inputs];
    tick++;
    const kicks = players.map((p, i) => move(p, inputs[i] ?? {}, ball));
    syncBodies();
    const before = state.rebounds;
    physics.stepArena(state, bodies, 0);
    syncPlayers();
    if (state.rebounds !== before) {
      ball.lastWallBounceTick = tick;
      ball.lastWallKickerId = ball.lastKickPlayerId;
    }
    for (const [i, body] of bodies.entries()) {
      const p = players[i];
      if (state.lastContact === p.id) ball.lastTouchedBy = p.team;
      if (p.strikeFlash && (p.strikeFlash.progress += DT / 0.16) >= 1) p.strikeFlash = null;
      if (kicks[i] && !state.concedingTeam) {
        physics.kickBall(state, body, kicks[i]);
        if (state.kick.hit) {
          p.strikeFlash = { kind: kicks[i] > QUICK_KICK ? 'super' : 'normal', progress: 0 };
          ball.lastKickTick = tick;
          ball.lastKickPlayerId = p.id;
          ball.lastTouchedBy = p.team;
        }
      }
    }
    if (state.goalRemainder > 0) rollIntoNet(state.goalRemainder);
    syncBall();
    return state.concedingTeam;
  }

  function syncBall() {
    ball.x = state.ball.position[0] * width;
    ball.y = state.ball.position[1] * width;
    ball.vx = state.ball.velocity[0] * width;
    ball.vy = state.ball.velocity[1] * width;
    ball.speed = Math.hypot(ball.vx, ball.vy);
  }
  return { players, ball, step, afterGoal, predictBallPath, get tick() { return tick; } };
}
