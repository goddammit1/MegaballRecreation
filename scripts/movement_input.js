function movementInput(player, x, y, sprint) {
  const c = PLAYER_MOVEMENT;
  const length = Math.hypot(x, y);
  if (!length) {
    player.lastInputX = player.lastInputY = 0;
    return {rate: player.lastSprint ? c.sprintCoastDampingRate : c.coastDampingRate, divisor: 1};
  }
  const normalized = sprint ? c.normalizeSprintDiagonal : c.normalizeRunDiagonal;
  const active = sprint ? c.sprintResponseRate : c.driveResponseRate;
  const dx = x / length, dy = y / length;
  const vx = player.vx ?? player.velocity?.[0] ?? 0;
  const vy = player.vy ?? player.velocity?.[1] ?? 0;
  const speed = Math.hypot(vx, vy);
  let rate = active;
  if (speed >= 0.02) {
    const dot = (vx * dx + vy * dy) / speed;
    if (dot < -0.35 && c.reverseResponseRate != null) rate = c.reverseResponseRate;
    else if (dot < 0.85 && c.turnResponseRate != null) rate = c.turnResponseRate;
  }
  player.lastInputX = dx;
  player.lastInputY = dy;
  player.lastSprint = !!sprint;
  return {rate, divisor: normalized ? length : 1};
}
