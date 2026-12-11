import { FIELD, PLAYER_MOVEMENT } from './config.js';

const TRAIL_LIFETIME = 0.36;
// Less than 0.02 px of remaining travel at the coasting rate.
const STOP_SPEED = 0.0001;

export function stepPlayerMovement(player, inputX, inputY, sprinting, dt) {
  const { driveResponseRate, coastDampingRate } = PLAYER_MOVEMENT;
  const inputLength = Math.hypot(inputX, inputY);
  const rate = inputLength ? driveResponseRate : coastDampingRate;
  const directionLength = inputLength || 1;
  const speed = sprinting ? player.sprintSpeed : player.runSpeed;
  const targetVX = inputX * speed / directionLength;
  const targetVY = inputY * speed / directionLength;
  const progress = -Math.expm1(-rate * dt);
  const vx = player.vx + (targetVX - player.vx) * progress;
  const vy = player.vy + (targetVY - player.vy) * progress;

  const responseTime = progress / rate;
  const dx = targetVX * dt + (player.vx - targetVX) * responseTime;
  const dy = targetVY * dt + (player.vy - targetVY) * responseTime;
  const previousX = player.x;
  const previousY = player.y;
  const nextX = previousX + dx * FIELD.width;
  const nextY = previousY + dy * FIELD.width;
  player.x = Math.min(FIELD.width - player.r, Math.max(player.r, nextX));
  player.y = Math.min(FIELD.height - player.r, Math.max(player.r, nextY));
  player.vx = nextX === player.x ? vx : 0;
  player.vy = nextY === player.y ? vy : 0;
  if (!inputLength && Math.hypot(player.vx, player.vy) < STOP_SPEED) {
    player.vx = 0;
    player.vy = 0;
  }

  const actualSpeed = Math.hypot(player.vx, player.vy);
  if (actualSpeed > 0) {
    player.facingX = player.vx / actualSpeed;
    player.facingY = player.vy / actualSpeed;
  }

  const trail = player.sprintTrail;
  for (const point of trail) point.life -= dt / TRAIL_LIFETIME;
  while (trail.at(-1)?.life <= 0) trail.pop();
  if (sprinting && (inputX || inputY) && (player.x !== previousX || player.y !== previousY)) {
    const last = trail[0];
    if (!last || Math.hypot(previousX - last.x, previousY - last.y) >= 2) {
      trail.unshift({ x: previousX, y: previousY, life: 1 });
    }
  }
}
