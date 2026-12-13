// Match tuning approved in player-study/blind/Play.html.
// Sources: pov_fit.json, accel_rates.json, accel_launch.json and RESEARCH.md.
export const SPRINT_MULTIPLIER = 1.3;
export const SPRINT_SECONDS = 1.4699272967614017;
export const RECOVERY_SECONDS = 1.99603043334436;
export const START_RATE = 20;
export const SHIFT_RATE = 25.5;
export const QUICK_KICK = 0.340844;
export const CARRY = { run: 0.10572193520888687, charge: 0.09978264319337904 };

// Predict one free step from the outgoing velocity. The correction only affects
// the displayed position and camera. No future inputs or buffered frames.
export function displayBall(previous, match, dt, damping) {
  const { ball, players, tick } = match.arena;
  if (match.phase !== 'playing' || tick !== previous.tick + 1) return ball;
  const travel = -Math.expm1(-damping * dt) / damping;
  const dx = previous.x - ball.x + ball.vx * travel;
  const dy = previous.y - ball.y + ball.vy * travel;
  const weight = ball.lastKickTick === tick ? 0.33 : 0.15;
  let scale = Math.min(weight, 4 / Math.max(1e-8, Math.hypot(dx, dy)));
  for (let i = 0; i < 10; i++) {
    if (!players.some(p => Math.hypot(ball.x + dx * scale - p.x, ball.y + dy * scale - p.y) < 42)) break;
    scale *= 0.7;
  }
  return { ...ball, x: ball.x + scale * dx, y: ball.y + scale * dy };
}
