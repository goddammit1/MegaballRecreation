import * as solver from '../../lab/physics.js';
import { FIELD, BALL_RADIUS } from './config.js';
import { stepPlayerMovement } from './player_movement.js';

const physics = solver.default ?? globalThis.CourtPhysics;
export const DT = physics.DT;
const { width, height } = FIELD;
const CONTACT_RADIUS = physics.PLAYER_RADIUS * width;
const SPRINT_SECONDS = 1.7;
const RECOVERY_SECONDS = 2.4;
const CHARGE_SECONDS = 1;
// Experimental full-charge median for group C, docs/charge.md.
const FULL_KICK = 0.431;

export function createArena(players) {
  const state = {
    ball: { position: [0.5, height / (2 * width)], velocity: [0, 0] },
    extents: [1, height / width],
    range: physics.RANGE,
    rebounds: 0,
    kick: null
  };
  const ball = { x: width / 2, y: height / 2, r: BALL_RADIUS };
  const controlled = players[0];
  controlled.stamina = 1;
  controlled.charge = 0;
  let exhausted = false;
  const bodies = players.map(() => ({ position: [0, 0], velocity: [0, 0] }));

  function step({ x, y, shift, charging, action }) {
    if (!shift) exhausted = false;
    const sprint = shift && !exhausted && !charging && Boolean(x || y);
    if (sprint) {
      controlled.stamina = Math.max(0, controlled.stamina - DT / SPRINT_SECONDS);
      if (controlled.stamina < 1e-10) {
        controlled.stamina = 0;
        exhausted = true;
      }
    } else {
      controlled.stamina = Math.min(1, controlled.stamina + DT / RECOVERY_SECONDS);
    }

    const full = action === 'release' && controlled.charge >= 1;
    const strength = full ? FULL_KICK : physics.KICK;
    controlled.charge = charging ? Math.min(1, controlled.charge + DT / CHARGE_SECONDS) : 0;
    controlled.kickRing = charging ? (controlled.charge >= 1 ? 'super' : 'normal') : null;

    for (const [i, player] of players.entries()) {
      stepPlayerMovement(player, i === 0 ? x : 0, i === 0 ? y : 0, i === 0 && sprint, DT, CONTACT_RADIUS);
      const body = bodies[i];
      body.position[0] = player.x / width;
      body.position[1] = player.y / width;
      body.velocity[0] = player.vx;
      body.velocity[1] = player.vy;
    }
    physics.stepArena(state, bodies, action ? strength : 0);
    for (const [i, body] of bodies.entries()) {
      const player = players[i];
      player.x = body.position[0] * width;
      player.y = body.position[1] * width;
      [player.vx, player.vy] = body.velocity;
    }
    ball.x = state.ball.position[0] * width;
    ball.y = state.ball.position[1] * width;
  }

  function moving() {
    return controlled.stamina < 1 || controlled.charge > 0 ||
      players.some(p => p.vx || p.vy || p.sprintTrail.length) ||
      Math.hypot(...state.ball.velocity) * width > 0.01;
  }

  return { players, ball, step, moving };
}
