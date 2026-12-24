/* Original practice court for testing movement and ball dynamics. */
(() => {
  const REFERENCE = 1630;
  const WIDTH = 1;
  const HEIGHT = 810 / REFERENCE;
  // BEGIN movement_config.py
  const PLAYER_MOVEMENT = {
    runSpeed: 0.108, // оценка по Akashi, поля/с
    sprintSpeed: 0.1404, // единый профиль B (0.108 * 1.30), поля/с
    driveResponseRate: 16, // старты обычного бега, с⁻¹
    coastDampingRate: 10, // остановки с обычного бега, с⁻¹
    sprintResponseRate: 16, // допущение, вход в спринт, с⁻¹
    sprintCoastDampingRate: 10, // допущение, остановка со спринта, с⁻¹
    normalizeRunDiagonal: true, // поддержано обычным бегом
    normalizeSprintDiagonal: true, // допущение, три диагонали
    turnResponseRate: 8, // повороты (>32°, dot < 0.85), с⁻¹
    reverseResponseRate: 5.5, // развороты (>110°, dot < -0.35), с⁻¹
  };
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
  // END movement_config.py
  const HZ = 60;
  const DT = 1 / HZ;
  const PLAYER_RADIUS = 35.5 / REFERENCE;
  const BALL_RADIUS = 12.0 / REFERENCE;
  const SEPARATION = PLAYER_RADIUS + BALL_RADIUS;
  const BALL_INVERSE_MASS = 1;
  const PLAYER_INVERSE_MASS = 0.125;
  const CONTACT_RESTITUTION = 0.15;
  const INSET = 22.6 / REFERENCE;
  const END_INSET = 19.0 / REFERENCE;
  const PLAYER_INSET = 0;
  const DAMPING = 1.33;
  const WALL_BOUNCE = [0.76, 0.77];
  // Effective per-impact retention calibrated only at 60 Hz. Not a friction
  // coefficient or a dt law. Other tick rates in tests probe stability only.
  const WALL_TANGENT_60HZ = 0.98;
  const KICK = 0.334;
  const RANGE = 62;
  const EXTENTS = [WIDTH, HEIGHT];
  const MAX_PASSES = 4;
  const POSITION_EPS = 0.01 / REFERENCE;
  const SPEED_EPS = 0.01 / REFERENCE;
  const ZERO = [0, 0];

  const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
  const vector = (point) => [...point];

  // Overrides belong only to a single practice session. Arena defaults stay fixed.
  function makeState(scenario = "range", contact = {}) {
    const separation = contact.separation ?? SEPARATION;
    const midY = HEIGHT / 2;
    const setups = {
      range: [[0.32, midY], [0.32 + 60 / REFERENCE, midY], ZERO],
      approach: [[0.26, midY], [0.26 + 90 / REFERENCE, midY], ZERO],
      dribble: [[0.26, midY], [0.26 + separation, midY], ZERO],
      oblique: [[0.38, midY], [0.55, midY + 0.02], [-0.38, 0]],
      rebound: [[0.20, midY + 0.16], [0.37, midY - 0.02], [0.22, -0.65]],
    };
    const [player, ball, speed] = setups[scenario];
    return {
      player: { position: vector(player), velocity: vector(ZERO) },
      ball: { position: vector(ball), velocity: vector(speed) },
      range: RANGE,
      contact: {...contact},
      firstImpactMs: null,
      contactCount: 0,
      contactTicks: 0,
      touching: false,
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

  // Projection is not a wall impact. Only advanceBall applies wall restitution.
  // Match balls can enter the goal mouth. Lab scenarios retain closed walls.
  function wallInset(ball, axis) {
    return axis === 0 ? ball.goal?.endInset ?? END_INSET : INSET;
  }

  function wallBounce(ball, axis) {
    return axis === 0 ? ball.goal?.endBounce ?? WALL_BOUNCE[0] : WALL_BOUNCE[1];
  }

  function inset(ball, axis, y = ball.position[1]) {
    const goal = ball.goal;
    return axis === 0 && goal && y > goal.top && y < goal.bottom ? 0 : wallInset(ball, axis);
  }

  // The posts are vertical cylinders at the two ground anchors of each goal.
  // Player steps are short. Also project overlaps caused by the contact solver.
  function projectPost(body, goal, width, radius) {
    const [x,y] = body.position;
    if (x > radius && x < width-radius) return;
    const dx = x < width/2 ? x+goal.offset : x-width-goal.offset;
    const dy = y - (y < (goal.top+goal.bottom)/2 ? goal.top : goal.bottom);
    const d = Math.hypot(dx,dy);
    if (d >= radius) return;
    const nx = d > 1e-12 ? dx/d : (x < width/2 ? 1 : -1);
    const ny = d > 1e-12 ? dy/d : 0;
    body.position[0] += (radius-d)*nx;
    body.position[1] += (radius-d)*ny;
    const inward = Math.min(0,body.velocity[0]*nx+body.velocity[1]*ny);
    body.velocity[0] -= inward*nx;
    body.velocity[1] -= inward*ny;
  }

  // Free motion follows a straight segment in exponential time. Intersect
  // that segment with the posts before accepting any wall hit or goal.
  function firstPost(ball, width, limit) {
    const {goal,position:[x,y],velocity:[vx,vy]} = ball;
    const radius = goal.clearance;
    const speed2 = vx*vx+vy*vy;
    if (!speed2 || Math.min(x,width-x) > radius+Math.abs(vx)*limit) return;
    let first;
    for (const cx of [-goal.offset,width+goal.offset]) {
      for (const cy of [goal.top,goal.bottom]) {
        const dx = x-cx, dy = y-cy;
        const approach = -(dx*vx+dy*vy);
        if (approach <= 1e-14) continue;
        const disc = speed2*radius*radius - (dx*vy-dy*vx)**2;
        if (disc <= 0) continue;
        const u = Math.max(0,(approach-Math.sqrt(disc))/speed2);
        if (u*DAMPING >= 1) continue;
        const time = -Math.log1p(-u*DAMPING)/DAMPING;
        if (time <= limit) {
          first = {time,cx,cy};
          limit = time;
        }
      }
    }
    return first;
  }

  function constrainBall(ball, extents) {
    let blocked = false;
    const goal = ball.goal;
    const hasNet = Boolean(goal?.netDepth);
    const inGoalX = hasNet && (ball.position[0] < 0 || ball.position[0] > extents[0]);
    for (let axis = 0; axis < 2; axis++) {
      let low, high;
      if (axis === 0 && hasNet && !inset(ball, 0)) {
        low = -goal.netDepth;
        high = extents[0] + goal.netDepth;
      } else if (axis === 1 && inGoalX) {
        const side = goal.sideInset ?? 0;
        low = goal.top + side;
        high = goal.bottom - side;
      } else {
        low = inset(ball, axis);
        high = extents[axis] - low;
      }
      const x = ball.position[axis];
      ball.position[axis] = clamp(x, low, high);
      const v = ball.velocity[axis];
      if (x !== ball.position[axis]) blocked = true;
      if ((x <= low && v < 0) || (x >= high && v > 0)) {
        ball.velocity[axis] = 0;
        blocked = true;
      }
    }
    if (ball.goal?.clearance) projectPost(ball,ball.goal,extents[0],ball.goal.clearance);
    return blocked;
  }

  function constrainPlayer(body, goal, extents) {
    const limit = body.inset ?? PLAYER_INSET;
    const minX = limit, maxX = extents[0] - limit;
    const minY = limit, maxY = extents[1] - limit;
    const x = body.position[0], y = body.position[1];
    if (!goal?.playerNetDepth) {
      body.position[0] = clamp(x, minX, maxX);
      body.position[1] = clamp(y, minY, maxY);
      if ((x <= minX && body.velocity[0] < 0) || (x >= maxX && body.velocity[0] > 0)) body.velocity[0] = 0;
      if ((y <= minY && body.velocity[1] < 0) || (y >= maxY && body.velocity[1] > 0)) body.velocity[1] = 0;
      return;
    }
    const netLowX = -goal.playerNetDepth;
    const netHighX = extents[0] + goal.playerNetDepth;
    const side = goal.playerSideInset ?? (PLAYER_RADIUS + (goal.postRadius ?? 0));
    const goalMinY = goal.top + side;
    const goalMaxY = goal.bottom - side;
    if (x >= minX && x <= maxX) {
      body.position[1] = clamp(y, minY, maxY);
      if ((y <= minY && body.velocity[1] < 0) || (y >= maxY && body.velocity[1] > 0)) body.velocity[1] = 0;
      return;
    }
    if (y >= goalMinY && y <= goalMaxY) {
      body.position[0] = clamp(x, netLowX, netHighX);
      if ((x <= netLowX && body.velocity[0] < 0) || (x >= netHighX && body.velocity[0] > 0)) body.velocity[0] = 0;
      return;
    }
    const fieldX = clamp(x, minX, maxX);
    const goalY = clamp(y, goalMinY, goalMaxY);
    if (Math.abs(y - goalY) <= Math.abs(x - fieldX)) {
      body.position[0] = clamp(x, netLowX, netHighX);
      body.position[1] = goalY;
      if ((x <= netLowX && body.velocity[0] < 0) || (x >= netHighX && body.velocity[0] > 0)) body.velocity[0] = 0;
      if ((y <= goalMinY && body.velocity[1] < 0) || (y >= goalMaxY && body.velocity[1] > 0)) body.velocity[1] = 0;
    } else {
      body.position[0] = fieldX;
      body.position[1] = clamp(y, minY, maxY);
      if ((x <= minX && body.velocity[0] < 0) || (x >= maxX && body.velocity[0] > 0)) body.velocity[0] = 0;
      if ((y <= minY && body.velocity[1] < 0) || (y >= maxY && body.velocity[1] > 0)) body.velocity[1] = 0;
    }
  }

  function stabilize(player, ball, extents, separation = SEPARATION) {
    const limit = player.inset ?? PLAYER_INSET;
    let pinned = constrainBall(ball, extents);
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const dx = ball.position[0] - player.position[0];
      const dy = ball.position[1] - player.position[1];
      const distance = Math.hypot(dx, dy);
      const n = distance > 1e-10 ? [dx / distance, dy / distance] : [1, 0];
      const depth = separation - distance;
      if (depth <= POSITION_EPS) break;

      // Prefer moving the player when the ball is pinned. In a corner the
      // player may also be blocked, so use only available separation axes.
      const movePlayer = [0, 0], moveBall = [0, 0];
      let weight = 0;
      for (let i = 0; i < 2; i++) {
        const p = player.position[i], b = ball.position[i];
        const playerFree = n[i] > 0 ? p > limit : p < extents[i] - limit;
        const ballFree = n[i] > 0 ? b < extents[i] - inset(ball, i) : b > inset(ball, i);
        if (playerFree && (pinned || !ballFree)) movePlayer[i] = -n[i];
        else if (ballFree) moveBall[i] = n[i];
        else continue;
        weight += n[i] * n[i];
      }
      if (weight < 1e-12) break;
      for (let i = 0; i < 2; i++) {
        player.position[i] = clamp(player.position[i] + depth * movePlayer[i] / weight,
          limit, extents[i] - limit);
        ball.position[i] += depth * moveBall[i] / weight;
      }
      pinned = constrainBall(ball, extents) || pinned;
    }
    if (!pinned) return;
    // Use the final normal. Remove only relative closing, without restitution.
    const dx = ball.position[0] - player.position[0];
    const dy = ball.position[1] - player.position[1];
    const distance = Math.hypot(dx, dy);
    if (distance < 1e-10) return;
    const closing = (dx * (player.velocity[0] - ball.velocity[0])
                   + dy * (player.velocity[1] - ball.velocity[1])) / distance;
    if (closing > SPEED_EPS) {
      player.velocity[0] -= closing * dx / distance;
      player.velocity[1] -= closing * dy / distance;
    }
  }

  function advanceBall(state, duration, extents, allowGoalBox = false) {
    const { ball } = state;
    const goal = ball.goal;
    const hasNet = allowGoalBox && Boolean(goal?.netDepth);
    let remaining = duration;
    for (let iter = 0; iter < 32 && remaining > 1e-10; iter++) {
      let until = remaining;
      let hit = -1;
      let hitEdge = 0;
      let goalExit = false;
      const inLeft = hasNet && ball.position[0] < 0;
      const inRight = hasNet && ball.position[0] > extents[0];
      const inGoal = inLeft || inRight;

      for (let axis = 0; axis < 2; axis++) {
        const speed = ball.velocity[axis];
        if (Math.abs(speed) < 1e-10) continue;
        const margin = wallInset(ball, axis);
        let edge;
        let isGoalExit = false;
        if (inGoal) {
          if (axis === 0) {
            if ((inLeft && speed < 0) || (inRight && speed > 0)) {
              edge = inLeft ? -goal.netDepth : extents[0] + goal.netDepth;
            } else {
              edge = inLeft ? 0 : extents[0];
              isGoalExit = true;
            }
          } else {
            const side = goal.sideInset ?? 0;
            edge = speed > 0 ? goal.bottom - side : goal.top + side;
          }
        } else {
          edge = speed > 0 ? extents[axis] - margin : margin;
          if (axis === 0 && goal) {
            const yAtWall = ball.position[1] + ball.velocity[1] * (edge - ball.position[0]) / speed;
            if (!inset(ball, axis, yAtWall) || !inset(ball, axis) &&
                (speed < 0 ? ball.position[0] < margin : ball.position[0] > extents[0] - margin)) {
              edge = speed > 0 ? extents[0] : 0;
            }
          }
        }
        const delta = edge - ball.position[axis];
        if (hasNet && !isGoalExit && ((speed > 0 && delta <= 0) || (speed < 0 && delta >= 0))) {
          until = 0;
          hit = axis;
          hitEdge = edge;
          goalExit = false;
          break;
        }
        const fraction = Math.max(0, delta * DAMPING / speed);
        if (fraction >= 1) continue;
        const hitTime = -Math.log1p(-fraction) / DAMPING;
        if (hitTime <= until) {
          until = hitTime;
          hit = axis;
          hitEdge = edge;
          goalExit = isGoalExit;
        }
      }
      const post = goal?.clearance && firstPost(ball, extents[0], until);
      if (post) {
        travel(ball, post.time);
        remaining -= post.time;
        const dx = ball.position[0] - post.cx, dy = ball.position[1] - post.cy;
        const d = Math.hypot(dx, dy), nx = dx / d, ny = dy / d;
        ball.position[0] = post.cx + nx * goal.clearance;
        ball.position[1] = post.cy + ny * goal.clearance;
        const v = ball.velocity;
        const vn = v[0] * nx + v[1] * ny;
        const delta = (WALL_TANGENT_60HZ + wallBounce(ball, 0)) * vn;
        v[0] = WALL_TANGENT_60HZ * v[0] - delta * nx;
        v[1] = WALL_TANGENT_60HZ * v[1] - delta * ny;
        state.rebounds++;
        continue;
      }
      if (until > 0) {
        travel(ball, until);
        remaining -= until;
      }
      if (hit === -1) break;
      if (hit === 0 && goal && !inGoal && !inset(ball, 0) &&
          (ball.position[0] <= POSITION_EPS || ball.position[0] >= extents[0] - POSITION_EPS)) {
        if (hasNet) {
          ball.position[0] = ball.velocity[0] > 0 ? extents[0] + 1e-9 : -1e-9;
          continue;
        }
        state.goalRemainder = remaining;
        state.concedingTeam = ball.velocity[0] > 0 ? 'red' : 'blue';
        return;
      }
      if (goalExit) {
        ball.position[0] = ball.velocity[0] > 0 ? 1e-9 : extents[0] - 1e-9;
        continue;
      }
      ball.position[hit] = hitEdge;
      ball.velocity[hit] *= -wallBounce(ball, hit);
      ball.velocity[1 - hit] *= WALL_TANGENT_60HZ;
      state.rebounds++;
    }
  }

  function contactImpulse(player, ball, normal, restitution = CONTACT_RESTITUTION) {
    const approach = normal.reduce((sum, component, axis) =>
      sum + (ball.velocity[axis] - player.velocity[axis]) * component, 0);
    return -Math.min(approach, 0) * (1 + restitution)
      / (BALL_INVERSE_MASS + PLAYER_INVERSE_MASS);
  }

  // Optional refinement for isolated entries. The player's input was integrated
  // once for this tick. Reject wall encounters and retain the standard solver.
  function refineEntry(state, duration) {
    const { player, ball } = state;
    const inside = (p, margin) => p.every((x, i) =>
      x > margin + POSITION_EPS && x < EXTENTS[i] - margin - POSITION_EPS);
    const playerAt = t => player.position.map((x, i) => x + (t - duration) * player.velocity[i]);
    const ballAt = t => ball.position.map((x, i) => x - Math.expm1(-DAMPING * t) * ball.velocity[i] / DAMPING);
    const gap = t => {
      const p = playerAt(t), b = ballAt(t);
      return Math.hypot(b[0] - p[0], b[1] - p[1]) - (state.contact?.separation ?? SEPARATION);
    };
    if (gap(duration) >= 0 || gap(0) <= POSITION_EPS ||
        !inside(ball.position, INSET) || !inside(ballAt(duration), INSET) ||
        !inside(playerAt(0), PLAYER_RADIUS) || !inside(player.position, PLAYER_RADIUS)) return false;

    let lo = 0, hi = duration;
    for (let j = 0; j < 24; j++) {
      const mid = (lo + hi) / 2;
      if (gap(mid) > 0) lo = mid;
      else hi = mid;
    }
    const p = playerAt(hi);
    const candidate = {position: vector(ball.position), velocity: vector(ball.velocity)};
    travel(candidate, hi);
    const delta = candidate.position.map((x, i) => x - p[i]);
    const length = Math.hypot(...delta);
    const normal = delta.map(x => x / length);
    const impulse = contactImpulse(player, candidate, normal, state.contact?.restitution);
    if (!(impulse > 0)) return false;
    const velocity = player.velocity.map((v, i) => v - normal[i] * impulse * PLAYER_INVERSE_MASS);
    const target = p.map((x, i) => x + velocity[i] * (duration - hi));
    for (let i = 0; i < 2; i++) candidate.velocity[i] += normal[i] * impulse * BALL_INVERSE_MASS;
    travel(candidate, duration - hi);
    if (!inside(candidate.position, INSET) || !inside(target, PLAYER_RADIUS)) return false;
    for (let i = 0; i < 2; i++) {
      player.position[i] = target[i];
      player.velocity[i] = velocity[i];
      ball.position[i] = candidate.position[i];
      ball.velocity[i] = candidate.velocity[i];
    }
    if (state.firstImpactMs === null) state.firstImpactMs = hi * 1000;
    return true;
  }

  function step(state, input, duration = DT) {
    const { player, ball } = state;
    const length = Math.hypot(...input.direction);
    const speed = input.sprint ? PLAYER_MOVEMENT.sprintSpeed : PLAYER_MOVEMENT.runSpeed;
    const {rate, divisor} = movementInput(player, ...input.direction, input.sprint);
    const blend = -Math.expm1(-rate * duration);
    for (let axis = 0; axis < 2; axis++) {
      const desired = length ? input.direction[axis] * speed / divisor : 0;
      player.velocity[axis] += (desired - player.velocity[axis]) * blend;
      const start = player.position[axis];
      const limit = player.inset ?? PLAYER_INSET;
      player.position[axis] = clamp(start + player.velocity[axis] * duration,
        limit, EXTENTS[axis] - limit);
      player.velocity[axis] = (player.position[axis] - start) / duration;
    }
    const refined = input.refine && !input.kick && !state.touching && refineEntry(state, duration);
    if (!refined) advanceBall(state, duration, EXTENTS);
    resolveContact(ball, player, EXTENTS, state, duration, refined);
    if (input.kick) kickBall(state, player);
  }

  function resolveContact(ball, player, extents, stats = null, duration = DT, refined = false) {
    const separation = stats?.contact?.separation ?? SEPARATION;
    const offset = ball.position.map((value, axis) => value - player.position[axis]);
    const distance = Math.hypot(...offset);
    const normal = distance > 1e-10 ? offset.map((value) => value / distance) : [1, 0];
    if (stats) {
      const touching = distance <= separation + POSITION_EPS;
      if ((touching || refined) && !stats.touching) stats.contactCount++;
      if (touching || refined) stats.contactTicks++;
      stats.touching = touching;
    }
    if (distance < separation) {
      const overlap = separation - distance;
      const totalInverseMass = BALL_INVERSE_MASS + PLAYER_INVERSE_MASS;
      const impulse = refined ? 0 : contactImpulse(player, ball, normal, stats?.contact?.restitution);
      if (impulse > 0 && stats?.firstImpactMs === null) stats.firstImpactMs = duration * 1000;
      for (let axis = 0; axis < 2; axis++) {
        const correction = normal[axis] * overlap / totalInverseMass;
        ball.position[axis] += correction * BALL_INVERSE_MASS;
        player.position[axis] = clamp(player.position[axis] - correction * PLAYER_INVERSE_MASS,
          player.inset ?? PLAYER_INSET, extents[axis] - (player.inset ?? PLAYER_INSET));
        ball.velocity[axis] += normal[axis] * impulse * BALL_INVERSE_MASS;
        player.velocity[axis] -= normal[axis] * impulse * PLAYER_INVERSE_MASS;
      }
      stabilize(player, ball, extents, separation);
    }
  }

  function kickBall(state, player, strength = KICK) {
    const { ball } = state;
    const kickOffset = ball.position.map((value, axis) => value - player.position[axis]);
    const kickDistance = Math.hypot(...kickOffset);
    const separation = state.contact?.separation ?? SEPARATION;
    const rangeDistance = Math.max(kickDistance, separation) * REFERENCE;
    const hit = rangeDistance <= state.range + 1e-9;
    state.kick = { hit, distance: rangeDistance };
    if (hit) {
      const kickNormal = kickDistance > 1e-10 ? kickOffset.map((value) => value / kickDistance) : [1, 0];
      let effStrength = strength;
      if (state.contact?.dedupKickNetGain && state.lastPbImpulseByPlayer) {
        const pasImp = state.lastPbImpulseByPlayer.get(player.id) ?? 0;
        if (pasImp > 0 && state.preSolveBallVel && state.postSolveBallVel) {
          const netGainN = Math.max(0,
            (state.postSolveBallVel[0] - state.preSolveBallVel[0]) * kickNormal[0] +
            (state.postSolveBallVel[1] - state.preSolveBallVel[1]) * kickNormal[1]);
          effStrength = Math.max(0, strength - Math.min(pasImp, netGainN));
        }
      }
      for (let axis = 0; axis < 2; axis++) ball.velocity[axis] += kickNormal[axis] * effStrength;
    }
  }

  // Jacobi sweeps: every pair reads the same snapshot. A displacement can
  // create a new contact, including one with a player already checked.
  function solveContacts(state, players, includeBall = true) {
    const { ball, extents } = state;
    if (includeBall && state.contact?.dedupKickNetGain) {
      state.preSolveBallVel = [ball.velocity[0], ball.velocity[1]];
    }
    const postLimit = ball.goal?.postRadius && PLAYER_RADIUS + ball.goal.postRadius;
    if (postLimit) {
      for (const p of players) {
        constrainPlayer(p, ball.goal, extents);
        projectPost(p, ball.goal, extents[0], postLimit);
      }
    }
    const bodies = [...players].sort((a, b) =>
      a.position[0] - b.position[0] || a.position[1] - b.position[1] ||
      a.velocity[0] - b.velocity[0] || a.velocity[1] - b.velocity[1] ||
      String(a.id).localeCompare(String(b.id)));
    if (includeBall) bodies.unshift(ball);
    const delta = bodies.map(() => ({ x: 0, y: 0, vx: 0, vy: 0, count: 0 }));
    // The arena needs every ball contact, even when the strongest was the kicker.
    // A direct solve during the goal banner also starts a fresh contact frame.
    const touched = state.ballContacts ?? new Set();
    touched.clear();
    if (includeBall) state.lastContact = null;
    const contacts = [];
    const playerInvMass = state.contact?.playerInverseMass ?? PLAYER_INVERSE_MASS;
    const separation = state.contact?.separation ?? SEPARATION;
    const pbImpByPlayer = includeBall && state.contact?.dedupKickNetGain ? new Map() : null;
    let strongest = -1;
    for (let pass = 0; pass < 192; pass++) {
      contacts.length = 0;
      for (let i = 0; i < bodies.length; i++) {
        const a = bodies[i], isBall = a === ball;
        const radius = isBall ? separation : 2 * PLAYER_RADIUS;
        const wa = isBall ? BALL_INVERSE_MASS : playerInvMass;
        const wb = playerInvMass;
        for (let j = i + 1; j < bodies.length; j++) {
          const b = bodies[j];
          const dx = a.position[0] - b.position[0], dy = a.position[1] - b.position[1];
          if (Math.abs(dx) > radius + POSITION_EPS || Math.abs(dy) > radius + POSITION_EPS) continue;
          const d = Math.hypot(dx, dy), depth = radius - d;
          if (depth < -POSITION_EPS) continue;
          const nx = d ? dx / d : 1, ny = d ? dy / d : 0;
          const closing = (b.velocity[0] - a.velocity[0]) * nx + (b.velocity[1] - a.velocity[1]) * ny;
          if (depth <= POSITION_EPS / 10 && closing <= SPEED_EPS) continue;
          const bounce = isBall && !touched.has(b) ? (state.contact?.restitution ?? CONTACT_RESTITUTION) : 0;
          const impulse = Math.max(0, closing) * (1 + bounce) / (wa + wb);
          const correction = Math.max(0, depth) / (wa + wb);
          if (isBall) {
            touched.add(b);
            if (pbImpByPlayer && impulse > 0) {
              pbImpByPlayer.set(b.id, (pbImpByPlayer.get(b.id) ?? 0) + impulse);
            }
            if (impulse > strongest) {
              state.lastContact = b.id;
              strongest = impulse;
            }
          }
          const da = delta[i], db = delta[j];
          da.count++;
          db.count++;
          contacts.push({ da, db, nx, ny, wa, wb, impulse, correction });
        }
      }
      if (!contacts.length) break;
      // Only damp shared contacts. A squeeze elsewhere on the pitch must
      // not reduce restitution for a separate, isolated collision.
      for (const { da, db, nx, ny, wa, wb, impulse, correction } of contacts) {
        const degree = Math.max(da.count, db.count);
        const push = correction / degree, kick = impulse / degree;
        da.x += nx * push * wa;
        da.y += ny * push * wa;
        db.x -= nx * push * wb;
        db.y -= ny * push * wb;
        da.vx += nx * kick * wa;
        da.vy += ny * kick * wa;
        db.vx -= nx * kick * wb;
        db.vy -= ny * kick * wb;
      }
      for (const [i, body] of bodies.entries()) {
        const change = delta[i];
        if (!change.count) continue;
        body.position[0] += change.x;
        body.position[1] += change.y;
        body.velocity[0] += change.vx;
        body.velocity[1] += change.vy;
        change.x = change.y = change.vx = change.vy = change.count = 0;
        if (body === ball) {
          constrainBall(ball, extents);
        } else {
          constrainPlayer(body, ball.goal, extents);
          if (postLimit) projectPost(body, ball.goal, extents[0], postLimit);
        }
      }
    }
    if (pbImpByPlayer) {
      state.lastPbImpulseByPlayer = pbImpByPlayer;
      state.postSolveBallVel = [ball.velocity[0], ball.velocity[1]];
    }
  }

  // Arena bodies use field widths for both position and velocity.
  function stepArena(state, players, kickStrength) {
    state.lastContact = null;
    state.lastPbImpulseByPlayer = null;
    state.preSolveBallVel = null;
    state.postSolveBallVel = null;
    advanceBall(state, DT, state.extents);
    if (state.concedingTeam) {
      state.ballContacts?.clear();
      return;
    }
    solveContacts(state, players);
    const [x, y] = state.ball.position;
    if (state.ball.goal && !inset(state.ball, 0, y) && (x <= 0 || x >= state.extents[0])) {
      state.concedingTeam = x <= 0 ? 'blue' : 'red';
      return;
    }
    if (kickStrength) kickBall(state, players[0], kickStrength);
  }

  const api = { PLAYER_MOVEMENT, REFERENCE, WIDTH, HEIGHT, DT, PLAYER_RADIUS, BALL_RADIUS, SEPARATION, PLAYER_INSET, INSET, END_INSET, PLAYER_INVERSE_MASS, CONTACT_RESTITUTION, RANGE, KICK, DAMPING, WALL_BOUNCE, WALL_TANGENT_60HZ, kickBall, advanceBall, constrainPlayer, makeState, step, stepArena, solveContacts };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else window.CourtPhysics = api;
})();
