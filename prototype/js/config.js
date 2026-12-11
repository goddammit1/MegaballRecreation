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
export const PLAYER_MOVEMENT = {
  runSpeed: 0.108,
  sprintSpeed: 0.154,
  // Exponential response rates in inverse seconds.
  driveResponseRate: 16,
  coastDampingRate: 10
};
