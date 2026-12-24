import { SPRINT_MULTIPLIER, CARRY, START_RATE, SHIFT_RATE } from './gameplay.js';
import { FIELD, PLAYER_MOVEMENT, movementInput } from './config.js';

const TRAIL_LIFETIME = 0.36;
// Less than 0.02 px of remaining travel at the coasting rate.
const STOP_SPEED = 0.0001;

export function stepPlayerMovement(player, inputX, inputY, sprinting, dt, radius = player.r, carrying = false, charging = false, carry = CARRY, goal = null) {
  const inputLength = Math.hypot(inputX, inputY);
  const start = !player.lastInputX && !player.lastInputY;
  const aligned = inputLength > 0 && inputX / inputLength === player.lastInputX && inputY / inputLength === player.lastInputY;
  const initialSpeed = Math.hypot(player.vx, player.vy);
  if (!inputLength) player.startRate = null;
  else if (start) player.startRate = initialSpeed < 0.02 ? START_RATE : null;
  else if (!aligned || player.lastSprint !== !!sprinting) {
    player.startRate = aligned && sprinting && initialSpeed >= 0.085 ? SHIFT_RATE : null;
  }
  const active = sprinting ? PLAYER_MOVEMENT.sprintResponseRate : PLAYER_MOVEMENT.driveResponseRate;
  const input = movementInput(player, inputX, inputY, sprinting);
  const directionLength = input.divisor;
  const rate = input.rate !== active ? input.rate : (carrying ? input.rate : player.startRate ?? input.rate);
  let speed = sprinting ? player.sprintSpeed : player.runSpeed;
  if (carrying) {
    speed = player.runSpeed * ((charging ? carry.charge : carry.run) / PLAYER_MOVEMENT.runSpeed);
    if (sprinting) speed *= SPRINT_MULTIPLIER;
  }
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
  const minX = radius;
  const maxX = FIELD.width - radius;
  const minY = radius;
  const maxY = FIELD.height - radius;
  if (goal?.playerNetDepth) {
    const netLowX = -goal.playerNetDepth * FIELD.width;
    const netHighX = FIELD.width + goal.playerNetDepth * FIELD.width;
    const side = (goal.playerSideInset ?? 0) * FIELD.width;
    const goalMinY = goal.top * FIELD.width + side;
    const goalMaxY = goal.bottom * FIELD.width - side;
    if (nextX >= minX && nextX <= maxX) {
      player.x = nextX;
      player.y = Math.min(maxY, Math.max(minY, nextY));
    } else if (nextY >= goalMinY && nextY <= goalMaxY) {
      player.x = Math.min(netHighX, Math.max(netLowX, nextX));
      player.y = nextY;
    } else {
      const fieldX = Math.min(maxX, Math.max(minX, nextX));
      const goalY = Math.min(goalMaxY, Math.max(goalMinY, nextY));
      if (Math.abs(nextY - goalY) <= Math.abs(nextX - fieldX)) {
        player.x = Math.min(netHighX, Math.max(netLowX, nextX));
        player.y = goalY;
      } else {
        player.x = fieldX;
        player.y = Math.min(maxY, Math.max(minY, nextY));
      }
    }
  } else {
    player.x = Math.min(maxX, Math.max(minX, nextX));
    player.y = Math.min(maxY, Math.max(minY, nextY));
  }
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
