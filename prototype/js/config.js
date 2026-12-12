export const FIELD = {
  width: 1630,        // 45.92 m (measured 1629.5 px)
  height: 810,        // 22.82 m (measured 810.5 px) -> 2.012:1
  lineWidth: 8,       // measured 7-9 px
  stripesCount: 7,    // measured 7 vertical grass stripes
  centerCircleR: 110, // measured 110 px (0.136 H)
  penaltyDepth: 253,  // measured 253 px
  penaltyHeight: 454, // measured 453.5 px
  penaltyArcR: 92,
  penaltyArcInset: 5.5, // Circle center sits inside the penalty box.
  gkDepth: 159,
  gkHeight: 299,
  goalHeight: 326,    // Between the centers of the ground posts.
  goalDepth: 107
};

export const GOAL_TOP = (FIELD.height - FIELD.goalHeight) / 2;
export const GOAL_BOTTOM = (FIELD.height + FIELD.goalHeight) / 2;
// Outer radii, including the rendered outlines.
export const PLAYER_RADIUS = 35.5;
export const BALL_RADIUS = 15.5;

// Starting values for the contact solver.
export const BALL_CONTACT = {
  ballInverseMass: 1,
  playerInverseMass: 0.5,
  wallBounceNormal: 0.77,
  playerBounceNormal: 0.30
};

// Field-width units are used on both axes.
// BEGIN movement_config.py
export const PLAYER_MOVEMENT = {
  runSpeed: 0.108, // оценка по Akashi, поля/с
  sprintSpeed: 0.154, // оценка по Akashi, поля/с
  driveResponseRate: 16, // старты обычного бега, с⁻¹
  coastDampingRate: 10, // остановки с обычного бега, с⁻¹
  sprintResponseRate: 16, // допущение, вход в спринт, с⁻¹
  sprintCoastDampingRate: 10, // допущение, остановка со спринта, с⁻¹
  normalizeRunDiagonal: true, // поддержано обычным бегом
  normalizeSprintDiagonal: true, // допущение, три диагонали
  turnResponseRate: null, // допущение, null наследует активный отклик
  reverseResponseRate: null, // допущение, null наследует активный отклик
};
export function movementInput(player, x, y, sprint) {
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
// END movement_config.py
