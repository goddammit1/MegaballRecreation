/* Original practice court for testing movement and ball dynamics. */
(() => {
  const REFERENCE = 1629.5;
  const WIDTH = 1;
  const HEIGHT = 0.62;
  const HZ = 60;
  const DT = 1 / HZ;
  const PLAYER_RADIUS = 35.7 / REFERENCE;
  const BALL_RADIUS = 9.8 / REFERENCE;
  const SEPARATION = PLAYER_RADIUS + BALL_RADIUS;
  const BALL_INVERSE_MASS = 1;
  const PLAYER_INVERSE_MASS = 0.5;
  const CONTACT_RESTITUTION = 0.30;
  const INSET = 22.6 / REFERENCE;
  const DAMPING = 1.33;
  const WALL_BOUNCE = [0.68, 0.77];
  const TANGENT = 0.98;
  const KICK = 0.334;
  const RANGE = 62;
  const ZERO = [0, 0];

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const vector = (point) => [...point];

  function makeState(scenario = "range") {
    const setups = {
      range: [[0.32, 0.31], [0.32 + 60 / REFERENCE, 0.31], ZERO],
      dribble: [[0.26, 0.39], [0.26 + SEPARATION, 0.39], ZERO],
      rebound: [[0.20, 0.48], [0.37, 0.30], [0.22, -0.65]],
    };
    const [player, ball, speed] = setups[scenario];
    return {
      player: { position: vector(player), velocity: vector(ZERO) },
      ball: { position: vector(ball), velocity: vector(speed) },
      range: RANGE,
      contactCount: 0,
      rebounds: 0,
      kick: null,
    };
  }

  function travel(ball, duration) {
    const progress = -Math.expm1(-DAMPING * duration);
    for (let axis = 0; axis < 2; axis++) {
      ball.position[axis] += ball.velocity[axis] * progress / DAMPING;
      ball.velocity[axis] *= 1 - progress;
    }
  }

  function boundBall(ball) {
    ball.position[0] = clamp(ball.position[0], INSET, WIDTH - INSET);
    ball.position[1] = clamp(ball.position[1], INSET, HEIGHT - INSET);
  }

  function advanceBall(state, duration) {
    const { ball } = state;
    const limits = [WIDTH, HEIGHT];
    let remaining = duration;
    while (remaining > 1e-10) {
      let until = remaining;
      let hit = -1;
      for (let axis = 0; axis < 2; axis++) {
        const speed = ball.velocity[axis];
        if (Math.abs(speed) < 1e-10) continue;
        const edge = speed > 0 ? limits[axis] - INSET : INSET;
        const fraction = Math.max(0, (edge - ball.position[axis]) * DAMPING / speed);
        if (fraction >= 1) continue;
        const duration = -Math.log1p(-fraction) / DAMPING;
        if (duration <= until) {
          until = duration;
          hit = axis;
        }
      }
      travel(ball, until);
      remaining -= until;
      if (hit === -1) break;
      ball.position[hit] = ball.velocity[hit] > 0 ? limits[hit] - INSET : INSET;
      ball.velocity[hit] *= -WALL_BOUNCE[hit];
      ball.velocity[1 - hit] *= TANGENT;
      state.rebounds++;
    }
  }

  function step(state, input, duration = DT) {
    const { player, ball } = state;
    const length = Math.hypot(...input.direction);
    const speed = input.sprint ? 0.154 : 0.108;
    const blend = -Math.expm1(-(length ? 16 : 10) * duration);
    const extents = [WIDTH, HEIGHT];
    for (let axis = 0; axis < 2; axis++) {
      const desired = length ? input.direction[axis] * speed / length : 0;
      player.velocity[axis] += (desired - player.velocity[axis]) * blend;
      const start = player.position[axis];
      player.position[axis] = clamp(start + player.velocity[axis] * duration,
        PLAYER_RADIUS, extents[axis] - PLAYER_RADIUS);
      player.velocity[axis] = (player.position[axis] - start) / duration;
    }
    advanceBall(state, duration);
    const offset = ball.position.map((value, axis) => value - player.position[axis]);
    const distance = Math.hypot(...offset);
    const normal = distance > 1e-10 ? offset.map((value) => value / distance) : [1, 0];
    if (distance < SEPARATION) {
      const overlap = SEPARATION - distance;
      const approach = normal.reduce((total, component, axis) =>
        total + (ball.velocity[axis] - player.velocity[axis]) * component, 0);
      const totalInverseMass = BALL_INVERSE_MASS + PLAYER_INVERSE_MASS;
      const impulse = -Math.min(approach, 0) * (1 + CONTACT_RESTITUTION) / totalInverseMass;
      for (let axis = 0; axis < 2; axis++) {
        const correction = normal[axis] * overlap / totalInverseMass;
        ball.position[axis] += correction * BALL_INVERSE_MASS;
        player.position[axis] = clamp(player.position[axis] - correction * PLAYER_INVERSE_MASS,
          PLAYER_RADIUS, extents[axis] - PLAYER_RADIUS);
        ball.velocity[axis] += normal[axis] * impulse * BALL_INVERSE_MASS;
        player.velocity[axis] -= normal[axis] * impulse * PLAYER_INVERSE_MASS;
      }
      boundBall(ball);
      if (impulse > 1e-8) state.contactCount++;
    }
    if (input.kick) {
      const rangeDistance = Math.max(distance, SEPARATION) * REFERENCE;
      const hit = rangeDistance <= state.range + 1e-9;
      state.kick = { hit, distance: rangeDistance };
      if (hit) {
        for (let axis = 0; axis < 2; axis++) ball.velocity[axis] += normal[axis] * KICK;
      }
    }
  }

  const api = { REFERENCE, WIDTH, HEIGHT, DT, PLAYER_RADIUS, BALL_RADIUS, INSET, RANGE, makeState, step };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else window.CourtPhysics = api;
})();
