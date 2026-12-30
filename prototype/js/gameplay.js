import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';

// Fixed match physics (M=8:1, e=0.15, R_ball=12.0 px, carry=48.5 px, turn=8, reverse=5.5).
// Sources: pov_fit.json, accel_rates.json, accel_launch.json, RESEARCH.md,
// player-study/weight-study/README.md and player-study/weight-study/DIRECTION_CHANGE.md.
export const SPRINT_MULTIPLIER = 1.3;
export const SPRINT_SECONDS = 1.4699272967614017;
export const RECOVERY_SECONDS = 1.99603043334436;
export const START_RATE = 20;
export const SHIFT_RATE = 25.5;
export const QUICK_KICK = 0.334;
export const BALL_CONTACT_RADIUS_PX = 12.0;
export const CARRY_RANGE_PX = 48.5;
export const CARRY = Object.freeze({
  run: 0.10214,
  charge: 0.09638
});
export const END_WALL_BOUNCE = 0.76;
export const DEDUP_KICK_NET_GAIN = false;
export const MATCH_CONTACT = Object.freeze({
  restitution: 0.15,
  playerInverseMass: 0.125,
  ballRadiusPx: BALL_CONTACT_RADIUS_PX,
  carryRangePx: CARRY_RANGE_PX,
  carryRun: CARRY.run,
  carryCharge: CARRY.charge
});

const WALL_Y_MIN = 22.6 * FIELD.width / 1630;
const WALL_Y_MAX = FIELD.height - WALL_Y_MIN;
const WALL_X_MIN = 19.0 * FIELD.width / 1630;
const WALL_X_MAX = FIELD.width - WALL_X_MIN;
const POST_CLEAR = FIELD.postRadius + BALL_CONTACT_RADIUS_PX;
const NET_DEPTH = FIELD.postOffset + FIELD.goalDepth - BALL_CONTACT_RADIUS_PX;
const NET_SIDE = Math.sqrt(POST_CLEAR ** 2 - FIELD.postOffset ** 2);

function insideBallBounds(x, y) {
  if (x < 0 || x > FIELD.width) {
    return x >= -NET_DEPTH && x <= FIELD.width + NET_DEPTH &&
      y >= GOAL_TOP + NET_SIDE && y <= GOAL_BOTTOM - NET_SIDE;
  }
  if (y < WALL_Y_MIN || y > WALL_Y_MAX) return false;
  if ((y <= GOAL_TOP || y >= GOAL_BOTTOM) && (x < WALL_X_MIN || x > WALL_X_MAX)) return false;
  if (x < POST_CLEAR || x > FIELD.width - POST_CLEAR) {
    const px = x < FIELD.width / 2 ? -FIELD.postOffset : FIELD.width + FIELD.postOffset;
    const py = y < FIELD.height / 2 ? GOAL_TOP : GOAL_BOTTOM;
    if (Math.hypot(x - px, y - py) < POST_CLEAR) return false;
  }
  return true;
}

// Predict forward steps only on aligned forward kicks, decaying smoothly and
// clearing on direction reversals, wall bounces, and opposing passive bounces.
export function createDisplayBall() {
  let ox = 0, oy = 0;
  return function fixedDisplayBall(previous, match, dt, damping) {
    const { ball, players, tick } = match.arena;
    if ((match.phase !== 'playing' && match.phase !== 'goal') || tick !== previous.tick + 1) {
      ox = 0; oy = 0;
      return ball;
    }
    if (ball.lastWallBounceTick === tick) {
      ox = 0; oy = 0;
      return ball;
    }
    const stepX = ball.x - previous.x;
    const stepY = ball.y - previous.y;
    const stepLen = Math.hypot(stepX, stepY);
    const travel = -Math.expm1(-damping * dt) / damping;
    const nextX = ball.vx * travel;
    const nextY = ball.vy * travel;
    const nextLen = Math.hypot(nextX, nextY);

    const clampScale = (dx, dy, initialScale) => {
      let scale = initialScale;
      for (let i = 0; i < 10; i++) {
        const tx = ball.x + dx * scale;
        const ty = ball.y + dy * scale;
        if (insideBallBounds(tx, ty) && !players.some(p => Math.hypot(tx - p.x, ty - p.y) < 42)) break;
        scale *= 0.7;
      }
      return insideBallBounds(ball.x + dx * scale, ball.y + dy * scale) ? scale : 0;
    };

    if (ball.lastKickTick === tick && nextLen > 1e-6) {
      let align = 1;
      if (stepLen > 1.5) {
        const cos = (stepX * nextX + stepY * nextY) / (stepLen * nextLen);
        align = Math.max(0, Math.min(1, cos / 0.5));
      }
      if (align > 0) {
        const dx = nextX - stepX;
        const dy = nextY - stepY;
        const dLen = Math.hypot(dx, dy);
        const scale = clampScale(dx, dy, Math.min(0.33 * align, 4 / Math.max(1e-8, dLen)));
        ox = dx * scale;
        oy = dy * scale;
      } else {
        ox = 0; oy = 0;
      }
    } else if (ox || oy) {
      if (stepLen > 1e-6 && (stepX * ox + stepY * oy) < 0) {
        ox = 0; oy = 0;
      } else {
        ox *= 0.55;
        oy *= 0.55;
        if (Math.hypot(ox, oy) < 0.05) {
          ox = 0; oy = 0;
        } else {
          const scale = clampScale(ox, oy, 1);
          ox *= scale;
          oy *= scale;
        }
      }
    }
    if (!ox && !oy) return ball;
    return { ...ball, x: ball.x + ox, y: ball.y + oy };
  };
}

const displayByMatch = new WeakMap();

export function displayBall(previous, match, dt, damping) {
  let stepDisplay = displayByMatch.get(match);
  if (!stepDisplay) {
    stepDisplay = createDisplayBall();
    displayByMatch.set(match, stepDisplay);
  }
  return stepDisplay(previous, match, dt, damping);
}
