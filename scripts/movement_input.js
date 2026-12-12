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
  if (dx !== player.lastInputX || dy !== player.lastInputY) {
    const dot = dx * (player.lastInputX || 0) + dy * (player.lastInputY || 0);
    player.turnRate = dot < -0.999999 ? c.reverseResponseRate :
      (player.lastInputX || player.lastInputY) ? c.turnResponseRate : null;
  } else if (player.lastSprint !== !!sprint) {
    player.turnRate = null;
  }
  player.lastInputX = dx;
  player.lastInputY = dy;
  player.lastSprint = !!sprint;
  return {rate: player.turnRate ?? active, divisor: normalized ? length : 1};
}
