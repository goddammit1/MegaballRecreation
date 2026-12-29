import { PLAYER_RADIUS } from './config.js';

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
  run: 0.108,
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

// Only the view eases into a kick. The ball in the arena, including its
// velocity, stays available to contacts, scoring and bots immediately.
const LAUNCH_TICKS = 16;

function launchAt(previous, arena, dt, damping) {
  const { ball, tick } = arena;
  const speed = Math.hypot(ball.vx, ball.vy);
  if (speed < 1e-6) return null;
  const nx = ball.vx / speed, ny = ball.vy / speed;
  // Ease the added motion along the shot. Preserve any forward momentum.
  const carried = Math.max(0, (ball.x - previous.x) * nx + (ball.y - previous.y) * ny);
  const travel = damping ? -Math.expm1(-damping * dt) / damping : dt;
  const gain = Math.max(0, speed * travel - carried);
  return gain > 0 ? { tick, dt, nx, ny, gain, speed } : null;
}

function launchTime(launch, tick, elapsed, speed, frame) {
  const phase = frame?.phase ?? 0;
  const age = tick - launch.tick + elapsed / launch.dt - phase;
  // A critically damped correction eases back onto the real trajectory.
  const decay = age * 0.5;
  const offset = launch.gain * ((frame?.lead ?? 0.25) - decay) * Math.exp(-decay);
  // Fade out the initial fraction of a tick with zero slope at both ends.
  // Only the kick's contribution shifts in time, not the incoming motion.
  const t = Math.min(1, age / LAUNCH_TICKS);
  const remaining = (1 - t) ** 2 * (1 + 2 * t);
  return Math.max(-4, Math.min(4, offset)) / speed - phase * remaining * launch.gain / launch.speed;
}

// The free-flight predictor knows about the pitch but not moving players.
// Stop at the first contact instead of jumping back when the next frame
// would draw the ball inside a player.
function limitToContact({ ball, players, ballRadius }, target) {
  const dx = target.x - ball.x, dy = target.y - ball.y;
  const length = Math.hypot(dx, dy);
  if (!length) return ball;
  const nx = dx / length, ny = dy / length;
  let travel = length;
  for (const p of players) {
    const px = p.x - ball.x, py = p.y - ball.y;
    const along = px * nx + py * ny;
    const radius = (p.r ?? PLAYER_RADIUS) + (ballRadius ?? BALL_CONTACT_RADIUS_PX);
    if (along <= 0 || along >= travel + radius) continue;
    const across = px * ny - py * nx;
    if (Math.abs(across) >= radius) continue;
    const hit = along - Math.sqrt(radius * radius - across * across);
    travel = Math.min(travel, Math.max(0, hit));
  }
  return { ...ball, x: ball.x + nx * travel, y: ball.y + ny * travel };
}

function pose(match, launch, elapsed, frame) {
  const { arena, phase } = match;
  const { ball, tick, lastStepEvents } = arena;
  if (phase !== 'playing' && phase !== 'goal') return ball;
  const contact = lastStepEvents?.tick === tick && lastStepEvents.contactPlayerId != null;
  if (!launch && (!Number.isFinite(ball.lastKickTick) || contact)) return ball;
  // Sample the visual lead along the actual free-flight path, including
  // rebounds off the boards and posts. A negative offset stays on the
  // current incoming segment because a contact clears the correction.
  const speed = Math.hypot(ball.vx, ball.vy);
  if (speed < 1e-6) return ball;
  const time = launch ? elapsed + launchTime(launch, tick, elapsed, speed, frame) : elapsed;
  if (!time) return ball;
  const target = time > 0 && arena.predictBallPath
    ? arena.predictBallPath(time, 1, 1)[0]
    : { x: ball.x + ball.vx * time, y: ball.y + ball.vy * time };
  return limitToContact(arena, target);
}

function createBallMotion() {
  let launch = null;
  let firstFrame = null;
  let rendered = 0;
  function step(previous, match, dt, damping) {
    const { arena, phase } = match;
    const { ball, tick } = arena;
    const event = arena.lastStepEvents?.tick === tick ? arena.lastStepEvents : null;
    if ((phase !== 'playing' && phase !== 'goal') || tick !== previous.tick + 1 ||
        ball.lastWallBounceTick === tick || event?.concedingTeam) {
      launch = null;
    } else if (ball.lastKickTick === tick) {
      launch = launchAt(previous, arena, dt, damping);
      firstFrame = null;
    } else if (launch && (tick - launch.tick >= LAUNCH_TICKS || event?.contactPlayerId != null ||
        ball.vx * launch.nx + ball.vy * launch.ny <= 0)) {
      launch = null;
    }
    return pose(match, launch, 0);
  }
  function sample(match, elapsed) {
    if (launch && !firstFrame) {
      // The first visible step must depend on frame duration, not on how
      // close the display refresh happened to be to the next physics tick.
      const phase = Math.min(rendered, elapsed) / launch.dt;
      const lead = 0.25 * (1 - rendered / launch.dt + phase);
      firstFrame = { phase, lead };
    }
    rendered = elapsed;
    return pose(match, launch, elapsed, firstFrame);
  }
  return { step, sample };
}

export function createDisplayBall() {
  return createBallMotion().step;
}

const displayByMatch = new WeakMap();

export function displayBall(previous, match, dt, damping) {
  let motion = displayByMatch.get(match);
  if (!motion) {
    motion = createBallMotion();
    displayByMatch.set(match, motion);
  }
  return motion.step(previous, match, dt, damping);
}

export function frameBall(match, elapsed = 0) {
  return displayByMatch.get(match)?.sample(match, elapsed) ?? match.arena.ball;
}
