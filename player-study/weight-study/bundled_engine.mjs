/* Original practice court for testing movement and ball dynamics. */
(() => {
  const REFERENCE = 1629.5;
  const WIDTH = 1;
  const HEIGHT = 0.62;
  // BEGIN movement_config.py
  const PLAYER_MOVEMENT = {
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
  // END movement_config.py
  const HZ = 60;
  const DT = 1 / HZ;
  const PLAYER_RADIUS = 35.7 / REFERENCE;
  let BALL_RADIUS = 9.8 / REFERENCE;
  let SEPARATION = PLAYER_RADIUS + BALL_RADIUS;
  const BALL_INVERSE_MASS = 1;
  let PLAYER_INVERSE_MASS = 0.5;
  let CONTACT_RESTITUTION = 0.30;
  const INSET = 22.6 / REFERENCE;
  const DAMPING = 1.33;
  const WALL_BOUNCE = [0.68, 0.77];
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
    const setups = {
      range: [[0.32, 0.31], [0.32 + 60 / REFERENCE, 0.31], ZERO],
      approach: [[0.26, 0.31], [0.26 + 90 / REFERENCE, 0.31], ZERO],
      dribble: [[0.26, 0.39], [0.26 + separation, 0.39], ZERO],
      oblique: [[0.38, 0.31], [0.55, 0.33], [-0.38, 0]],
      rebound: [[0.20, 0.48], [0.37, 0.30], [0.22, -0.65]],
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
    return axis === 0 ? ball.goal?.endInset ?? INSET : INSET;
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
    const nx = dx/d, ny = dy/d;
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

  function stabilize(player, ball, extents, separation = SEPARATION) {
    const limit = player.inset ?? PLAYER_RADIUS;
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
        const delta = (WALL_TANGENT_60HZ + WALL_BOUNCE[0]) * vn;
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
      ball.velocity[hit] *= -WALL_BOUNCE[hit];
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
      player.position[axis] = clamp(start + player.velocity[axis] * duration,
        PLAYER_RADIUS, EXTENTS[axis] - PLAYER_RADIUS);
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
          player.inset ?? PLAYER_RADIUS, extents[axis] - (player.inset ?? PLAYER_RADIUS));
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
    const rangeDistance = Math.max(kickDistance, SEPARATION) * REFERENCE;
    const hit = rangeDistance <= state.range + 1e-9;
    state.kick = { hit, distance: rangeDistance };
    if (hit) {
      const kickNormal = kickDistance > 1e-10 ? kickOffset.map((value) => value / kickDistance) : [1, 0];
      for (let axis = 0; axis < 2; axis++) ball.velocity[axis] += kickNormal[axis] * strength;
    }
  }

  // Jacobi sweeps: every pair reads the same snapshot. A displacement can
  // create a new contact, including one with a player already checked.
  function solveContacts(state, players, includeBall = true) {
    const { ball, extents } = state;
    const postLimit = ball.goal?.postRadius && PLAYER_RADIUS + ball.goal.postRadius;
    if (postLimit) {
      for (const p of players) projectPost(p,ball.goal,extents[0],postLimit);
    }
    const bodies = [...players].sort((a, b) =>
      a.position[0] - b.position[0] || a.position[1] - b.position[1] ||
      a.velocity[0] - b.velocity[0] || a.velocity[1] - b.velocity[1] ||
      String(a.id).localeCompare(String(b.id)));
    if (includeBall) bodies.unshift(ball);
    const delta = bodies.map(() => ({ x: 0, y: 0, vx: 0, vy: 0, count: 0 }));
    const touched = new Set();
    const contacts = [];
    let strongest = -1;
    for (let pass = 0; pass < 96; pass++) {
      contacts.length = 0;
      for (let i = 0; i < bodies.length; i++) {
        const a = bodies[i], isBall = a === ball;
        const radius = isBall ? SEPARATION : 2 * PLAYER_RADIUS;
        const wa = isBall ? BALL_INVERSE_MASS : PLAYER_INVERSE_MASS;
        const wb = PLAYER_INVERSE_MASS;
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
          const limit = body.inset ?? PLAYER_RADIUS;
          for (let axis = 0; axis < 2; axis++) {
            const high = extents[axis] - limit;
            const x = body.position[axis], v = body.velocity[axis];
            body.position[axis] = clamp(x, limit, high);
            if ((x <= limit && v < 0) || (x >= high && v > 0)) body.velocity[axis] = 0;
          }
          if (postLimit) projectPost(body,ball.goal,extents[0],postLimit);
        }
      }
    }
  }

  // Arena bodies use field widths for both position and velocity.
  function stepArena(state, players, kickStrength) {
    state.lastContact = null;
    advanceBall(state, DT, state.extents);
    if (state.concedingTeam) return;
    solveContacts(state, players);
    const [x, y] = state.ball.position;
    if (state.ball.goal && !inset(state.ball, 0, y) && (x <= 0 || x >= state.extents[0])) {
      state.concedingTeam = x <= 0 ? 'blue' : 'red';
      return;
    }
    if (kickStrength) kickBall(state, players[0], kickStrength);
  }

  const weightTuning = {
    M: 2,
    e: 0,
    wallEnd: 0.68,
    wallSide: 0.77,
    carryRangePx: 62,
    carryRun: 0.10572193520888687,
    ballRadiusPx: 9.8
  };
  function setWeightTuning(cfg) {
    Object.assign(weightTuning, cfg);
    PLAYER_INVERSE_MASS = 1 / weightTuning.M;
    CONTACT_RESTITUTION = weightTuning.e;
    WALL_BOUNCE[0] = weightTuning.wallEnd;
    WALL_BOUNCE[1] = weightTuning.wallSide;
    BALL_RADIUS = weightTuning.ballRadiusPx / REFERENCE;
    SEPARATION = PLAYER_RADIUS + BALL_RADIUS;
  }
  const api = {
    get PLAYER_INVERSE_MASS() { return PLAYER_INVERSE_MASS; },
    get CONTACT_RESTITUTION() { return CONTACT_RESTITUTION; },
    get BALL_RADIUS() { return BALL_RADIUS; },
    get SEPARATION() { return SEPARATION; },
    getWeightTuning() { return { ...weightTuning }; },
    setWeightTuning, PLAYER_MOVEMENT, REFERENCE, WIDTH, HEIGHT, DT, PLAYER_RADIUS, BALL_RADIUS, INSET, RANGE, KICK, DAMPING, WALL_BOUNCE, WALL_TANGENT_60HZ, kickBall, advanceBall, makeState, step, stepArena, solveContacts };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.CourtPhysics = api;
})();

const modules = {};
modules.config = (() => {
const FIELD = {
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
  postOffset: 4,
  postRadius: 8,
  goalDepth: 98
};

const GOAL_TOP = (FIELD.height - FIELD.goalHeight) / 2;
const GOAL_BOTTOM = (FIELD.height + FIELD.goalHeight) / 2;
// Outer radii, including the rendered outlines.
const PLAYER_RADIUS = 35.5;
const BALL_RADIUS = 15.5;

// Field-width units are used on both axes.
// BEGIN movement_config.py
const PLAYER_MOVEMENT = {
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
// END movement_config.py

return { FIELD, GOAL_TOP, GOAL_BOTTOM, PLAYER_RADIUS, BALL_RADIUS, PLAYER_MOVEMENT, movementInput };
})();
modules.gameplay = (() => {
// Match tuning approved in player-study/blind/Play.html.
// Sources: pov_fit.json, accel_rates.json, accel_launch.json and RESEARCH.md.
const SPRINT_MULTIPLIER = 1.3;
const SPRINT_SECONDS = 1.4699272967614017;
const RECOVERY_SECONDS = 1.99603043334436;
const START_RATE = 20;
const SHIFT_RATE = 25.5;
const QUICK_KICK = 0.340844;
const CARRY = { run: 0.10572193520888687, charge: 0.09978264319337904 };

// Predict one free step from the outgoing velocity. The correction only affects
// the displayed position and camera. No future inputs or buffered frames.
function displayBall(previous, match, dt, damping) {
  const { ball, players, tick } = match.arena;
  if ((match.phase !== 'playing' && match.phase !== 'goal') || tick !== previous.tick + 1) return ball;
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

return { SPRINT_MULTIPLIER, SPRINT_SECONDS, RECOVERY_SECONDS, START_RATE, SHIFT_RATE, QUICK_KICK, CARRY, displayBall };
})();
modules.player_movement = (() => {
const { SPRINT_MULTIPLIER, CARRY, START_RATE, SHIFT_RATE } = modules.gameplay;
const { FIELD, PLAYER_MOVEMENT, movementInput } = modules.config;

const TRAIL_LIFETIME = 0.36;
// Less than 0.02 px of remaining travel at the coasting rate.
const STOP_SPEED = 0.0001;

function stepPlayerMovement(player, inputX, inputY, sprinting, dt, radius = player.r, carrying = false, charging = false) {
  const inputLength = Math.hypot(inputX, inputY);
  const start = !player.lastInputX && !player.lastInputY;
  const aligned = inputLength > 0 && inputX / inputLength === player.lastInputX && inputY / inputLength === player.lastInputY;
  const initialSpeed = Math.hypot(player.vx, player.vy);
  if (!inputLength) player.startRate = null;
  else if (start) player.startRate = initialSpeed < 0.02 ? START_RATE : null;
  else if (!aligned || player.lastSprint !== !!sprinting) {
    player.startRate = aligned && sprinting && initialSpeed >= 0.085 ? SHIFT_RATE : null;
  }
  const input = movementInput(player, inputX, inputY, sprinting);
  const directionLength = input.divisor;
  const rate = carrying ? input.rate : player.startRate ?? input.rate;
  let speed = sprinting ? player.sprintSpeed : player.runSpeed;
  if (carrying) {
    speed = player.runSpeed * ((charging ? CARRY.charge : CARRY.run) / PLAYER_MOVEMENT.runSpeed);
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
  player.x = Math.min(FIELD.width - radius, Math.max(radius, nextX));
  player.y = Math.min(FIELD.height - radius, Math.max(radius, nextY));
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

return { stepPlayerMovement };
})();
modules.arena = (() => {
const solver = {};
const { FIELD, BALL_RADIUS, GOAL_TOP, GOAL_BOTTOM } = modules.config;
const { stepPlayerMovement } = modules.player_movement;
const { SPRINT_SECONDS, RECOVERY_SECONDS, QUICK_KICK } = modules.gameplay;

const physics = solver.default ?? globalThis.CourtPhysics;
const DT = physics.DT;
const { width, height } = FIELD;
const clearance = (FIELD.postRadius + BALL_RADIUS) / width;
const goal = {
  top: GOAL_TOP / width, bottom: GOAL_BOTTOM / width,
  endInset: 19 / physics.REFERENCE,
  offset: FIELD.postOffset / width,
  postRadius: FIELD.postRadius / width,
  clearance,
  netDepth: (FIELD.postOffset + FIELD.goalDepth - BALL_RADIUS) / width,
  sideInset: Math.sqrt(clearance ** 2 - (FIELD.postOffset / width) ** 2)
};

function move(p, { x = 0, y = 0, shift, charging, action }, ball) {
  if (!shift) p.sprintLocked = false;
  const sprint = shift && !p.sprintLocked && !charging && Boolean(x || y);
  if (sprint) {
    p.stamina -= DT / SPRINT_SECONDS;
    if (p.stamina < 1e-10) {
      p.stamina = 0;
      p.sprintLocked = true;
    }
  } else p.stamina = Math.min(1, p.stamina + DT / RECOVERY_SECONDS);

  const full = action === 'release' && p.charge >= 1;
  p.charge = charging ? Math.min(1, p.charge + DT) : 0;
  p.kickRing = charging ? (p.charge >= 1 ? 'super' : 'normal') : null;
  const carrying = ball && Math.hypot(p.x - ball.x, p.y - ball.y) <= physics.getWeightTuning().carryRangePx * width / physics.REFERENCE
    && x * (ball.x - p.x) + y * (ball.y - p.y) > 0;
  stepPlayerMovement(p, x, y, sprint, DT, 0, carrying, charging);
  if (action === 'quick') return QUICK_KICK;
  return action ? physics.KICK * (full ? 1.3 : 1) : 0;
}

function createArena(players) {
  const state = {
    ball: { position: [0.5, height / (2 * width)], velocity: [0, 0], goal },
    contact: { get restitution() { return physics.CONTACT_RESTITUTION; } },
    extents: [1, height / width], range: physics.RANGE, rebounds: 0
  };
  const ball = { x: width / 2, y: height / 2, r: BALL_RADIUS, vx: 0, vy: 0, speed: 0,
    lastKickTick: -Infinity, lastWallBounceTick: -Infinity };
  const bodies = players.map((p, i) => {
    Object.assign(p, { id: p.team + i, stamina: 1, charge: 0 });
    return { id: p.id, inset: 0, position: [0, 0], velocity: [0, 0] };
  });
  let tick = 0;

  function predictBallPath(dt, count, stride) {
    const copy = { ball: { position: [...state.ball.position], velocity: [...state.ball.velocity], goal }, rebounds: 0 };
    const allowGoalBox = Boolean(state.concedingTeam);
    const path = [];
    for (let i = 1; i <= count * stride; i++) {
      physics.advanceBall(copy, dt, state.extents, allowGoalBox);
      if (i % stride === 0 || copy.concedingTeam) {
        path.push({ x: copy.ball.position[0] * width, y: copy.ball.position[1] * width,
          time: i * dt, concedingTeam: copy.concedingTeam });
      }
      if (copy.concedingTeam) break;
    }
    return path;
  }

  // The score is locked after a goal, while players, contacts, and net rebounds stay live.
  function stepGoal(inputs = []) {
    if (!Array.isArray(inputs)) inputs = [inputs];
    tick++;
    const kicks = players.map((p, i) => move(p, inputs[i] ?? {}, ball));
    syncBodies();
    const before = state.rebounds;
    physics.advanceBall(state, DT, state.extents, true);
    physics.solveContacts(state, bodies, true);
    syncPlayers();
    if (state.rebounds !== before) {
      ball.lastWallBounceTick = tick;
      ball.lastWallKickerId = ball.lastKickPlayerId;
    }
    for (const [i, body] of bodies.entries()) {
      const p = players[i];
      if (p.strikeFlash && (p.strikeFlash.progress += DT / 0.16) >= 1) p.strikeFlash = null;
      if (kicks[i]) {
        physics.kickBall(state, body, kicks[i]);
        if (state.kick.hit) {
          p.strikeFlash = { kind: kicks[i] > QUICK_KICK ? 'super' : 'normal', progress: 0 };
          ball.lastKickTick = tick;
          ball.lastKickPlayerId = p.id;
        }
      }
    }
    syncBall();
  }

  function syncBodies() {
    for (const [i, p] of players.entries()) {
      bodies[i].position = [p.x / width, p.y / width];
      bodies[i].velocity = [p.vx, p.vy];
    }
  }

  function syncPlayers() {
    for (const [i, body] of bodies.entries()) {
      const p = players[i];
      p.x = body.position[0] * width;
      p.y = body.position[1] * width;
      [p.vx, p.vy] = body.velocity;
    }
  }

  function step(inputs) {
    if (!Array.isArray(inputs)) inputs = [inputs];
    tick++;
    const kicks = players.map((p, i) => move(p, inputs[i] ?? {}, ball));
    syncBodies();
    const before = state.rebounds;
    physics.stepArena(state, bodies, 0);
    syncPlayers();
    if (state.rebounds !== before) {
      ball.lastWallBounceTick = tick;
      ball.lastWallKickerId = ball.lastKickPlayerId;
    }
    for (const [i, body] of bodies.entries()) {
      const p = players[i];
      if (state.lastContact === p.id) ball.lastTouchedBy = p.team;
      if (p.strikeFlash && (p.strikeFlash.progress += DT / 0.16) >= 1) p.strikeFlash = null;
      if (kicks[i] && !state.concedingTeam) {
        physics.kickBall(state, body, kicks[i]);
        if (state.kick.hit) {
          p.strikeFlash = { kind: kicks[i] > QUICK_KICK ? 'super' : 'normal', progress: 0 };
          ball.lastKickTick = tick;
          ball.lastKickPlayerId = p.id;
          ball.lastTouchedBy = p.team;
        }
      }
    }
    if (state.goalRemainder > 0) {
      physics.advanceBall(state, state.goalRemainder, state.extents, true);
      state.goalRemainder = 0;
      physics.solveContacts(state, bodies, true);
      syncPlayers();
    }
    syncBall();
    return state.concedingTeam;
  }

  function syncBall() {
    ball.x = state.ball.position[0] * width;
    ball.y = state.ball.position[1] * width;
    ball.vx = state.ball.velocity[0] * width;
    ball.vy = state.ball.velocity[1] * width;
    ball.speed = Math.hypot(ball.vx, ball.vy);
  }
  function setBall(x, y, vx = 0, vy = 0) {
    state.ball.position[0] = x / width;
    state.ball.position[1] = y / width;
    state.ball.velocity[0] = vx / width;
    state.ball.velocity[1] = vy / width;
    syncBall();
  }
  return { players, ball, step, stepGoal, afterGoal: () => stepGoal([]), predictBallPath, setBall, get tick() { return tick; } };
}

return { physics, DT, goal, createArena, SPRINT_SECONDS };
})();
modules.theme = (() => {
// Centralized visual theme & custom-asset configuration for Megaball.
// Edit colors, proportions, or drop custom PNG/SVG sprites into prototype/assets/
// and reference them in `assets` below to restyle goals, pitch, players, ball, and HUD!

const THEMES = {
  stadium: {
    id: 'stadium',
    name: 'Стадион (Эталон)',
    goalStyle: 'metal', // 'metal' | 'wood'

    // Stadium surround & pitch grass (matched to 1080p Megaball stadium reference)
    pitch: {
      backdrop: '#3e7322',
      apronInner: '#82be44',
      apronOuter: '#548e29',
      stripeLight: '#a6df5b',
      stripeDark: '#99d450',
      wearColor: 'rgba(112, 162, 42, 0.24)',
      lineColor: '#ffffff',
      lineShadow: 'rgba(30, 75, 10, 0.16)',
      gkBlueLine: '#0888ff',
      gkBlueFill: 'rgba(8, 136, 255, 0.05)',
      gkRedLine: '#e81e25',
      gkRedFill: 'rgba(232, 30, 37, 0.05)',
      floodlightGlow: 'rgba(255, 252, 210, 0.14)',
      vignetteEdge: 'rgba(10, 35, 5, 0.22)',
      showBenchZone: true
    },

    // Standing 2.5D/3D goal perspective & materials
    goals: {
      // Elevation projection of the standing front crossbar relative to ground posts:
      // Outward X (away from field center) + Upward Y (toward top of screen)
      postHeightX: 50,
      postHeightY: 50,
      // Slight elevation & backward lean of the rear net top bar
      backTopShiftX: 3,
      backTopShiftY: 46,

      outlineColor: '#22262c',
      pipeLight: '#f1f5f9',
      pipeMid: '#cbd5e1',
      pipeDark: '#8692a2',
      bluePadLight: '#36a8ff',
      bluePadMid: '#0c7ce8',
      bluePadDark: '#074e9e',
      redPadLight: '#ff4b4b',
      redPadMid: '#dc1e26',
      redPadDark: '#8f1117',
      netStroke: 'rgba(255, 255, 255, 0.88)',
      netBackStroke: 'rgba(240, 248, 255, 0.56)',
      netShadow: 'rgba(18, 48, 8, 0.24)',
      floorTint: 'rgba(22, 52, 12, 0.10)'
    },

    // Players, bold yellow kick ring, and vivid sprint comet trail
    players: {
      blueRing: '#1888ff',
      blueRingDark: '#0a4da6',
      blueFillTop: '#3da0ff',
      blueFillBot: '#144291',
      redRing: '#e81e25',
      redRingDark: '#8f0f14',
      redFillTop: '#f44336',
      redFillBot: '#8b141a',

      // Bold yellow kick halo (matched to reference thickness!)
      kickRingColor: '#ffea00',
      kickRingGlow: 'rgba(255, 234, 0, 0.65)',
      kickRingWidth: 12.5,
      superRingColor: '#ffd000',
      superRingInner: '#fff799',
      superRingGlow: 'rgba(255, 185, 0, 0.85)',
      superRingWidth: 15.5,

      // Vivid tapered sprint comet trail (replaces stamina circle!)
      blueTrailCore: [10, 155, 255],
      blueTrailHot: [120, 225, 255],
      redTrailCore: [238, 20, 26],
      redTrailHot: [255, 115, 95],
      trailMaxLen: 128,

      nameplateColor: '#111827',
      nameplateStroke: 'rgba(255, 255, 255, 0.72)'
    },

    ball: {
      light: '#ffffff',
      mid: '#eceff4',
      shade: '#b6c0ce',
      patch: '#1d2430',
      outline: '#11161f',
      shadow: 'rgba(12, 34, 6, 0.30)'
    },

    // Optional drop-in custom PNG/SVG image overrides (leave null for procedural canvas art).
    // Example: place your file in prototype/assets/goal_left.png and set goalLeft: './assets/goal_left.png'
    assets: {
      pitchBackground: null, // Full field + surround art (1854x954 logical coords or 16:9)
      pitchOverlay: null,    // Screen-edge stadium/frame decorations drawn over apron
      goalLeftBack: null,    // Optional sprite behind players for left goal
      goalLeftFront: null,   // Optional sprite above players (crossbar/roof) for left goal
      goalRightBack: null,
      goalRightFront: null,
      ballSprite: null,      // Optional custom ball PNG (square, transparent background)
      avatars: {
        // Optional circular portrait PNGs by presetId or player name:
        // kerzhakov: './assets/avatar_kerzhakov.png',
        // buffon: './assets/avatar_buffon.png',
        // dida: './assets/avatar_dida.png'
      }
    }
  },

  jungle: {
    id: 'jungle',
    name: 'Джунгли (Деревянные ворота)',
    goalStyle: 'wood',

    pitch: {
      backdrop: '#447626',
      apronInner: '#8cc547',
      apronOuter: '#5d952d',
      stripeLight: '#aae25d',
      stripeDark: '#9cd752',
      wearColor: 'rgba(120, 168, 45, 0.24)',
      lineColor: '#ffffff',
      lineShadow: 'rgba(30, 75, 10, 0.16)',
      gkBlueLine: '#1592ff',
      gkBlueFill: 'rgba(21, 146, 255, 0.05)',
      gkRedLine: '#e82328',
      gkRedFill: 'rgba(232, 35, 40, 0.05)',
      floodlightGlow: 'rgba(255, 245, 185, 0.16)',
      vignetteEdge: 'rgba(20, 46, 8, 0.24)',
      showBenchZone: false
    },

    goals: {
      postHeightX: 50,
      postHeightY: 50,
      backTopShiftX: 3,
      backTopShiftY: 46,

      outlineColor: '#3d1908',
      pipeLight: '#c86a2b',
      pipeMid: '#9c4818',
      pipeDark: '#6b2c0c',
      bluePadLight: '#36a8ff',
      bluePadMid: '#0c7ce8',
      bluePadDark: '#074e9e',
      redPadLight: '#ff4b4b',
      redPadMid: '#dc1e26',
      redPadDark: '#8f1117',
      netStroke: 'rgba(255, 252, 240, 0.86)',
      netBackStroke: 'rgba(245, 240, 220, 0.54)',
      netShadow: 'rgba(25, 48, 8, 0.26)',
      floorTint: 'rgba(32, 52, 14, 0.11)'
    },

    players: {
      blueRing: '#1888ff',
      blueRingDark: '#0a4da6',
      blueFillTop: '#3da0ff',
      blueFillBot: '#144291',
      redRing: '#e81e25',
      redRingDark: '#8f0f14',
      redFillTop: '#f44336',
      redFillBot: '#8b141a',

      kickRingColor: '#ffea00',
      kickRingGlow: 'rgba(255, 234, 0, 0.65)',
      kickRingWidth: 12.5,
      superRingColor: '#ffd000',
      superRingInner: '#fff799',
      superRingGlow: 'rgba(255, 185, 0, 0.85)',
      superRingWidth: 15.5,

      blueTrailCore: [10, 155, 255],
      blueTrailHot: [120, 225, 255],
      redTrailCore: [238, 20, 26],
      redTrailHot: [255, 115, 95],
      trailMaxLen: 128,

      nameplateColor: '#111827',
      nameplateStroke: 'rgba(255, 255, 255, 0.72)'
    },

    ball: {
      light: '#ffffff',
      mid: '#eceff4',
      shade: '#b6c0ce',
      patch: '#1d2430',
      outline: '#11161f',
      shadow: 'rgba(12, 34, 6, 0.30)'
    },

    assets: {
      pitchBackground: null,
      pitchOverlay: null,
      goalLeftBack: null,
      goalLeftFront: null,
      goalRightBack: null,
      goalRightFront: null,
      ballSprite: null,
      avatars: {}
    }
  }
};

function createAssetStore(onLoad) {
  const cache = new Map();
  return {
    get(src) {
      if (!src) return null;
      let entry = cache.get(src);
      if (!entry) {
        const img = new Image();
        entry = { img, loaded: false, failed: false };
        img.onload = () => {
          entry.loaded = true;
          onLoad?.();
        };
        img.onerror = () => { entry.failed = true; };
        img.src = src;
        cache.set(src, entry);
      }
      return entry.loaded && !entry.failed ? entry.img : null;
    }
  };
}

return { THEMES, createAssetStore };
})();
modules.renderer = (() => {
const { DT } = modules.arena;
const { FIELD, GOAL_TOP, GOAL_BOTTOM } = modules.config;
const { THEMES, createAssetStore } = modules.theme;

// Asset bounds are independent of the camera viewport.
const VIEW_PAD_X = 128;
const VIEW_PAD_Y = 78;
const VIEW_W = FIELD.width + VIEW_PAD_X * 2;
const VIEW_H = FIELD.height + VIEW_PAD_Y * 2;

// Player-view recordings at 1920 × 1080. Convert all offsets to scene units.
const POV_SCALE = 1669.5 / FIELD.width;
const PAN_X = 60 / POV_SCALE;
const PAN_Y = 108 / POV_SCALE;

function follow(current, target, limit, blend) {
  const next = current + (target - current) * blend;
  const settled = Math.abs(target - next) < 0.05 ? target : next;
  return Math.max(-limit, Math.min(limit, settled));
}

class GameRenderer {
  constructor(canvas, themeId = 'stadium', onAssetLoad) {
    this.panX = 0;
    this.panY = 0;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.theme = THEMES[themeId] || THEMES.stadium;
    this.assets = createAssetStore(onAssetLoad);
  }

  setTheme(themeId) {
    if (THEMES[themeId]) {
      this.theme = THEMES[themeId];
    }
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }
    this.dpr = dpr;
    this.cssW = w;
    this.cssH = h;
  }

  updateCamera({ players, ball }, dt) {
    // Smooth the midpoint before limiting travel at the sides of the pitch.
    const blend = dt === undefined ? 1 : -Math.expm1(-2.25 * dt);
    const x = follow(this.panX, (players[0].x + ball.x - FIELD.width) / 2, PAN_X, blend);
    const y = follow(this.panY, (players[0].y + ball.y - FIELD.height) / 2, PAN_Y, blend);
    const changed = x !== this.panX || y !== this.panY;
    this.panX = x;
    this.panY = y;
    return changed;
  }

  render({ players, ball, time = 0, match }) {
    this.resize();

    const ctx = this.ctx;
    const dpr = this.dpr || 1;
    const cw = this.cssW || 1280;
    const ch = this.cssH || 720;

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = this.theme.pitch.backdrop;
    ctx.fillRect(0, 0, cw, ch);

    // Keep the touchlines in view even with a toolbar or a wide window.
    const scale = Math.min(cw * POV_SCALE / 1920, ch / (FIELD.height + 32));
    const marginY = (ch / scale - FIELD.height) / 2;
    const maxY = Math.max(0, marginY - 16);
    const spectator = match && !match.human;
    const offsetX = (cw - FIELD.width * scale) / 2 - (spectator ? 0 : this.panX) * scale;
    const offsetY = (marginY - Math.max(-maxY, Math.min(maxY, spectator ? 0 : this.panY))) * scale;
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    this._drawPitch(ctx);
    this._drawGoals(ctx, false);
    for (const player of players) {
      this._drawPlayerTrail(ctx, player);
    }
    for (const player of players) {
      this._drawPlayer(ctx, player, time, !match || (match.human && player === players[0]));
    }
    this._drawBall(ctx, ball);
    this._drawGoals(ctx, true);

    const overlayImg = this.assets.get(this.theme.assets.pitchOverlay);
    if (overlayImg) {
      ctx.drawImage(overlayImg, -VIEW_PAD_X, -VIEW_PAD_Y, VIEW_W, VIEW_H);
    }

    ctx.restore();
    if (match) drawHud(ctx, match, cw, ch, dpr);
  }

  _drawPitch(ctx) {
    const W = FIELD.width;
    const H = FIELD.height;
    const tp = this.theme.pitch;

    // Optional full custom pitch artwork override
    const customBg = this.assets.get(this.theme.assets.pitchBackground);
    if (customBg) {
      ctx.drawImage(customBg, -VIEW_PAD_X, -VIEW_PAD_Y, VIEW_W, VIEW_H);
      return;
    }

    // Outer grass apron (richer darker green surround)
    const apronPadX = 240;
    const apronPadY = 240;
    const apronGrad = ctx.createRadialGradient(
      W * 0.5, H * 0.5, 280,
      W * 0.5, H * 0.5, W * 0.78
    );
    apronGrad.addColorStop(0, tp.apronInner);
    apronGrad.addColorStop(1, tp.apronOuter);
    ctx.fillStyle = apronGrad;
    ctx.fillRect(-apronPadX, -apronPadY, W + apronPadX * 2, H + apronPadY * 2);

    // Subtle decorative stadium technical area marking at bottom edge (like reference!)
    if (tp.showBenchZone) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
      ctx.lineWidth = 4.5;
      ctx.setLineDash([14, 12]);
      ctx.beginPath();
      const bx0 = W * 0.5 - 125;
      const bx1 = W * 0.5 + 125;
      const byTop = H + 34;
      const byBot = H + 92;
      ctx.moveTo(bx0, byBot);
      ctx.lineTo(bx0 + 18, byTop);
      ctx.lineTo(bx1 - 18, byTop);
      ctx.lineTo(bx1, byBot);
      ctx.stroke();
      ctx.setLineDash([]);

      // Three subtle entry arrows inside technical zone
      ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
      for (const ox of [-30, 0, 30]) {
        const ax = W * 0.5 + ox;
        const ay = byTop + 16;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - 7, ay + 10);
        ctx.lineTo(ax - 2.5, ay + 10);
        ctx.lineTo(ax - 2.5, ay + 20);
        ctx.lineTo(ax + 2.5, ay + 20);
        ctx.lineTo(ax + 2.5, ay + 10);
        ctx.lineTo(ax + 7, ay + 10);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // 7 alternating vertical grass stripes inside white lines
    const stripeW = W / FIELD.stripesCount;
    for (let i = 0; i < FIELD.stripesCount; i++) {
      ctx.fillStyle = i % 2 === 0 ? tp.stripeLight : tp.stripeDark;
      ctx.fillRect(i * stripeW, 0, stripeW + 0.8, H);
    }

    // Organic worn goalkeeper turf patches inside both GK boxes (subtle authentic reference detail!)
    this._drawGkTurfWear(ctx, 'left', tp.wearColor);
    this._drawGkTurfWear(ctx, 'right', tp.wearColor);

    // Subtle stadium floodlight radiance + edge vignette
    const pitchGlow = ctx.createRadialGradient(W * 0.5, H * 0.42, 120, W * 0.5, H * 0.5, W * 0.68);
    pitchGlow.addColorStop(0, tp.floodlightGlow);
    pitchGlow.addColorStop(0.75, 'rgba(0, 0, 0, 0)');
    pitchGlow.addColorStop(1, tp.vignetteEdge);
    ctx.fillStyle = pitchGlow;
    ctx.fillRect(-apronPadX, -apronPadY, W + apronPadX * 2, H + apronPadY * 2);

    // Soft top & bottom stadium floodlight pools on apron edges
    const drawLightPool = (lx, ly, lr) => {
      const g = ctx.createRadialGradient(lx, ly, 10, lx, ly, lr);
      g.addColorStop(0, 'rgba(255, 255, 210, 0.16)');
      g.addColorStop(1, 'rgba(255, 255, 210, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, lr, 0, Math.PI * 2);
      ctx.fill();
    };
    drawLightPool(W * 0.18, -75, 260);
    drawLightPool(W * 0.50, -85, 310);
    drawLightPool(W * 0.82, -75, 260);

    // White pitch lines (crisp with micro-grounding shadow)
    ctx.save();
    ctx.strokeStyle = tp.lineColor;
    ctx.lineWidth = FIELD.lineWidth;
    ctx.lineJoin = 'miter';
    ctx.shadowColor = tp.lineShadow;
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1;

    // Outer pitch rectangle
    ctx.lineWidth = 9;
    ctx.strokeRect(0, 0, W, H);
    ctx.lineWidth = FIELD.lineWidth;

    // Halfway line
    ctx.beginPath();
    ctx.moveTo(W * 0.5, 0);
    ctx.lineTo(W * 0.5, H);
    ctx.stroke();

    // Center circle & center spot
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, FIELD.centerCircleR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = tp.lineColor;
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, 7.5, 0, Math.PI * 2);
    ctx.fill();

    // Penalty boxes & penalty arcs
    const penTop = (H - FIELD.penaltyHeight) * 0.5;
    ctx.strokeRect(0, penTop, FIELD.penaltyDepth, FIELD.penaltyHeight);
    ctx.strokeRect(W - FIELD.penaltyDepth, penTop, FIELD.penaltyDepth, FIELD.penaltyHeight);

    const arcCenterX = FIELD.penaltyDepth - FIELD.penaltyArcInset;
    const arcAngle = Math.acos(FIELD.penaltyArcInset / FIELD.penaltyArcR);

    // Left penalty arc
    ctx.beginPath();
    ctx.arc(arcCenterX, H * 0.5, FIELD.penaltyArcR, -arcAngle, arcAngle);
    ctx.stroke();

    // Right penalty arc
    ctx.beginPath();
    ctx.arc(W - arcCenterX, H * 0.5, FIELD.penaltyArcR, Math.PI - arcAngle, Math.PI + arcAngle);
    ctx.stroke();
    ctx.restore();

    // Signature Colored GK Zones (Blue Left / Red Right!)
    const gkTop = (H - FIELD.gkHeight) * 0.5;
    ctx.save();
    ctx.lineWidth = 8;

    // Blue left GK zone
    ctx.fillStyle = tp.gkBlueFill;
    ctx.fillRect(0, gkTop, FIELD.gkDepth, FIELD.gkHeight);
    ctx.strokeStyle = tp.gkBlueLine;
    ctx.beginPath();
    ctx.moveTo(4, gkTop);
    ctx.lineTo(FIELD.gkDepth, gkTop);
    ctx.lineTo(FIELD.gkDepth, gkTop + FIELD.gkHeight);
    ctx.lineTo(4, gkTop + FIELD.gkHeight);
    ctx.stroke();

    // Red right GK zone
    ctx.fillStyle = tp.gkRedFill;
    ctx.fillRect(W - FIELD.gkDepth, gkTop, FIELD.gkDepth, FIELD.gkHeight);
    ctx.strokeStyle = tp.gkRedLine;
    ctx.beginPath();
    ctx.moveTo(W - 4, gkTop);
    ctx.lineTo(W - FIELD.gkDepth, gkTop);
    ctx.lineTo(W - FIELD.gkDepth, gkTop + FIELD.gkHeight);
    ctx.lineTo(W - 4, gkTop + FIELD.gkHeight);
    ctx.stroke();
    ctx.restore();
  }

  _drawGkTurfWear(ctx, side, color) {
    const W = FIELD.width;
    const H = FIELD.height;
    const isLeft = side === 'left';
    const cy = H * 0.5;
    const dir = isLeft ? 1 : -1;
    const gx = isLeft ? 4 : W - 4;

    ctx.save();
    ctx.fillStyle = color;

    // Organic irregular worn turf patch inside GK crease (matching ref_goal_left.png)
    const pts = [
      [0, -124], [32, -118], [52, -104], [46, -86], [70, -76],
      [78, -52], [94, -34], [88, -12], [98, 10], [84, 34],
      [90, 56], [72, 74], [64, 96], [42, 108], [26, 122], [0, 124]
    ];
    ctx.beginPath();
    ctx.moveTo(gx, cy + pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const mx = gx + dir * ((prev[0] + cur[0]) * 0.5);
      const my = cy + (prev[1] + cur[1]) * 0.5;
      ctx.quadraticCurveTo(gx + dir * prev[0], cy + prev[1], mx, my);
    }
    ctx.lineTo(gx, cy + 124);
    ctx.closePath();
    ctx.fill();

    // Subtle irregular scattered grass scuff marks outside the main patch
    const flecks = [
      [78, -92, 13, 8, 0.4],
      [96, -54, 11, 7, -0.3],
      [108, -16, 12, 9, 0.2],
      [104, 24, 10, 7, -0.5],
      [92, 66, 14, 8, 0.3],
      [68, 102, 11, 7, -0.2]
    ];
    for (const [dx, dy, rx, ry, rot] of flecks) {
      ctx.beginPath();
      ctx.ellipse(gx + dir * dx, cy + dy, rx, ry, dir * rot, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Compute exact 2.5D/3D standing goal geometry (matched to Megaball reference perspective!)
  _getGoalGeom(side) {
    const W = FIELD.width;
    const GD = FIELD.goalDepth;
    const GT = GOAL_TOP;
    const GB = GOAL_BOTTOM;
    const tg = this.theme.goals;

    const isLeft = side === 'left';
    const dir = isLeft ? -1 : 1; // outward direction away from pitch
    const gx = isLeft ? -FIELD.postOffset : W + FIELD.postOffset;

    // Ground footprint
    const gFrontTop = { x: gx, y: GT };
    const gFrontBot = { x: gx, y: GB };
    const gBackTop = { x: gx + dir * GD, y: GT };
    const gBackBot = { x: gx + dir * GD, y: GB };

    // Elevated standing front crossbar (rises UP & OUTWARD from goal line!)
    const crossTop = { x: gx + dir * tg.postHeightX, y: GT - tg.postHeightY };
    const crossBot = { x: gx + dir * tg.postHeightX, y: GB - tg.postHeightY };

    // Elevated rear net support bar
    const backTop = {
      x: gx + dir * (GD + tg.backTopShiftX),
      y: GT - tg.backTopShiftY
    };
    const backBot = {
      x: gx + dir * (GD + tg.backTopShiftX),
      y: GB - tg.backTopShiftY
    };

    return {
      isLeft,
      dir,
      gx,
      gFrontTop,
      gFrontBot,
      gBackTop,
      gBackBot,
      crossTop,
      crossBot,
      backTop,
      backBot
    };
  }

  _drawGoals(ctx, foreground) {
    // Check optional custom sprite overrides first
    if (!foreground) {
      const lBack = this.assets.get(this.theme.assets.goalLeftBack);
      const rBack = this.assets.get(this.theme.assets.goalRightBack);
      if (lBack) this._drawGoalSprite(ctx, lBack, 'left');
      else this._drawStandingGoalBack(ctx, 'left');

      if (rBack) this._drawGoalSprite(ctx, rBack, 'right');
      else this._drawStandingGoalBack(ctx, 'right');
      return;
    }

    const lFront = this.assets.get(this.theme.assets.goalLeftFront);
    const rFront = this.assets.get(this.theme.assets.goalRightFront);
    if (lFront) this._drawGoalSprite(ctx, lFront, 'left');
    else this._drawStandingGoalFront(ctx, 'left');

    if (rFront) this._drawGoalSprite(ctx, rFront, 'right');
    else this._drawStandingGoalFront(ctx, 'right');
  }

  _drawGoalSprite(ctx, img, side) {
    const GD = FIELD.goalDepth;
    const padX = 56;
    const padTop = 64;
    const padBot = 24;
    const drawW = GD + padX;
    const drawH = FIELD.goalHeight + padTop + padBot;
    const x = side === 'left' ? -GD - 42 : FIELD.width - 14;
    const y = GOAL_TOP - padTop;
    ctx.drawImage(img, x, y, drawW, drawH);
  }

  // Pass 1 (UNDER players & ball): cast turf shadow, goal floor, ground rails, back net wall
  _drawStandingGoalBack(ctx, side) {
    const g = this._getGoalGeom(side);
    const tg = this.theme.goals;

    ctx.save();

    // 1. Cast ground shadow of the standing 3D goal & net grid onto the grass!
    const shX = g.dir * 26;
    const shY = 14;
    ctx.save();
    ctx.fillStyle = tg.floorTint;
    ctx.beginPath();
    ctx.moveTo(g.gFrontTop.x, g.gFrontTop.y);
    ctx.lineTo(g.gBackTop.x, g.gBackTop.y);
    ctx.lineTo(g.gBackBot.x, g.gBackBot.y);
    ctx.lineTo(g.gFrontBot.x, g.gFrontBot.y);
    ctx.closePath();
    ctx.fill();

    // Shadow of the elevated roof net mesh & crossbar projected on turf
    ctx.strokeStyle = tg.netShadow;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    const sCT = { x: g.crossTop.x + shX, y: g.crossTop.y + shY };
    const sCB = { x: g.crossBot.x + shX, y: g.crossBot.y + shY };
    const sBT = { x: g.backTop.x + shX, y: g.backTop.y + shY };
    const sBB = { x: g.backBot.x + shX, y: g.backBot.y + shY };
    const rows = 13;
    for (let i = 0; i <= rows; i++) {
      const t = i / rows;
      ctx.moveTo(this._lerp(sCT.x, sCB.x, t), this._lerp(sCT.y, sCB.y, t));
      ctx.lineTo(this._lerp(sBT.x, sBB.x, t), this._lerp(sBT.y, sBB.y, t));
    }
    for (let j = 1; j <= 3; j++) {
      const u = j / 4;
      ctx.moveTo(this._lerp(sCT.x, sBT.x, u), this._lerp(sCT.y, sBT.y, u));
      ctx.lineTo(this._lerp(sCB.x, sBB.x, u), this._lerp(sCB.y, sBB.y, u));
    }
    ctx.stroke();

    // Shadow of standing posts & crossbar silhouette
    ctx.lineWidth = 11;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(g.gFrontTop.x, g.gFrontTop.y);
    ctx.lineTo(sCT.x, sCT.y);
    ctx.lineTo(sCB.x, sCB.y);
    ctx.lineTo(g.gFrontBot.x, g.gFrontBot.y);
    ctx.moveTo(sCT.x, sCT.y);
    ctx.lineTo(sBT.x, sBT.y);
    ctx.lineTo(sBB.x, sBB.y);
    ctx.lineTo(sCB.x, sCB.y);
    ctx.stroke();
    ctx.restore();

    // 2. Back vertical net wall (drawn UNDER players/ball so ball sits IN FRONT of back net!)
    this._drawQuadNet(ctx, g.backTop, g.gBackTop, g.gBackBot, g.backBot, 3, 13, tg.netBackStroke, 2.2, 0);

    // 3. Top side net wall (farther north from camera, slightly behind players near top post)
    this._drawQuadNet(ctx, g.crossTop, g.backTop, g.gBackTop, g.gFrontTop, 4, 4, tg.netBackStroke, 2.4, 0);

    // 4. Ground base pipes (top ground bar, back ground bar, bottom ground bar)
    const tubeW = this.theme.goalStyle === 'wood' ? 11 : 9.5;
    this._drawGoalTube(ctx, g.gFrontTop, g.gBackTop, tubeW);
    this._drawGoalTube(ctx, g.gBackTop, g.gBackBot, tubeW);
    this._drawGoalTube(ctx, g.gBackBot, g.gFrontBot, tubeW);

    // Rear vertical stanchion posts (back corners rising from ground to rear top rail)
    this._drawGoalTube(ctx, g.gBackTop, g.backTop, tubeW * 0.92);
    this._drawGoalTube(ctx, g.gBackBot, g.backBot, tubeW * 0.92);

    // Rear upper horizontal rail connecting top & bottom back stanchions
    this._drawGoalTube(ctx, g.backTop, g.backBot, tubeW * 0.88);

    ctx.restore();
  }

  // Pass 2 (OVER players & ball): roof net, bottom side net, standing front uprights, elevated crossbar & team pad!
  _drawStandingGoalFront(ctx, side) {
    const g = this._getGoalGeom(side);
    const tg = this.theme.goals;
    const isWood = this.theme.goalStyle === 'wood';

    ctx.save();

    // 1. Elevated roof net (stretching between elevated front crossbar & rear top rail — players go UNDER it!)
    this._drawQuadNet(ctx, g.crossTop, g.backTop, g.backBot, g.crossBot, 3, 14, tg.netStroke, 2.7, 3.2);

    // 2. Bottom side net face (fully facing camera on the south side of the goal!)
    this._drawQuadNet(ctx, g.crossBot, g.backBot, g.gBackBot, g.gFrontBot, 4, 4, tg.netStroke, 2.6, 0);

    // 3. Re-stroke bottom trapezoidal frame bars cleanly over the bottom side net cords (crisp enclosed metal window!)
    const sideTubeW = isWood ? 11.5 : 10;
    this._drawGoalTube(ctx, g.gBackBot, g.gFrontBot, sideTubeW * 0.96);
    this._drawGoalTube(ctx, g.gBackBot, g.backBot, sideTubeW * 0.94);

    // Upper side support bars (connecting elevated crossbar corners to rear top stanchions)
    this._drawGoalTube(ctx, g.crossTop, g.backTop, sideTubeW);
    this._drawGoalTube(ctx, g.crossBot, g.backBot, sideTubeW);

    // Standing front posts and elevated crossbar with the team-colored center pad
    const mainTubeW = isWood ? 20 : 2 * FIELD.postRadius;
    this._drawGoalTube(ctx, g.gFrontTop, g.crossTop, mainTubeW);
    this._drawGoalTube(ctx, g.gFrontBot, g.crossBot, mainTubeW);
    this._drawCrossbarWithPad(ctx, g.crossTop, g.crossBot, mainTubeW + 1.5, g.isLeft);

    // 6. Jungle wood theme extra details: knotted team-colored rope bindings at top & bottom corners!
    if (isWood) {
      this._drawWoodRopeKnot(ctx, g.crossTop, g.isLeft);
      this._drawWoodRopeKnot(ctx, g.crossBot, g.isLeft);
    }

    ctx.restore();
  }

  // Draws a perspective-mapped net mesh across any 4-corner quad (p00, p10, p11, p01)
  _drawQuadNet(ctx, p00, p10, p11, p01, cols, rows, strokeColor, lineWidth, sagPx = 0) {
    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();

    // Horizontal/cross strands (between u=0 and u=1)
    for (let r = 1; r < rows; r++) {
      const v = r / rows;
      const ax = this._lerp(p00.x, p01.x, v);
      const ay = this._lerp(p00.y, p01.y, v);
      const bx = this._lerp(p10.x, p11.x, v);
      const by = this._lerp(p10.y, p11.y, v);
      ctx.moveTo(ax, ay);
      if (sagPx !== 0) {
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5 + sagPx;
        ctx.quadraticCurveTo(mx, my, bx, by);
      } else {
        ctx.lineTo(bx, by);
      }
    }

    // Longitudinal strands (between v=0 and v=1)
    for (let c = 1; c < cols; c++) {
      const u = c / cols;
      const ax = this._lerp(p00.x, p10.x, u);
      const ay = this._lerp(p00.y, p10.y, u);
      const bx = this._lerp(p01.x, p11.x, u);
      const by = this._lerp(p01.y, p11.y, u);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }

    ctx.stroke();
    ctx.restore();
  }

  // Draws a 3D cylindrical shaded pipe/log segment with crisp outline & specular highlight
  _drawGoalTube(ctx, a, b, width) {
    const tg = this.theme.goals;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // Normal vector perpendicular to segment for cylindrical shading offset
    const nx = -dy / len;
    const ny = dx / len;
    // Prefer highlight toward top-left
    const sign = (nx + ny) < 0 ? 1 : -1;
    const hx = nx * sign;
    const hy = ny * sign;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. Crisp dark cartoon/vector outer border
    ctx.strokeStyle = tg.outlineColor;
    ctx.lineWidth = width + 4.4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // 2. Dark underside shade
    ctx.strokeStyle = tg.pipeDark;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // 3. Main body tone shifted slightly toward light
    ctx.strokeStyle = tg.pipeMid;
    ctx.lineWidth = width * 0.78;
    ctx.beginPath();
    ctx.moveTo(a.x + hx * width * 0.08, a.y + hy * width * 0.08);
    ctx.lineTo(b.x + hx * width * 0.08, b.y + hy * width * 0.08);
    ctx.stroke();

    // 4. Crisp specular highlight strip along lit edge
    ctx.strokeStyle = tg.pipeLight;
    ctx.lineWidth = width * 0.30;
    ctx.beginPath();
    ctx.moveTo(a.x + hx * width * 0.24, a.y + hy * width * 0.24);
    ctx.lineTo(b.x + hx * width * 0.24, b.y + hy * width * 0.24);
    ctx.stroke();

    ctx.restore();
  }

  _drawCrossbarWithPad(ctx, a, b, width, isLeft) {
    const tg = this.theme.goals;

    // Draw full standing cylindrical crossbar first
    this._drawGoalTube(ctx, a, b, width);

    // Draw signature centered team-colored bumper pad (29% .. 71% of crossbar length)
    const p1 = { x: this._lerp(a.x, b.x, 0.29), y: this._lerp(a.y, b.y, 0.29) };
    const p2 = { x: this._lerp(a.x, b.x, 0.71), y: this._lerp(a.y, b.y, 0.71) };
    const padW = width + 1.8;

    const padLight = isLeft ? tg.bluePadLight : tg.redPadLight;
    const padMid = isLeft ? tg.bluePadMid : tg.redPadMid;
    const padDark = isLeft ? tg.bluePadDark : tg.redPadDark;

    ctx.save();
    ctx.lineCap = 'butt';

    // Pad dark outline
    ctx.strokeStyle = tg.outlineColor;
    ctx.lineWidth = padW + 4.2;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y - 1.5);
    ctx.lineTo(p2.x, p2.y + 1.5);
    ctx.stroke();

    // Pad cylindrical gradient across X (vertical crossbar)
    const grad = ctx.createLinearGradient(p1.x - padW * 0.5, p1.y, p1.x + padW * 0.5, p1.y);
    grad.addColorStop(0.0, padLight);
    grad.addColorStop(0.32, padLight);
    grad.addColorStop(0.68, padMid);
    grad.addColorStop(1.0, padDark);

    ctx.strokeStyle = grad;
    ctx.lineWidth = padW;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    // Crisp glossy vertical sheen on left edge of pad
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(p1.x - padW * 0.24, p1.y + 6);
    ctx.lineTo(p2.x - padW * 0.24, p2.y - 6);
    ctx.stroke();

    // Diagonal glossy reflection stripe (like ref_goal_left.png!)
    const ry = this._lerp(p1.y, p2.y, 0.22);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(p1.x - padW * 0.34, ry + 7);
    ctx.lineTo(p1.x + padW * 0.16, ry - 4);
    ctx.stroke();

    ctx.restore();
  }

  _drawWoodRopeKnot(ctx, pt, isLeft) {
    const tg = this.theme.goals;
    const col = isLeft ? tg.bluePadMid : tg.redPadMid;
    const hi = isLeft ? tg.bluePadLight : tg.redPadLight;
    ctx.save();
    ctx.translate(pt.x, pt.y);
    ctx.fillStyle = col;
    ctx.strokeStyle = tg.outlineColor;
    ctx.lineWidth = 2.6;
    for (const dy of [-5, 3]) {
      ctx.beginPath();
      ctx.ellipse(0, dy, 10.5, 5.2, isLeft ? -0.25 : 0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = hi;
    ctx.beginPath();
    ctx.ellipse(-2, -6, 4.5, 1.8, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Tapered sprint trail drawn from the supplied trail points.
  _drawPlayerTrail(ctx, p) {
    const hist = p.sprintTrail;
    if (!hist || hist.length < 2) return;

    const tp = this.theme.players;
    const isBlue = p.team === 'blue';
    const [cr, cg, cb] = isBlue ? tp.blueTrailCore : tp.redTrailCore;
    const [hr, hg, hb] = isBlue ? tp.blueTrailHot : tp.redTrailHot;

    // Build clean spine starting at exact current player center up to trailMaxLen
    const spine = [{ x: p.x, y: p.y, life: Math.max(0.2, hist[0].life) }];
    let totalLen = 0;
    const maxLen = tp.trailMaxLen;

    for (let i = 0; i < hist.length; i++) {
      const prev = spine[spine.length - 1];
      const cur = hist[i];
      const seg = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      if (seg < 2.0) continue;
      if (totalLen + seg >= maxLen) {
        const remain = maxLen - totalLen;
        const frac = remain / seg;
        spine.push({
          x: prev.x + (cur.x - prev.x) * frac,
          y: prev.y + (cur.y - prev.y) * frac,
          life: cur.life
        });
        totalLen = maxLen;
        break;
      }
      spine.push({ x: cur.x, y: cur.y, life: cur.life });
      totalLen += seg;
    }

    if (spine.length < 2 || totalLen < 8) return;

    const headLife = Math.min(1, spine[0].life);
    const tailPt = spine[spine.length - 1];

    // Helper to build a smoothly tapered ribbon polygon along the spine
    const buildConePath = (widthScale) => {
      const leftPts = [];
      const rightPts = [];
      let dist = 0;

      for (let i = 0; i < spine.length; i++) {
        if (i > 0) {
          dist += Math.hypot(spine[i].x - spine[i - 1].x, spine[i].y - spine[i - 1].y);
        }
        const t = totalLen > 0 ? dist / totalLen : 0; // 0 at player -> 1 at tail tip

        // Tangent direction
        let tx, ty;
        if (i === 0) {
          tx = spine[1].x - spine[0].x;
          ty = spine[1].y - spine[0].y;
        } else if (i === spine.length - 1) {
          tx = spine[i].x - spine[i - 1].x;
          ty = spine[i].y - spine[i - 1].y;
        } else {
          tx = spine[i + 1].x - spine[i - 1].x;
          ty = spine[i + 1].y - spine[i - 1].y;
        }
        const tLen = Math.hypot(tx, ty) || 1;
        const nx = -ty / tLen;
        const ny = tx / tLen;

        // Wide right behind player circle (~0.90*r), tapering cleanly to rounded comet tip (~0.20*r)
        const halfW = p.r * (0.90 * (1 - t * 0.76) + 0.04) * widthScale;
        leftPts.push({ x: spine[i].x + nx * halfW, y: spine[i].y + ny * halfW });
        rightPts.push({ x: spine[i].x - nx * halfW, y: spine[i].y - ny * halfW });
      }

      // Compute tip tangent for rounded teardrop tail end
      const prevTail = spine[spine.length - 2];
      const tipDx = tailPt.x - prevTail.x;
      const tipDy = tailPt.y - prevTail.y;
      const tipAngle = Math.atan2(tipDy, tipDx);
      const tipR = p.r * 0.24 * widthScale;

      ctx.beginPath();
      ctx.moveTo(leftPts[0].x, leftPts[0].y);
      for (let i = 1; i < leftPts.length; i++) {
        ctx.lineTo(leftPts[i].x, leftPts[i].y);
      }
      ctx.arc(tailPt.x, tailPt.y, tipR, tipAngle - Math.PI * 0.5, tipAngle + Math.PI * 0.5, false);
      for (let i = rightPts.length - 1; i >= 0; i--) {
        ctx.lineTo(rightPts[i].x, rightPts[i].y);
      }
      ctx.closePath();
    };

    ctx.save();

    // Pass 1: Soft outer feathered aura glow (matches soft blurred comet edge in reference!)
    const outerGrad = ctx.createLinearGradient(p.x, p.y, tailPt.x, tailPt.y);
    outerGrad.addColorStop(0.0, `rgba(${cr}, ${cg}, ${cb}, ${(0.72 * headLife).toFixed(3)})`);
    outerGrad.addColorStop(0.65, `rgba(${cr}, ${cg}, ${cb}, ${(0.48 * headLife).toFixed(3)})`);
    outerGrad.addColorStop(1.0, `rgba(${cr}, ${cg}, ${cb}, 0)`);
    ctx.save();
    ctx.shadowColor = `rgba(${cr}, ${cg}, ${cb}, ${(0.80 * headLife).toFixed(3)})`;
    ctx.shadowBlur = 18;
    ctx.fillStyle = outerGrad;
    buildConePath(1.16);
    ctx.fill();
    ctx.restore();

    // Pass 2: Bold saturated comet core (rich solid color like РОНАЛДО 7 & Эль Манжо!)
    const coreGrad = ctx.createLinearGradient(p.x, p.y, tailPt.x, tailPt.y);
    coreGrad.addColorStop(0.0, `rgba(${cr}, ${cg}, ${cb}, ${(0.98 * headLife).toFixed(3)})`);
    coreGrad.addColorStop(0.70, `rgba(${cr}, ${cg}, ${cb}, ${(0.86 * headLife).toFixed(3)})`);
    coreGrad.addColorStop(0.92, `rgba(${cr}, ${cg}, ${cb}, ${(0.45 * headLife).toFixed(3)})`);
    coreGrad.addColorStop(1.0, `rgba(${cr}, ${cg}, ${cb}, ${(0.08 * headLife).toFixed(3)})`);
    ctx.fillStyle = coreGrad;
    buildConePath(0.96);
    ctx.fill();

    // Pass 3: Subtle bright inner energy streak
    const hotGrad = ctx.createLinearGradient(p.x, p.y, tailPt.x, tailPt.y);
    hotGrad.addColorStop(0.0, `rgba(${hr}, ${hg}, ${hb}, ${(0.48 * headLife).toFixed(3)})`);
    hotGrad.addColorStop(0.55, `rgba(${hr}, ${hg}, ${hb}, ${(0.22 * headLife).toFixed(3)})`);
    hotGrad.addColorStop(1.0, `rgba(${hr}, ${hg}, ${hb}, 0)`);
    ctx.fillStyle = hotGrad;
    buildConePath(0.50);
    ctx.fill();

    ctx.restore();
  }

  _drawPlayer(ctx, p, time, showBars) {
    const tp = this.theme.players;
    const isBlue = p.team === 'blue';
    const ringColor = isBlue ? tp.blueRing : tp.redRing;
    const darkRing = isBlue ? tp.blueRingDark : tp.redRingDark;
    const fillTop = isBlue ? tp.blueFillTop : tp.redFillTop;
    const fillBot = isBlue ? tp.blueFillBot : tp.redFillBot;

    ctx.save();

    // 1. Ground drop shadow (soft grounded ellipse)
    ctx.fillStyle = 'rgba(12, 34, 6, 0.26)';
    ctx.beginPath();
    ctx.ellipse(p.x + 1, p.y + p.r * 0.20, p.r * 0.98, p.r * 0.86, 0, 0, Math.PI * 2);
    ctx.fill();

    // Player ring and flash use presentation state from the scene.
    const { kickRing, strikeFlash } = p;
    if (kickRing || strikeFlash) {
      const isSuper = (kickRing ?? strikeFlash.kind) === 'super';
      const alpha = kickRing ? 1 : Math.min(1, (1 - strikeFlash.progress) * 2);
      const ringW = isSuper ? tp.superRingWidth : tp.kickRingWidth;
      const pulse = isSuper ? 1 + Math.sin(time * 26) * 0.08 : 1;
      // Hug right outside the player's team border with zero gap (like СВЕТИК in reference!)
      const ringRadius = p.r + ringW * 0.48 * pulse;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.shadowColor = isSuper ? tp.superRingGlow : tp.kickRingGlow;
      ctx.shadowBlur = isSuper ? 26 : 16;

      ctx.beginPath();
      ctx.arc(p.x, p.y, ringRadius, 0, Math.PI * 2);
      ctx.strokeStyle = isSuper ? tp.superRingColor : tp.kickRingColor;
      ctx.lineWidth = ringW;
      ctx.stroke();

      // Bright crisp inner glow rim for extra punch (especially on super-kick!)
      if (isSuper) {
        ctx.shadowBlur = 0;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = tp.superRingInner;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      ctx.restore();
    }

    if (strikeFlash) {
      const { kind, progress } = strikeFlash;
      const isSuper = kind === 'super';
      const waveR = p.r + 12 + progress * (isSuper ? 28 : 16);
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, waveR, 0, Math.PI * 2);
      ctx.strokeStyle = isSuper
        ? `rgba(255, 200, 20, ${(1 - progress) * 0.85})`
        : `rgba(255, 238, 40, ${(1 - progress) * 0.65})`;
      ctx.lineWidth = isSuper ? 6.5 : 4.0;
      ctx.stroke();
      ctx.restore();
    }

    // Main circular player body
    const avatarSrc =
      this.theme.assets.avatars[p.name] ||
      this.theme.assets.avatars[p.presetId] ||
      null;
    const avatarImg = this.assets.get(avatarSrc);

    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 2.5, 0, Math.PI * 2);
    ctx.clip();

    if (avatarImg) {
      ctx.drawImage(avatarImg, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
    } else {
      // Rich procedural sports-medallion avatar backdrop
      const bodyGrad = ctx.createRadialGradient(
        p.x - p.r * 0.32,
        p.y - p.r * 0.36,
        p.r * 0.08,
        p.x,
        p.y,
        p.r
      );
      bodyGrad.addColorStop(0, fillTop);
      bodyGrad.addColorStop(1, fillBot);
      ctx.fillStyle = bodyGrad;
      ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);

      // Subtle jersey V-stripe motif inside badge
      ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
      ctx.beginPath();
      ctx.moveTo(p.x - p.r, p.y - p.r * 0.25);
      ctx.lineTo(p.x + p.r, p.y - p.r * 0.72);
      ctx.lineTo(p.x + p.r, p.y - p.r * 0.12);
      ctx.lineTo(p.x - p.r, p.y + p.r * 0.35);
      ctx.closePath();
      ctx.fill();

      // Top glossy curved sheen
      const sheenGrad = ctx.createLinearGradient(p.x, p.y - p.r, p.x, p.y);
      sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0.32)');
      sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
      ctx.fillStyle = sheenGrad;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y - p.r * 0.52, p.r * 0.78, p.r * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle facing direction chevron/dot near rim
      const faceDist = p.r * 0.69;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.beginPath();
      ctx.arc(p.x + p.facingX * faceDist, p.y + p.facingY * faceDist, 3.8, 0, Math.PI * 2);
      ctx.fill();

      // Crisp centered initials
      const initials =
        p.presetId === 'kerzhakov'
          ? 'КР'
          : p.presetId === 'buffon'
            ? 'БФ'
            : p.presetId === 'dida'
              ? 'ДД'
              : 'КС';
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 1.5;
      ctx.font = '800 20px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initials, p.x, p.y + 1);
    }
    ctx.restore();

    // 4. Crisp reference-style saturated team border ring (with subtle 3D rim & dark outer hairline)
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 3.4, 0, Math.PI * 2);
    ctx.lineWidth = 5.4;
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    // Subtle inner light highlight ring
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 5.8, 0, Math.PI * 2);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.stroke();

    // Crisp outer dark hairline so player pops cleanly off lime turf & yellow kick halo
    ctx.beginPath();
    ctx.lineWidth = 1.6;
    ctx.arc(p.x, p.y, p.r - ctx.lineWidth * 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = darkRing;
    ctx.stroke();

    if (showBars && p.stamina !== undefined) {
      const top = p.y - p.r - 22;
      const barY = top < 0 ? p.y + p.r + 22 : top;
      ctx.fillStyle = '#17243f';
      ctx.fillRect(p.x - 26, barY, 52, 12);
      ctx.fillStyle = '#52e783';
      ctx.fillRect(p.x - 25, barY + 1, 50 * p.stamina, 4);
      ctx.fillStyle = p.charge >= 1 ? '#ffce43' : '#ff5757';
      ctx.fillRect(p.x - 25, barY + 7, 50 * p.charge, 4);
    }

    // Player nameplate
    ctx.font = '700 13px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = tp.nameplateStroke;
    ctx.strokeText(p.name, p.x, p.y + p.r + 4);
    ctx.fillStyle = tp.nameplateColor;
    ctx.fillText(p.name, p.x, p.y + p.r + 4);

    ctx.restore();
  }

  _drawBall(ctx, b) {
    const tb = this.theme.ball;
    const ballImg = this.assets.get(this.theme.assets.ballSprite);

    ctx.save();

    // Soft grounded turf shadow
    ctx.fillStyle = tb.shadow;
    ctx.beginPath();
    ctx.ellipse(b.x + 1.5, b.y + 4.8, b.r * 0.96, b.r * 0.76, 0, 0, Math.PI * 2);
    ctx.fill();

    if (ballImg) {
      ctx.drawImage(ballImg, b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
      ctx.restore();
      return;
    }

    // Crisp 3D sphere shading
    const grad = ctx.createRadialGradient(
      b.x - b.r * 0.32,
      b.y - b.r * 0.34,
      1.2,
      b.x,
      b.y,
      b.r
    );
    grad.addColorStop(0, tb.light);
    grad.addColorStop(0.72, tb.mid);
    grad.addColorStop(1, tb.shade);

    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Classic crisp soccer pentagon pattern (NO spin rotation — matches original Megaball!)
    ctx.save();
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r - 1.2, 0, Math.PI * 2);
    ctx.clip();

    ctx.translate(b.x, b.y);
    ctx.fillStyle = tb.patch;

    // Center pentagon
    this._drawPolygon(ctx, -0.8, -0.5, b.r * 0.42, 5);
    ctx.fill();

    // Outer patches + subtle seam lines
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.32)';
    ctx.lineWidth = 1.0;
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI * 0.5;
      const ox = Math.cos(a) * b.r * 0.96;
      const oy = Math.sin(a) * b.r * 0.96;
      ctx.beginPath();
      ctx.moveTo(-0.8 + Math.cos(a) * b.r * 0.36, -0.5 + Math.sin(a) * b.r * 0.36);
      ctx.lineTo(ox * 0.78, oy * 0.78);
      ctx.stroke();

      this._drawPolygon(ctx, ox, oy, b.r * 0.37, 5);
      ctx.fill();
    }
    ctx.restore();

    // Crisp dark outer outline
    ctx.beginPath();
    ctx.lineWidth = 2.4;
    ctx.arc(b.x, b.y, b.r - ctx.lineWidth * 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = tb.outline;
    ctx.stroke();

    ctx.restore();
  }

  _lerp(a, b, t) {
    return a + (b - a) * t;
  }

  _drawPolygon(ctx, cx, cy, r, sides) {
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (i * Math.PI * 2) / sides - Math.PI * 0.5;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}

const HUD_DARK_OUTLINE = '#262d2c';

function easeOutBack(t, overshoot = 1.7) {
  const x = t - 1;
  return 1 + (overshoot + 1) * x * x * x + overshoot * x * x;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function drawHud(ctx, match, w, h, dpr) {
  const { phase, seconds, score, human, scorer } = match;
  const scale = Math.min(w / 550, Math.max(0.75, Math.min(w / 1280, h / 720)));
  ctx.save();
  ctx.scale(dpr * scale, dpr * scale);

  const vw = w / scale;
  const vh = h / scale;
  const goalElapsed = phase === 'goal' ? Math.max(0, 3 - match.delay * DT) : -1;
  drawTopScoreboard(ctx, seconds, score, scorer, goalElapsed);

  if (phase === 'countdown') {
    const countdownElapsed = Math.max(0, 3 - match.delay * DT);
    const digit = Math.max(1, Math.min(3, Math.ceil(match.delay * DT)));
    drawCountdownDigit(ctx, vw * 0.5, vh * 0.5 - 78, digit, countdownElapsed % 1);
  } else if (phase === 'playing' && match.arena.tick * DT < 0.96) {
    drawStartBanner(ctx, vw * 0.5, vh * 0.5 - 42, match.arena.tick * DT);
  } else if (phase === 'goal') {
    drawGoalBanner(ctx, vw * 0.5, vh * 0.5 - 56, match, goalElapsed);
  } else if (phase === 'finished') {
    drawFinishedBanner(ctx, vw * 0.5, vh * 0.5 - 52, score, human);
  }

  ctx.restore();
}

function drawTopScoreboard(ctx, seconds, score, scorer, goalElapsed) {
  const pad = n => String(n).padStart(2, '0');
  const x = 14;
  const y = 12;
  const w = 178;
  const h = 38;
  const capW = 38;
  const r = 9;

  ctx.save();
  // Subtle drop shadow under the pill
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.32)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
  ctx.restore();

  // Left red score cap
  const redGrad = ctx.createLinearGradient(0, y, 0, y + h);
  redGrad.addColorStop(0, '#f0161e');
  redGrad.addColorStop(1, '#cf0008');
  ctx.fillStyle = redGrad;
  ctx.beginPath();
  ctx.roundRect(x, y, capW, h, [r, 0, 0, r]);
  ctx.fill();

  // Right blue score cap
  const blueGrad = ctx.createLinearGradient(0, y, 0, y + h);
  blueGrad.addColorStop(0, '#1fc0ff');
  blueGrad.addColorStop(1, '#0296e0');
  ctx.fillStyle = blueGrad;
  ctx.beginPath();
  ctx.roundRect(x + w - capW, y, capW, h, [0, r, r, 0]);
  ctx.fill();

  // Subtle top glossy highlight inside caps
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.beginPath();
  ctx.roundRect(x + 1, y + 1, w - 2, h * 0.42, [r - 1, r - 1, 2, 2]);
  ctx.fill();

  // Vertical separators and outer dark border
  ctx.strokeStyle = '#16202b';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.moveTo(x + capW, y);
  ctx.lineTo(x + capW, y + h);
  ctx.moveTo(x + w - capW, y);
  ctx.lineTo(x + w - capW, y + h);
  ctx.stroke();

  // Score digits with brief pop animation when a goal is scored
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const pop = goalElapsed >= 0 && goalElapsed < 0.24
    ? 1 + 0.24 * Math.sin((goalElapsed / 0.24) * Math.PI)
    : 1;

  const drawScoreNum = (val, cx, boosted) => {
    ctx.save();
    ctx.translate(cx, y + h * 0.5 + 1);
    if (boosted) ctx.scale(pop, pop);
    ctx.font = '900 22px "Trebuchet MS", "Arial Black", sans-serif';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillText(val, 0, 1.5);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(val, 0, 0);
    ctx.restore();
  };

  drawScoreNum(score.red, x + capW * 0.5, scorer === 'red');
  drawScoreNum(score.blue, x + w - capW * 0.5, scorer === 'blue');

  // Center translucent timer text
  const clock = pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
  ctx.font = '800 21px "Trebuchet MS", "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.40)';
  ctx.fillText(clock, x + w * 0.5, y + h * 0.5 + 2.5);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(clock, x + w * 0.5, y + h * 0.5 + 1);
  ctx.restore();
}

function drawOutlinedText(ctx, text, x, y, font, outlineWidth, outlineColor = HUD_DARK_OUTLINE) {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = 'rgba(10, 28, 6, 0.36)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 3;
  ctx.lineWidth = outlineWidth;
  ctx.strokeStyle = outlineColor;
  ctx.strokeText(text, x, y);
  ctx.shadowColor = 'transparent';
  const grad = ctx.createLinearGradient(0, y - 34, 0, y + 34);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(1, '#eef3f7');
  ctx.fillStyle = grad;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawBlockyPolygon(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function drawCountdownDigit(ctx, cx, cy, digit, frac) {
  let alpha = 1;
  let offsetY = 0;
  let s = 1;
  if (frac < 0.16) {
    const p = frac / 0.16;
    alpha = clamp01(p * 1.4);
    offsetY = -36 * (1 - p) * (1 - p);
    s = 0.78 + 0.22 * easeOutBack(p, 1.4);
  } else if (frac > 0.64 && frac <= 0.84) {
    const p = (frac - 0.64) / 0.20;
    alpha = 1 - p;
    offsetY = 26 * p * p;
    s = 1 - 0.12 * p;
  } else if (frac > 0.84) {
    return;
  }

  ctx.save();
  ctx.globalAlpha = clamp01(alpha);
  ctx.translate(cx, cy + offsetY);
  ctx.rotate(-0.04);
  ctx.scale(s, s);

  if (digit === 3) {
    drawBlockyPolygon(ctx, [
      [-40, -56], [36, -56], [42, -24], [14, -10], [42, 6],
      [42, 54], [-38, 56], [-38, 22], [2, 22], [2, 8],
      [-22, 8], [-22, -20], [2, -20], [2, -28], [-40, -28]
    ]);
  } else if (digit === 2) {
    drawBlockyPolygon(ctx, [
      [-40, -56], [22, -56], [42, -34], [42, -4], [-4, 28],
      [42, 28], [42, 56], [-42, 56], [-42, 22], [4, -14],
      [4, -26], [-40, -26]
    ]);
  } else {
    drawBlockyPolygon(ctx, [
      [-8, -56], [28, -56], [28, 56], [-10, 56],
      [-10, -18], [-30, -10], [-30, -36]
    ]);
  }

  ctx.save();
  ctx.shadowColor = 'rgba(10, 28, 6, 0.36)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 4;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 12;
  ctx.strokeStyle = HUD_DARK_OUTLINE;
  ctx.stroke();
  ctx.restore();

  const fillGrad = ctx.createLinearGradient(0, -56, 0, 56);
  fillGrad.addColorStop(0, '#ffffff');
  fillGrad.addColorStop(1, '#edf2f7');
  ctx.fillStyle = fillGrad;
  ctx.fill();
  ctx.restore();
}

function drawStartBanner(ctx, cx, cy, t) {
  let alpha = 1;
  let s = 1;
  if (t < 0.14) {
    const p = t / 0.14;
    alpha = clamp01(p * 2);
    s = 0.45 + 0.55 * easeOutBack(p, 1.9);
  } else if (t > 0.72) {
    alpha = clamp01((0.96 - t) / 0.24);
    s = 1 + 0.06 * (1 - alpha);
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  drawOutlinedText(ctx, 'СТАРТ!', 0, 0, '900 78px "Arial Black", "Impact", sans-serif', 13);
  ctx.restore();
}

function drawGoalBanner(ctx, cx, cy, match, t) {
  let alpha = 1;
  let s = 1;
  if (t < 0.28) {
    const p = t / 0.28;
    alpha = clamp01(p * 2.2);
    s = 0.15 + 0.85 * easeOutBack(p, 1.85);
  } else if (t > 2.82) {
    const p = clamp01((3.0 - t) / 0.18);
    alpha = p;
    s = 0.7 + 0.3 * p;
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.scale(s, s);

  if (match.ownGoal) {
    drawAutogoalCrest(ctx, t);
  } else if (match.human && match.scorer === 'red') {
    drawOpponentGoalCrest(ctx, t);
  } else {
    drawCelebrationGoalCrest(ctx, t, match.scorer === 'red' ? 'red' : 'blue');
  }
  ctx.restore();
}

function drawMiniSoccerBall(ctx, cx, cy, r) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#222831';
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r - 1.2, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#232b36';
  const poly = (px, py, pr) => {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI * 0.5;
      const vx = px + Math.cos(a) * pr;
      const vy = py + Math.sin(a) * pr;
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.fill();
  };
  poly(0, 0, r * 0.42);
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5 - Math.PI * 0.5;
    poly(Math.cos(a) * r * 0.96, Math.sin(a) * r * 0.96, r * 0.36);
  }
  ctx.restore();
  ctx.restore();
}

function drawTrumpetCluster(ctx, side, pulse) {
  ctx.save();
  ctx.scale(side, 1);
  const drawHorn = (ox, oy, ang, len, bellW, bellH, back) => {
    ctx.save();
    ctx.translate(ox + pulse * 6, oy);
    ctx.rotate(ang + pulse * 0.04);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#24180c';

    // Horn cone body
    const g = ctx.createLinearGradient(0, -bellH * 0.6, 0, bellH * 0.6);
    g.addColorStop(0, back ? '#e59f24' : '#ffd24c');
    g.addColorStop(0.5, back ? '#c97e14' : '#f29f1f');
    g.addColorStop(1, back ? '#99570c' : '#c97412');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.quadraticCurveTo(len * 0.55, -8, len, -bellH);
    ctx.lineTo(len, bellH);
    ctx.quadraticCurveTo(len * 0.55, 8, 0, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Bell rim
    ctx.beginPath();
    ctx.ellipse(len, 0, bellW, bellH, 0, 0, Math.PI * 2);
    ctx.fillStyle = back ? '#d89a2c' : '#ffe384';
    ctx.fill();
    ctx.stroke();

    // Dark crimson inner mouth
    ctx.beginPath();
    ctx.ellipse(len, 0, bellW * 0.68, bellH * 0.72, 0, 0, Math.PI * 2);
    ctx.fillStyle = back ? '#4f0c0e' : '#691014';
    ctx.fill();
    ctx.restore();
  };

  drawHorn(82, -16, -0.44, 62, 13, 25, true);
  drawHorn(82, 26, 0.50, 56, 12, 22, true);
  drawHorn(88, 6, -0.02, 74, 17, 36, false);
  ctx.restore();
}

function drawArchedCrestShield(ctx, topFill, botFill) {
  ctx.save();
  ctx.lineJoin = 'round';
  const traceShield = (inset = 0) => {
    const w = 98 - inset;
    const shoulderY = -28 + inset * 0.4;
    const peakY = -60 + inset * 0.7;
    const botY = 48 - inset;
    ctx.beginPath();
    ctx.moveTo(-w, shoulderY);
    ctx.lineTo(-42, shoulderY - 8);
    ctx.quadraticCurveTo(0, peakY, 42, shoulderY - 8);
    ctx.lineTo(w, shoulderY);
    ctx.lineTo(w - 6, botY);
    ctx.lineTo(-w + 6, botY);
    ctx.closePath();
  };

  // Outer drop shadow + dark outline + golden bevel rim
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 5;
  traceShield(-6);
  ctx.fillStyle = '#251c10';
  ctx.fill();
  ctx.restore();

  traceShield(-4);
  const goldGrad = ctx.createLinearGradient(0, -64, 0, 52);
  goldGrad.addColorStop(0, '#ffe37a');
  goldGrad.addColorStop(0.5, '#f4ae22');
  goldGrad.addColorStop(1, '#c97e10');
  ctx.fillStyle = goldGrad;
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#2a1c0a';
  ctx.stroke();

  // Inner team-colored field
  traceShield(2.5);
  const bodyGrad = ctx.createLinearGradient(0, -56, 0, 46);
  bodyGrad.addColorStop(0, topFill);
  bodyGrad.addColorStop(1, botFill);
  ctx.fillStyle = bodyGrad;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#99600a';
  ctx.stroke();

  // Subtle top glossy sweep inside shield
  ctx.save();
  traceShield(3.5);
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(-105, -62, 210, 48);
  ctx.restore();
  ctx.restore();
}

function drawCelebrationGoalCrest(ctx, t, team) {
  const pulse = Math.sin(t * 9.5) * 0.5 + 0.5;
  drawTrumpetCluster(ctx, -1, pulse);
  drawTrumpetCluster(ctx, 1, pulse);

  const isRed = team === 'red';
  drawArchedCrestShield(ctx, isRed ? '#f44336' : '#3a9dff', isRed ? '#b71219' : '#1256d1');

  // Top golden medallion cradling a soccer ball
  ctx.beginPath();
  ctx.arc(0, -58, 25, 0, Math.PI * 2);
  ctx.fillStyle = '#f8bb2c';
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#2a1c0a';
  ctx.stroke();
  drawMiniSoccerBall(ctx, 0, -58, 19);

  drawOutlinedText(ctx, 'ГОЛ!', 0, 12, '900 58px "Arial Black", "Impact", sans-serif', 9, '#192231');
}

function drawCannonCluster(ctx, side, pulse) {
  ctx.save();
  ctx.scale(side, 1);
  const drawCannon = (ox, oy, ang, sx, sy, dark) => {
    ctx.save();
    ctx.translate(ox - pulse * 3, oy);
    ctx.rotate(ang);
    ctx.scale(sx, sy);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#181e29';

    // Barrel body
    const g = ctx.createLinearGradient(0, -28, 0, 28);
    g.addColorStop(0, dark ? '#3c4966' : '#57688c');
    g.addColorStop(0.55, dark ? '#2a344a' : '#3e4c6b');
    g.addColorStop(1, dark ? '#1d2436' : '#2a344b');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(24, 0, 44, 24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Flared muzzle collar
    ctx.beginPath();
    ctx.ellipse(62, 0, 14, 26, 0, 0, Math.PI * 2);
    ctx.fillStyle = dark ? '#556585' : '#7c8eb5';
    ctx.fill();
    ctx.stroke();

    // Dark bore
    ctx.beginPath();
    ctx.ellipse(64, 0, 7.5, 16, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#141923';
    ctx.fill();
    ctx.restore();
  };

  drawCannon(82, 24, 0.38, 0.72, 0.72, true);
  drawCannon(76, -16, -0.34, 1.0, 1.0, false);
  ctx.restore();
}

function drawCartoonSkull(ctx, cx, cy) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = '#222222';

  // Gold medallion backing
  ctx.beginPath();
  ctx.arc(0, 0, 25, 0, Math.PI * 2);
  ctx.fillStyle = '#f8bb2c';
  ctx.fill();
  ctx.stroke();

  // Cranium + jaw
  ctx.fillStyle = '#f4f6f8';
  ctx.beginPath();
  ctx.arc(0, -3, 17, Math.PI * 0.85, Math.PI * 0.15, false);
  ctx.lineTo(11, 14);
  ctx.lineTo(11, 20);
  ctx.lineTo(-11, 20);
  ctx.lineTo(-11, 14);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Eye sockets
  ctx.fillStyle = '#262b33';
  ctx.beginPath();
  ctx.ellipse(-6.5, -1, 4.5, 5.5, -0.15, 0, Math.PI * 2);
  ctx.ellipse(6.5, -1, 4.5, 5.5, 0.15, 0, Math.PI * 2);
  ctx.fill();

  // Nasal triangle & tooth lines
  ctx.beginPath();
  ctx.moveTo(0, 4);
  ctx.lineTo(-2.5, 9);
  ctx.lineTo(2.5, 9);
  ctx.closePath();
  ctx.fill();

  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-4, 14); ctx.lineTo(-4, 20);
  ctx.moveTo(0, 14); ctx.lineTo(0, 20);
  ctx.moveTo(4, 14); ctx.lineTo(4, 20);
  ctx.stroke();
  ctx.restore();
}

function drawOpponentGoalCrest(ctx, t) {
  const pulse = Math.sin(t * 8) * 0.5 + 0.5;
  drawCannonCluster(ctx, -1, pulse);
  drawCannonCluster(ctx, 1, pulse);
  drawArchedCrestShield(ctx, '#ef242c', '#b50b12');
  drawCartoonSkull(ctx, 0, -58);

  drawOutlinedText(ctx, 'ПРОТИВНИК', 0, -4, '900 28px "Arial Black", "Impact", sans-serif', 6, '#1e1010');
  drawOutlinedText(ctx, 'ЗАБИВАЕТ', 0, 26, '900 28px "Arial Black", "Impact", sans-serif', 6, '#1e1010');
}

function drawAutogoalCrest(ctx, t) {
  ctx.save();
  const sway = Math.sin(t * 6) * 2;

  // Smoke puff cloud behind the broken post
  ctx.fillStyle = '#333b3f';
  const puffs = [[-58, 6, 36], [-24, -22, 42], [22, -26, 48], [62, 2, 36], [10, 18, 40], [-32, 20, 34]];
  ctx.beginPath();
  for (const [px, py, pr] of puffs) {
    ctx.moveTo(px + pr, py);
    ctx.arc(px, py, pr, 0, Math.PI * 2);
  }
  ctx.fill();

  ctx.fillStyle = '#454f54';
  for (const [px, py, pr] of [[-18, -16, 30], [20, -18, 34], [48, 2, 24], [-44, 6, 24]]) {
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Broken wooden goal post corners sticking out left & right
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    ctx.translate(0, sway * 0.4);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#3a1a08';
    ctx.fillStyle = '#a84f1d';
    ctx.beginPath();
    ctx.moveTo(80, -12);
    ctx.lineTo(116, -42);
    ctx.lineTo(136, -32);
    ctx.lineTo(154, 18);
    ctx.lineTo(132, 28);
    ctx.lineTo(114, -6);
    ctx.lineTo(80, 16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Bandage / rope cross wrap
    ctx.fillStyle = '#ebd7aa';
    ctx.beginPath();
    ctx.roundRect(108, -32, 24, 10, 3);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(128, 6, 22, 9, 3);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Steel-grey arched plaque
  ctx.lineJoin = 'round';
  const trace = (inset = 0) => {
    const w = 98 - inset;
    ctx.beginPath();
    ctx.moveTo(-w, -24 + inset * 0.4);
    ctx.quadraticCurveTo(0, -40 + inset * 0.6, w, -24 + inset * 0.4);
    ctx.lineTo(w - 4, 34 - inset);
    ctx.lineTo(-w + 4, 34 - inset);
    ctx.closePath();
  };

  trace(-4);
  ctx.fillStyle = '#c0cbd6';
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#20272b';
  ctx.stroke();

  trace(2.5);
  const steelGrad = ctx.createLinearGradient(0, -36, 0, 34);
  steelGrad.addColorStop(0, '#5a6673');
  steelGrad.addColorStop(1, '#39424b');
  ctx.fillStyle = steelGrad;
  ctx.fill();

  drawOutlinedText(ctx, 'АВТОГОЛ', 0, 7, '900 34px "Arial Black", "Impact", sans-serif', 7, '#1b2226');
  ctx.restore();
}

function drawFinishedBanner(ctx, cx, cy, score, human) {
  const won = score.blue > score.red;
  const draw = score.blue === score.red;
  const title = draw ? 'НИЧЬЯ' : human
    ? (won ? 'ПОБЕДА!' : 'ПОРАЖЕНИЕ')
    : (won ? 'ПОБЕДА СИНИХ' : 'ПОБЕДА КРАСНЫХ');

  ctx.save();
  // Top-center match-over badge (ТАЙМ ОКОНЧЕН)
  ctx.save();
  ctx.translate(cx, 30);
  ctx.fillStyle = 'rgba(14, 28, 42, 0.86)';
  ctx.beginPath();
  ctx.roundRect(-84, -15, 168, 30, 8);
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#1b2836';
  ctx.stroke();
  ctx.font = '800 14px "Trebuchet MS", Arial, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ТАЙМ ОКОНЧЕН', 0, 1);
  ctx.restore();

  // Center result crest
  ctx.translate(cx, cy);
  if (!draw && (!human || won)) {
    drawArchedCrestShield(ctx, won ? '#3a9dff' : '#ef242c', won ? '#1256d1' : '#b50b12');
    ctx.beginPath();
    ctx.arc(0, -58, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#f8bb2c';
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#2a1c0a';
    ctx.stroke();
    drawMiniSoccerBall(ctx, 0, -58, 18);
  } else {
    drawArchedCrestShield(ctx, '#4f5d6b', '#2b343d');
  }

  const fontSize = title.length > 9 ? 28 : 38;
  drawOutlinedText(ctx, title, 0, 8, `900 ${fontSize}px "Arial Black", "Impact", sans-serif`, 7, '#192231');

  // Final score summary pill below crest
  const pillY = 82;
  ctx.fillStyle = 'rgba(12, 24, 38, 0.90)';
  ctx.beginPath();
  ctx.roundRect(-86, pillY - 22, 172, 44, 10);
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#1d2b3a';
  ctx.stroke();

  ctx.fillStyle = '#e60008';
  ctx.beginPath();
  ctx.roundRect(-86, pillY - 22, 56, 44, [10, 0, 0, 10]);
  ctx.fill();
  ctx.fillStyle = '#0fb2f5';
  ctx.beginPath();
  ctx.roundRect(30, pillY - 22, 56, 44, [0, 10, 10, 0]);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 24px "Trebuchet MS", Arial, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(score.red, -58, pillY + 1);
  ctx.fillText(':', 0, pillY);
  ctx.fillText(score.blue, 58, pillY + 1);
  ctx.restore();
}

return { GameRenderer };
})();
modules.team_ai = (() => {
const { FIELD, GOAL_TOP, GOAL_BOTTOM } = modules.config;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

// Pro-Calibrated 3v3 Tactical Team AI:
//  - Predictive Time-to-Ball (ETA) race detection for instant turnover retreat (even on stationary loose balls!)
//  - Full anti-twitch commitment & Schmitt-trigger hysteresis (action commitment, wrap locking, smooth off-ball targets)
//  - Rock-solid "1 + 2 on posts" defense + active 3-player midfield & attack triangle
//  - Wall-safe 2-stage wrap recovery, exact wall-bank/wall-lift trajectories, free-zone passing & deflection shots
class TacticalTeamAI {
  constructor() {
    this.botState = new Map();
    this.teamState = {
      blue: { oppThreatHold: 0, incomingThreatHold: 0, inOwnDefense: false, recoveryId: null, recoveryHold: 0 },
      red: { oppThreatHold: 0, incomingThreatHold: 0, inOwnDefense: false, recoveryId: null, recoveryHold: 0 }
    };
    this.time = 0;
    this.ballIdleTicks = 0;
  }

  _getState(id) {
    let st = this.botState.get(id);
    if (!st) {
      let hash = 0;
      for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
      st = {
        kickCd: 0,
        phase: (Math.abs(hash) % 100) / 100,
        lastRole: null,
        roleHoldTimer: 0,
        // Anti-twitch smooth target & arrival hysteresis
        smoothX: null,
        smoothY: null,
        settled: false,
        // Action commitment hysteresis
        committedPlan: null,
        planTimer: 0,
        // Wrong-side wrap Schmitt trigger
        wrapping: false,
        wrapSign: 1,
        wrapStage: 2,
        goalWrapSide: 0,
        // Anchor breakaway retreat hold
        retreatHold: 0,
        // Body-block avoidance commitment
        avoidTimer: 0,
        avoidX: 0,
        avoidY: 0,
        // 50/50 duel state
        duelWrapDir: (hash & 1) ? 1 : -1,
        duelWrapTimer: 0,
        duelDuration: 0
      };
      this.botState.set(id, st);
    }
    return st;
  }

  // Realistic time-to-reach-ball (ETA in seconds), accounting for distance, stamina, velocity & wrong-side wrap
  _estimateBallETA(world, p, bx, by, attackDir) {
    const dx = bx - p.x;
    const dy = by - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist < p.r + 18) return 0;

    const { runPxS, sprintPxS } = world.getMovementSpeeds(p);
    const effSpeed = p.stamina > 0.15 && !p.sprintLocked ? sprintPxS : runPxS;
    let eta = (dist - (p.r + 14)) / effSpeed;

    // Wrong-side penalty: wrapping around ball takes extra time
    if ((p.x - bx) * attackDir > 22) {
      eta += 0.34;
    }

    // Small bonus/penalty for already moving toward/away from ball
    if (dist > 1) {
      const vToward = (p.vx * dx + p.vy * dy) / dist;
      eta -= clamp(vToward / 1100, -0.14, 0.16);
    }

    return Math.max(0, eta);
  }

  _findInterception(world, player, path, dir, savingShot = false) {
    const b = world.ball;
    const { runPxS, sprintPxS, sprintDuration } = world.getMovementSpeeds(player);
    const sprintTime = player.stamina > 0.16 && !player.sprintLocked
      ? player.stamina * sprintDuration : 0;
    const reach = player.r + b.r;
    const arrivalTime = (point) => {
      const dx = point.x - player.x;
      const dy = point.y - player.y;
      const distance = Math.hypot(dx, dy);
      if (distance <= reach) return 0;
      const speedToward = (dx * player.vx + dy * player.vy) / distance;
      const travel = Math.max(0, distance - reach - clamp(speedToward * 0.06, -15, 15));
      const sprint = Math.min(sprintTime, travel / sprintPxS);
      const wrapTime = !savingShot && dx * dir < -25 ? 0.22 : 0;
      return 0.04 + sprint + (travel - sprint * sprintPxS) / runPxS + wrapTime;
    };

    if (!path) return { x: b.x, y: b.y, time: arrivalTime(b) };
    if (arrivalTime(b) === 0) return { x: b.x, y: b.y, time: 0 };
    for (const point of path) {
      if (point.concedingTeam) break;
      if (arrivalTime(point) <= point.time) return point;
    }
    return null;
  }

  _controlTime(player, contact, dir) {
    if (!contact) return Infinity;
    const wrongSide = (player.x - contact.x) * dir;
    // A body touch from ahead can slow the ball, but it takes another move to play it forward.
    return contact.time + (wrongSide > 8 ? Math.min(0.13 + wrongSide / 280, 0.34) : 0);
  }

  _cutsAcrossOwnMouth(depth, y, forward, lateral) {
    if (depth >= 160 || forward >= 0.52 || Math.abs(lateral) < 0.35) return false;
    const nearOuterPost = y < GOAL_TOP + 34 || y > GOAL_BOTTOM - 34;
    if (nearOuterPost && (FIELD.height / 2 - y) * lateral <= 0) return false;
    const crossingY = lateral > 0 ? Math.max(GOAL_TOP + 42, y + 74) : Math.min(GOAL_BOTTOM - 42, y - 74);
    const travel = (crossingY - y) / lateral;
    return travel < 300 && depth + forward * travel < 145;
  }

  _chooseRearRecovery(world, team, teamPlayers, oppPlayers, roles, path, goalShot, deepClear, humanControlledId) {
    const dir = team === 'blue' ? 1 : -1;
    const ownGoalX = team === 'blue' ? 0 : FIELD.width;
    const presser = teamPlayers.find((p) => roles.get(p.id) === 'presser');
    const { recoveryId: previous, recoveryHold } = this.teamState[team];
    if (presser.id === humanControlledId) return null;

    const b = world.ball;
    const pressContact = this._findInterception(world, presser, path, dir, goalShot);
    const pressETA = pressContact?.time ?? Infinity;
    const pressDist = Math.hypot(presser.x - b.x, presser.y - b.y);
    const pressControl = this._controlTime(presser, pressContact, dir);
    let opponentETA = Infinity;
    for (const opponent of oppPlayers) {
      const contact = this._findInterception(world, opponent, path, -dir, true);
      opponentETA = Math.min(opponentETA, contact?.time ?? Infinity);
    }

    // A teammate ahead of a short wall rebound can register the first body touch
    // without being in position to play it. Let the kicker follow up from the useful side.
    if (!goalShot && (b.y < 75 || b.y > FIELD.height - 75) && b.lastTouchedBy === team &&
        b.lastWallKickerId === b.lastKickPlayerId && world.tick - b.lastKickTick < 16 && opponentETA > 0.20) {
      const kicker = teamPlayers.find((p) => p.id === b.lastKickPlayerId && p.id !== humanControlledId);
      if (kicker && (b.x - kicker.x) * dir > 12 && Math.hypot(kicker.x - b.x, kicker.y - b.y) < 120 &&
          teamPlayers.some((p) => (p.x - b.x) * dir > 12 && Math.hypot(p.x - b.x, p.y - b.y) < 95)) {
        const contact = kicker === presser ? pressContact : this._findInterception(world, kicker, path, dir);
        return { player: kicker, contact: contact?.time <= 0.30 ? contact : (path?.[0] ?? b) };
      }
    }

    // Keep one challenger through small ETA changes, unless the ball becomes an immediate shot
    // or a teammate is already in contact and the previous challenger would arrive late.
    const committed = recoveryHold > 0 && teamPlayers.find((p) => p.id === previous && p.id !== humanControlledId);
    if (committed && !goalShot && !(b.lastKickPlayerId === committed.id && world.tick - b.lastKickTick <= 2)) {
      const contact = committed === presser ? pressContact : this._findInterception(world, committed, path, dir);
      if (contact && contact.time <= 1.4 && contact.time < opponentETA + 0.16 &&
          (pressETA > 0.06 || contact.time < 0.18) &&
          (pressDist > 155 || this._controlTime(committed, contact, dir) <= pressControl + 0.10)) {
        return { player: committed, contact };
      }
    }

    let recovery = deepClear && pressContact ? { player: presser, contact: pressContact } : null;
    let bestTime = recovery ? pressETA : Infinity;
    for (const p of teamPlayers) {
      const role = roles.get(p.id);
      if (p.id === humanControlledId || p === presser) continue;
      const receiveDistance = Math.hypot(p.x - b.x, p.y - b.y);
      const passOnArrival = b.speed > 115 && receiveDistance < 360 &&
        ((p.x - b.x) * b.vx + (p.y - b.y) * b.vy) > receiveDistance * b.speed * 0.65;
      const passAlreadyTrapped = b.speed <= 115 && receiveDistance < 90;
      const incomingPass = role === 'support' && !goalShot && b.lastTouchedBy === team &&
        b.lastKickPlayerId !== p.id && world.tick - b.lastKickTick < 62 &&
        (passOnArrival || passAlreadyTrapped);
      if (role === 'support' && !incomingPass) continue;
      const contact = this._findInterception(world, p, path, dir, goalShot);
      if (!contact || contact.time > (deepClear || goalShot ? 1.2 : 1.8)) continue;

      const depth = (contact.x - ownGoalX) * dir;
      const approach = (contact.x - p.x) * dir;
      const localDuel = !goalShot && pressDist < 165 && contact.time <= 0.65 &&
        receiveDistance < 165;
      const controlTime = localDuel ? this._controlTime(p, contact, dir) : contact.time;
      const pressTime = localDuel ? pressControl : pressETA;
      const continuing = p.id === previous;
      const coverY = lerp(FIELD.height / 2, contact.y, 0.28);
      const covered = teamPlayers.some((mate) =>
        mate !== p && (mate.x - ownGoalX) * dir <= Math.max(145, depth - 65) &&
        Math.abs(mate.y - coverY) < 160);
      const looseAtMidfield = depth > 650 && approach >= -55 && contact.time + 0.16 < opponentETA;
      const controlledApproach = looseAtMidfield && (contact.x - presser.x) * dir < -55;
      // When both players are chasing toward their own end, the covering bot can cut
      // across from the side before the presser catches the ball from behind.
      const insideCut = !goalShot && path && b.vx * dir < -30 && depth > 465 &&
        contact.time < 0.85 && contact.time + 0.24 < pressETA && contact.time + 0.20 < opponentETA &&
        (presser.x - p.x) * dir > 26 && approach > -170 &&
        Math.abs(p.y - b.y) > 34 && receiveDistance < 170;
      const earlyClear = !goalShot && b.vx * dir < -170 && depth > 280 && approach > 24 &&
        contact.y > GOAL_TOP - 40 && contact.y < GOAL_BOTTOM + 40 &&
        contact.time <= 0.50 && contact.time + 0.22 < pressETA && contact.time + 0.20 < opponentETA;
      const flankChallenge = !goalShot && depth > 680 && approach > 18 &&
        (b.y < 90 || b.y > FIELD.height - 90) && receiveDistance < 180 &&
        contact.time <= 0.55 && contact.time + 0.19 < pressETA && contact.time <= opponentETA + 0.16;
      const takePass = incomingPass && depth > 470 && contact.time <= 0.55 &&
        contact.time + 0.20 < pressETA && contact.time + 0.12 < opponentETA;
      if (role === 'support' && !takePass) continue;
      const coverClear = deepClear && approach > 14 && (b.x - p.x) * dir > 8 && (presser.x - b.x) * dir > 16 &&
        contact.time < 0.55 && contact.time <= opponentETA + 0.08 && role === 'nearPost';
      // An inside approach can play forward on first contact. The presser may still be turning around the ball.
      const switchMargin = localDuel ? 0.06 : continuing || controlledApproach ? -0.20 : 0.15;
      if (!coverClear && (controlTime + switchMargin >= pressTime || controlTime >= bestTime)) continue;
      if (!deepClear && !flankChallenge &&
          contact.time > opponentETA + (goalShot || continuing || localDuel ? 0.10 : -0.08)) continue;

      const localClear = localDuel && depth > 420 && approach > 8 && (contact.x - presser.x) * dir < -12;
      if (!goalShot && !deepClear && !looseAtMidfield && !localClear && !insideCut && !earlyClear &&
          !flankChallenge && !takePass && (!covered || approach < -35)) continue;

      const hold = takePass ? Math.min(0.90, contact.time + 0.52)
        : insideCut ? Math.min(0.85, contact.time + 0.18)
          : earlyClear || flankChallenge ? contact.time + 0.20 : 0.32;
      recovery = { player: p, contact, hold };
      bestTime = controlTime;
    }
    // Let a bot that has already claimed a loose ball finish the move after the slot assignment catches up.
    if (!recovery && previous === presser.id && pressContact && pressETA <= 1.8 &&
        (b.x - ownGoalX) * dir > 650 && pressETA < opponentETA + 0.10) {
      return { player: presser, contact: pressContact };
    }
    return recovery;
  }

  // Minimum clearance from any opponent to line segment A->B (minus combined radii)
  _segmentClearance(ax, ay, bx, by, oppPlayers, ballR = 15.5) {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-4) return 999;
    const len = Math.sqrt(lenSq);

    let minClear = 999;
    for (const o of oppPlayers) {
      const t = clamp(((o.x - ax) * dx + (o.y - ay) * dy) / lenSq, 0, 1);
      if (t * len < 26) continue;
      const cx = ax + t * dx;
      const cy = ay + t * dy;
      const d = Math.hypot(o.x - cx, o.y - cy) - (o.r + ballR);
      if (d < minClear) minClear = d;
    }
    return minClear;
  }

  // Estimate the bank point using the supplied normal and tangential rebound.
  _computeWallBank(bx, by, tx, ty, wallY, eN, eT, oppPlayers, ballR) {
    const d1 = Math.abs(by - wallY);
    const d2 = Math.abs(ty - wallY);
    if (d1 < 6 || d2 < 12) return null;
    const denom = d1 * eN + d2 * eT;
    if (denom < 1) return null;

    const mx = bx + (tx - bx) * ((d1 * eN) / denom);
    if (mx < 36 || mx > FIELD.width - 36) return null;

    const leg1Dx = mx - bx;
    const leg1Dy = wallY - by;
    const leg1Len = Math.hypot(leg1Dx, leg1Dy);
    const leg2Len = Math.hypot(tx - mx, ty - wallY);
    if (leg1Len < 18 || leg2Len < 30 || leg1Len + leg2Len > 1250) return null;

    const ux = leg1Dx / leg1Len;
    const uy = leg1Dy / leg1Len;
    if (Math.abs(uy) > 0.88 || Math.abs(uy) < 0.14) return null;

    const c1 = this._segmentClearance(bx, by, mx, wallY, oppPlayers, ballR);
    const c2 = this._segmentClearance(mx, wallY, tx, ty, oppPlayers, ballR);
    return {
      mx,
      my: wallY,
      ux,
      uy,
      totalDist: leg1Len + leg2Len,
      clearance: Math.min(c1, c2),
      leg1Clear: c1,
      leg2Clear: c2
    };
  }

  _pointOpenness(x, y, players) {
    let minD = 999;
    for (const o of players) {
      const d = Math.hypot(o.x - x, o.y - y);
      if (d < minD) minD = d;
    }
    return minD;
  }

  // Finds open advancing free zones ahead of (originX, originY)
  _findFreeZones(team, teamPlayers, oppPlayers, originX, originY, excludeId = null, preferPt = null) {
    const W = FIELD.width;
    const H = FIELD.height;
    const dir = team === 'blue' ? 1 : -1;
    const oppGoalX = team === 'blue' ? W : 0;

    const zones = [];
    const depths = [185, 330];
    const lanesY = [90, 235, H * 0.5, H - 235, H - 90];

    for (const depth of depths) {
      const zx = clamp(originX + dir * depth, 110, W - 110);
      if ((zx - originX) * dir < 80) continue;

      for (const zy of lanesY) {
        const oppDist = this._pointOpenness(zx, zy, oppPlayers);
        let mateDist = 999;
        for (const m of teamPlayers) {
          if (m.id === excludeId) continue;
          const d = Math.hypot(m.x - zx, m.y - zy);
          if (d < mateDist) mateDist = d;
        }
        const progress = (zx - originX) * dir;
        const distOpp = Math.hypot(oppGoalX - zx, H * 0.5 - zy);
        // Continuity preference prevents off-ball support from oscillating between two equal zones!
        const contBonus = preferPt ? Math.max(0, 55 - Math.hypot(zx - preferPt.x, zy - preferPt.y) * 0.16) : 0;

        const score =
          Math.min(oppDist, 300) * 1.15 +
          progress * 0.24 +
          Math.max(0, 750 - distOpp) * 0.16 +
          (mateDist < oppDist ? 55 : 0) +
          (Math.abs(zy - originY) > 135 ? 24 : 0) +
          contBonus;

        zones.push({ x: zx, y: zy, oppDist, mateDist, score });
      }
    }
    zones.sort((a, b) => b.score - a.score);
    return zones;
  }

  // Optimal dynamic role assignment with commitment hysteresis & human-aware vacant slot detection
  _assignRoles(world, team, teamPlayers, slotNames, slotAnchors, inOwnDefense, incomingThreat, humanControlledId, recoveryId = null) {
    const W = FIELD.width;
    const dir = team === 'blue' ? 1 : -1;
    const ownGoalX = team === 'blue' ? 0 : W;
    const b = world.ball;
    const roles = new Map();

    if (teamPlayers.length === 1) {
      roles.set(teamPlayers[0].id, slotNames[0]);
      return roles;
    }

    const slotCost = (p, slot) => {
      if (recoveryId !== null && (slot === 'presser') !== (p.id === recoveryId)) return Infinity;
      const a = slotAnchors[slot];
      let cost = Math.hypot(p.x - a.x, p.y - a.y);
      const st = this._getState(p.id);

      // Strong commitment window (relaxed during urgent incomingThreat so emergency saves stay instant!)
      if (st.lastRole === slot) {
        const baseHyst = slot === 'presser' ? 42 : 62;
        const holdExtra = !incomingThreat && st.roleHoldTimer > 0 ? 45 : 0;
        cost -= baseHyst + holdExtra;
      }

      if (slot === 'presser') {
        const wrongSide = (p.x - b.x) * dir > 24;
        if (wrongSide) cost += 95;
        cost -= p.stamina * 30;
      } else if (slot === 'nearPost' || slot === 'anchor') {
        if (inOwnDefense) {
          cost = Math.abs(p.x - a.x) * 1.35 + Math.abs(p.y - a.y) * 0.75;
          if (st.lastRole === slot) cost -= 58;
        }
        if (inOwnDefense && Math.abs(p.x - ownGoalX) < 160) cost -= 45;
        if (p.presetId === 'buffon' || p.presetId === 'dida') cost -= 20;
      } else if (slot === 'support') {
        if (p.presetId === 'kerzhakov') cost -= 18;
      }
      return cost;
    };

    if (teamPlayers.length === 2) {
      const s0 = slotNames[0];
      const s1 = slotNames[1];
      const c01 = slotCost(teamPlayers[0], s0) + slotCost(teamPlayers[1], s1);
      const c10 = slotCost(teamPlayers[0], s1) + slotCost(teamPlayers[1], s0);
      if (c01 <= c10) {
        roles.set(teamPlayers[0].id, s0);
        roles.set(teamPlayers[1].id, s1);
      } else {
        roles.set(teamPlayers[0].id, s1);
        roles.set(teamPlayers[1].id, s0);
      }
      return roles;
    }

    const human = humanControlledId ? teamPlayers.find((p) => p.id === humanControlledId) : null;
    if (human) {
      let bestHumanSlot = slotNames[0];
      let bestScore = Infinity;
      for (const s of slotNames) {
        if (recoveryId !== null && s === 'presser') continue;
        let d = Math.hypot(human.x - slotAnchors[s].x, human.y - slotAnchors[s].y);
        if (s === 'presser' && Math.hypot(human.x - b.x, human.y - b.y) < 165) d -= 90;
        if ((s === 'nearPost' || s === 'anchor') && Math.abs(human.x - ownGoalX) < 180) d -= 95;
        if (d < bestScore) {
          bestScore = d;
          bestHumanSlot = s;
        }
      }
      roles.set(human.id, bestHumanSlot);

      const bots = teamPlayers.filter((p) => p.id !== human.id);
      const vacant = slotNames.filter((s) => s !== bestHumanSlot);
      const c01 = slotCost(bots[0], vacant[0]) + slotCost(bots[1], vacant[1]);
      const c10 = slotCost(bots[0], vacant[1]) + slotCost(bots[1], vacant[0]);
      if (c01 <= c10) {
        roles.set(bots[0].id, vacant[0]);
        roles.set(bots[1].id, vacant[1]);
      } else {
        roles.set(bots[0].id, vacant[1]);
        roles.set(bots[1].id, vacant[0]);
      }
      return roles;
    }

    const perms = [
      [0, 1, 2], [0, 2, 1],
      [1, 0, 2], [1, 2, 0],
      [2, 0, 1], [2, 1, 0]
    ];
    let bestPerm = perms[0];
    let bestTotal = Infinity;
    for (const perm of perms) {
      const total =
        slotCost(teamPlayers[0], slotNames[perm[0]]) +
        slotCost(teamPlayers[1], slotNames[perm[1]]) +
        slotCost(teamPlayers[2], slotNames[perm[2]]);
      if (total < bestTotal) {
        bestTotal = total;
        bestPerm = perm;
      }
    }
    roles.set(teamPlayers[0].id, slotNames[bestPerm[0]]);
    roles.set(teamPlayers[1].id, slotNames[bestPerm[1]]);
    roles.set(teamPlayers[2].id, slotNames[bestPerm[2]]);
    return roles;
  }

  // Unified Tactical Action Planner WITH Action-Commitment Hysteresis (eliminates tick-to-tick aim twitching!)
  _planBestBallAction(world, p, st, team, teamPlayers, oppPlayers, freeZones) {
    const W = FIELD.width;
    const H = FIELD.height;
    const b = world.ball;
    const dir = team === 'blue' ? 1 : -1;
    const ownGoalX = team === 'blue' ? 0 : W;
    const oppGoalX = team === 'blue' ? W : 0;
    const distOwnX = Math.abs(b.x - ownGoalX);
    const distOppX = Math.abs(b.x - oppGoalX);
    const { wallBounceNormal: eN, wallBounceTangent: eT } = world.config;
    const topWall = world.ballWallInset;
    const bottomWall = H - topWall;

    const nearOppDist = this._pointOpenness(b.x, b.y, oppPlayers);
    const inOwnDefense = distOwnX < 440;
    const inAttack = distOppX < 620;

    let directForwardBlocked = false;
    for (const o of oppPlayers) {
      const ox = (o.x - b.x) * dir;
      const oy = Math.abs(o.y - b.y);
      if (ox > 15 && ox < 250 && oy < 90) {
        directForwardBlocked = true;
        break;
      }
    }

    const prevPlan = st.planTimer > 0 ? st.committedPlan : null;
    const candidates = [];
    const push = (kind, tx, ty, score, preferSuper = false, minAlign = 0.72) => {
      const dx = tx - b.x;
      const dy = ty - b.y;
      const len = Math.hypot(dx, dy);
      if (len < 12) return;
      const ux = dx / len;
      const uy = dy / len;
      if (ux * (-dir) > 0.38 && distOwnX < 620) return;
      if (this._cutsAcrossOwnMouth((b.x - ownGoalX) * dir, b.y, ux * dir, uy)) return;

      // Action-commitment continuity bonus: strongly favors keeping current aim direction
      // instead of flipping between two nearly-tied options every 16ms!
      let finalScore = score;
      if (prevPlan) {
        const dirSim = ux * prevPlan.ux + uy * prevPlan.uy;
        if (dirSim > 0.85) finalScore += 42;
        if (kind === prevPlan.kind && dirSim > 0.75) finalScore += 24;
      }
      candidates.push({ kind, tx, ty, ux, uy, score: finalScore, rawScore: score, preferSuper, minAlign });
    };

    // 1. DIRECT SHOTS ON GOAL
    if (distOppX < 980) {
      const goalTargetsY = [GOAL_TOP + 42, GOAL_TOP + 94, H * 0.5, GOAL_BOTTOM - 94, GOAL_BOTTOM - 42];
      for (const gy of goalTargetsY) {
        const clearance = this._segmentClearance(b.x, b.y, oppGoalX, gy, oppPlayers, b.r);
        const shotDist = Math.hypot(oppGoalX - b.x, gy - b.y);
        const angleCos = ((oppGoalX - b.x) * dir) / Math.max(1, shotDist);
        if (angleCos < 0.34) continue;

        if (clearance > 10) {
          const distBonus = Math.max(0, 920 - shotDist) * 0.24;
          const cornerBonus = Math.abs(gy - H * 0.5) > 65 ? 28 : 8;
          const score = 265 + distBonus + Math.min(clearance, 80) * 1.05 + cornerBonus;
          push('shot_direct', oppGoalX, gy, score, shotDist < 880 && clearance > 16, 0.80);
        } else if (inAttack && clearance > -22 && shotDist < 580) {
          let mateNearBox = 0;
          for (const m of teamPlayers) {
            if (m.id !== p.id && Math.abs(m.x - oppGoalX) < 380) mateNearBox = 45;
          }
          const score = 188 + Math.max(0, 560 - shotDist) * 0.18 + mateNearBox + (clearance + 22) * 1.1;
          push('shot_deflect', oppGoalX, gy, score, shotDist < 480, 0.72);
        }
      }
    }

    // 2. WALL-BANK SHOTS INTO GOAL
    if (distOppX < 880) {
      for (const wallY of [topWall, bottomWall]) {
        for (const gy of [GOAL_TOP + 52, H * 0.5, GOAL_BOTTOM - 52]) {
          const bank = this._computeWallBank(b.x, b.y, oppGoalX, gy, wallY, eN, eT, oppPlayers, b.r);
          if (!bank || bank.ux * dir < 0.20) continue;
          if (bank.clearance > 4) {
            const score = 236 + Math.max(0, 950 - bank.totalDist) * 0.18 + Math.min(bank.clearance, 65) * 0.9;
            push('shot_bank', bank.mx, bank.my, score, true, 0.78);
          } else if (inAttack && bank.leg1Clear > 4 && bank.clearance > -22 && bank.totalDist < 740) {
            const score = 176 + Math.max(0, 740 - bank.totalDist) * 0.13;
            push('shot_bank_rebound', bank.mx, bank.my, score, true, 0.72);
          }
        }
      }
    }

    // 3. CORNER CUTBACK / CROSS
    if (distOppX < 390 && (b.y < 210 || b.y > H - 210)) {
      const slotX = oppGoalX - dir * 145;
      const slotY = H * 0.5 + (b.y < H * 0.5 ? 45 : -45);
      const slotClear = this._segmentClearance(b.x, b.y, slotX, slotY, oppPlayers, b.r);
      const deepCorner = distOppX < 115 && (b.y < 90 || b.y > H - 90);
      push('attack_cross', slotX, slotY, 178 + (slotClear > 4 ? 46 : 12) + (deepCorner ? 42 : 0), false, deepCorner ? 0.55 : 0.70);
    }

    // 4. DIRECT & WALL-BANK PASSES TO OPEN TEAMMATES
    for (const mate of teamPlayers) {
      if (mate.id === p.id) continue;
      const dMate = Math.hypot(mate.x - b.x, mate.y - b.y);
      if (dMate < 130 || dMate > 840) continue;

      const advX = (mate.x - b.x) * dir;
      const mateOpen = this._pointOpenness(mate.x, mate.y, oppPlayers);
      const mateInAttackArc = Math.abs(mate.x - oppGoalX) < 460 && mateOpen > 125;
      const resetAvailable =
        distOwnX > 650 && advX < -45 && advX > -430 && mateOpen > 135 &&
        dMate < 495 && Math.abs(mate.y - H * 0.5) + 35 < Math.abs(b.y - H * 0.5) &&
        ((p.x - b.x) * dir > 22 || directForwardBlocked || Math.abs(b.y - H * 0.5) > 235);

      const goodPassTarget =
        advX > 25 ||
        (inAttack && mateInAttackArc && advX > -240) ||
        (mateOpen > 140 && Math.abs(mate.y - b.y) > 135 && (nearOppDist < 190 || inOwnDefense));
      if (!goodPassTarget && !resetAvailable) continue;

      const leadX = clamp(mate.x + mate.vx * 0.16 + dir * 20, 70, W - 70);
      const leadY = clamp(mate.y + mate.vy * 0.16, 55, H - 55);

      const directClear = this._segmentClearance(b.x, b.y, leadX, leadY, oppPlayers, b.r);
      if (resetAvailable && directClear > 20) {
        const nextX = clamp(leadX + dir * 200, 35, W - 35);
        const nextY = lerp(leadY, H * 0.5, 0.35);
        const nextClear = this._segmentClearance(leadX, leadY, nextX, nextY, oppPlayers, b.r);
        if (nextClear > 14) {
          const score = 238 + Math.min(mateOpen, 280) * 0.23 + Math.min(directClear, 95) * 0.32;
          const passDistance = Math.hypot(leadX - b.x, leadY - b.y);
          const maxLateralError = Math.min(0.34, 70 / passDistance);
          push('pass_reset', leadX, leadY, score, false, Math.sqrt(1 - maxLateralError ** 2));
        }
      }
      if (!goodPassTarget) continue;

      if (directClear > 12) {
        let score = 172 + Math.min(mateOpen, 250) * 0.35 + clamp(advX, -60, 360) * 0.22;
        if (mateInAttackArc) score += 55;
        if (nearOppDist < 175 || directForwardBlocked) score += 42;
        if (inOwnDefense && advX > 75) score += 38;
        push('pass_direct', leadX, leadY, score, false, 0.80);
      } else {
        for (const wallY of [topWall, bottomWall]) {
          const bank = this._computeWallBank(b.x, b.y, leadX, leadY, wallY, eN, eT, oppPlayers, b.r);
          if (!bank || bank.ux * dir < 0.18) continue;
          if (bank.clearance > 6) {
            let score = 178 + Math.min(mateOpen, 240) * 0.30 + clamp(advX, 0, 340) * 0.20;
            if (directForwardBlocked || nearOppDist < 185) score += 42;
            push('pass_bank', bank.mx, bank.my, score, false, 0.78);
          }
        }
      }
    }

    // Keep a route out through the nearest channel when the ball is beside the goalmouth.
    if (distOwnX < 230) {
      const wideX = b.x + dir * 220;
      const wideY = b.y < H * 0.5 ? 105 : H - 105;
      const clearance = this._segmentClearance(b.x, b.y, wideX, wideY, oppPlayers, b.r);
      if (clearance > 6) {
        push('clear_wide', wideX, wideY, 230 + Math.min(clearance, 95) * 0.65, false, 0.75);
      }
    }

    // 5. WALL-LIFT / WALL-BANK ADVANCE INTO FREE SPACE & DIRECT FREE-ZONE CLEARS
    const nearTopWall = b.y < 230;
    const nearBotWall = b.y > H - 230;
    for (const z of freeZones.slice(0, 4)) {
      const walls = nearTopWall ? [topWall] : nearBotWall ? [bottomWall] : [topWall, bottomWall];
      for (const wallY of walls) {
        const bank = this._computeWallBank(b.x, b.y, z.x, z.y, wallY, eN, eT, oppPlayers, b.r);
        if (!bank || bank.ux * dir < 0.24) continue;
        if (bank.clearance > 4) {
          let score = 158 + Math.min(z.oppDist, 250) * 0.26 + Math.min(bank.clearance, 80) * 0.45;
          if (directForwardBlocked) score += 58;
          if (nearTopWall || nearBotWall) score += 44;
          if (inOwnDefense) score += 38;
          push('wall_lift', bank.mx, bank.my, score, inOwnDefense && distOwnX < 270, 0.75);
        }
      }

      const zClear = this._segmentClearance(b.x, b.y, z.x, z.y, oppPlayers, b.r);
      if (zClear > 10) {
        let score = 136 + Math.min(z.oppDist, 250) * 0.25 + Math.min(zClear, 80) * 0.35;
        if (inOwnDefense) score += 42;
        if (nearOppDist < 160) score += 38;
        if (z.mateDist < z.oppDist) score += 28;
        push('advance_zone', z.x, z.y, score, inOwnDefense && distOwnX < 250, 0.74);
      }
    }

    // 5C. Close-to-wall forward lift when ball hugs top/bottom board
    if (b.y < 72 || b.y > H - 72) {
      const wY = b.y < H * 0.5 ? 6 : H - 6;
      const liftX = clamp(b.x + dir * 86, 40, W - 40);
      if ((liftX - b.x) * dir > 35) {
        const score = 166 + (directForwardBlocked ? 50 : 18) + (inOwnDefense ? 30 : 0);
        push('wall_hug_lift', liftX, wY, score, false, 0.70);
      }
    }

    if (candidates.length === 0) {
      const safeX = clamp(b.x + dir * 360, 80, W - 80);
      const safeY = inOwnDefense ? (b.y < H * 0.5 ? 115 : H - 115) : H * 0.5;
      push('fallback_forward', safeX, safeY, 60, false, 0.62);
      if (candidates.length === 0) {
        push('fallback_forward', b.x + dir * 80, b.y, 60, false, 0.62);
      }
    }

    candidates.sort((a, c) => c.score - a.score);
    const best = candidates[0];

    // Update committed plan so approach direction stays rock-steady for ~0.28s
    if (!prevPlan || best.kind !== prevPlan.kind || best.ux * prevPlan.ux + best.uy * prevPlan.uy < 0.85) {
      st.committedPlan = best;
      st.planTimer = 0.28;
    } else {
      // Smoothly blend updated aim vector along same committed play
      st.committedPlan = {
        ...best,
        ux: lerp(prevPlan.ux, best.ux, 0.28),
        uy: lerp(prevPlan.uy, best.uy, 0.28)
      };
      const n = Math.hypot(st.committedPlan.ux, st.committedPlan.uy) || 1;
      st.committedPlan.ux /= n;
      st.committedPlan.uy /= n;
    }

    const chosen = st.committedPlan;
    const isShot = chosen.kind.startsWith('shot_');
    const isPass = chosen.kind.startsWith('pass_');
    const isWallLift = chosen.kind === 'wall_lift' || chosen.kind === 'wall_hug_lift';
    const shouldCarry =
      !isShot &&
      !(isPass && chosen.rawScore > 195) &&
      !isWallLift &&
      !directForwardBlocked &&
      nearOppDist > 235 &&
      !inOwnDefense &&
      distOppX > 480;

    return { ...chosen, shouldCarry };
  }

  computeAllInputs(world, dt, humanControlledId = null) {
    this.time += dt;
    const inputs = {};

    if (world.goalPauseTimer > 0 || world.kickoffCountdown > 0) {
      this.ballIdleTicks = 0;
      for (const tm of ['blue', 'red']) {
        this.teamState[tm].oppThreatHold = 0;
        this.teamState[tm].incomingThreatHold = 0;
        this.teamState[tm].inOwnDefense = false;
        this.teamState[tm].recoveryId = null;
        this.teamState[tm].recoveryHold = 0;
      }
      for (const p of world.players) {
        const st = this._getState(p.id);
        st.smoothX = null;
        st.smoothY = null;
        st.wrapping = false;
        st.goalWrapSide = 0;
        st.wrapStage = 2;
        st.retreatHold = 0;
        st.committedPlan = null;
        st.planTimer = 0;
        st.settled = false;
        st.avoidTimer = 0;
        st.roleHoldTimer = 0;
        if (p.id !== humanControlledId) {
          inputs[p.id] = { dx: 0, dy: 0, sprint: false, kickNormal: false, kickSuper: false };
        }
      }
      return inputs;
    }

    if (world.ball.speed < 22) this.ballIdleTicks++;
    else this.ballIdleTicks = 0;

    const b = world.ball;
    const nearGoalLine = b.x < 160 || b.x > FIELD.width - 160;
    const path = world.format === '3v3' && b.speed > (nearGoalLine ? 2.5 : 22)
      ? world.predictBallPath(dt, 18, Math.max(1, Math.round(0.1 / dt)))
      : null;
    for (const team of ['blue', 'red']) {
      const teamPlayers = world.players.filter((p) => p.team === team);
      const oppPlayers = world.players.filter((p) => p.team !== team);
      if (teamPlayers.length === 0) continue;

      const teamInputs = this._computeTeamInputs(world, team, teamPlayers, oppPlayers, dt, humanControlledId, path);
      Object.assign(inputs, teamInputs);
    }
    return inputs;
  }

  _computeTeamInputs(world, team, teamPlayers, oppPlayers, dt, humanControlledId, path) {
    const W = FIELD.width;
    const H = FIELD.height;
    const b = world.ball;
    const dir = team === 'blue' ? 1 : -1;
    const ownGoalX = team === 'blue' ? 0 : W;
    const oppGoalX = team === 'blue' ? W : 0;
    const ts = this.teamState[team];
    const goalShot = path?.at(-1)?.concedingTeam === team;
    const deepClear = teamPlayers.length === 3 && Math.abs(b.x - ownGoalX) < 240;

    const wallInset = world.ballWallInset;
    const predX = clamp(b.x + b.vx * 0.16, wallInset, W - wallInset);
    const predY = clamp(b.y + b.vy * 0.16, wallInset, H - wallInset);
    const distOwnX = Math.abs(predX - ownGoalX);
    const distOppX = Math.abs(predX - oppGoalX);

    // ---------------- PREDICTIVE RACE-TO-BALL (ETA) & TURNOVER DETECTION ----------------
    // Works EVEN when the ball is completely stationary and the opponent is 150-350px away!
    let nearestOpp = null;
    let nearestOppDist = Infinity;
    let bestOppETA = 99;
    let fastestOpp = null;
    for (const o of oppPlayers) {
      const d = Math.hypot(o.x - b.x, o.y - b.y);
      if (d < nearestOppDist) {
        nearestOppDist = d;
        nearestOpp = o;
      }
      const eta = this._estimateBallETA(world, o, predX, predY, -dir);
      if (eta < bestOppETA) {
        bestOppETA = eta;
        fastestOpp = o;
      }
    }

    let nearestMateDist = Infinity;
    let bestMateETA = 99;
    let bestGoalSideMateETA = 99;
    for (const m of teamPlayers) {
      const d = Math.hypot(m.x - b.x, m.y - b.y);
      if (d < nearestMateDist) nearestMateDist = d;
      const eta = this._estimateBallETA(world, m, predX, predY, dir);
      if (eta < bestMateETA) bestMateETA = eta;
      if ((m.x - b.x) * dir <= 24 && eta < bestGoalSideMateETA) {
        bestGoalSideMateETA = eta;
      }
    }

    const ballMovingTowardUs = b.vx * (-dir) > 125;
    const ballComingFastAtUs = b.vx * (-dir) > 210;
    const oppCarryingTowardUs =
      nearestOpp !== null &&
      nearestOppDist < 120 &&
      (nearestOpp.vx * (-dir) > 65 || b.vx * (-dir) > 65) &&
      bestOppETA <= bestGoalSideMateETA + 0.10;

    // PREDICTIVE TURNOVER: opponent will clearly reach the ball FIRST (even if ball is stationary!)
    // and nobody on our team can contest it goal-side before the opponent breaks out!
    const contestedInOppBox = distOppX < 380 && nearestMateDist < 120 && !oppCarryingTowardUs && !ballMovingTowardUs;
    const oppWillWinRace =
      !contestedInOppBox &&
      (bestOppETA + 0.14 < bestMateETA ||
        (bestOppETA + 0.10 < bestGoalSideMateETA && bestOppETA < 1.35));

    const rawOppPossession =
      oppWillWinRace ||
      (nearestOppDist < 110 && nearestOppDist < nearestMateDist + 18) ||
      oppCarryingTowardUs ||
      (b.lastTouchedBy !== team && ballMovingTowardUs && bestOppETA < bestMateETA + 0.25);

    const weClearlyWonBall = bestMateETA + 0.16 < bestOppETA && !oppCarryingTowardUs && !ballComingFastAtUs;

    // Schmitt-trigger hold on turnover threat (prevents attack <-> retreat flickering!)
    if (rawOppPossession) {
      ts.oppThreatHold = 0.36;
    } else if (weClearlyWonBall) {
      ts.oppThreatHold = 0;
    } else if (ts.oppThreatHold > 0) {
      ts.oppThreatHold = Math.max(0, ts.oppThreatHold - dt);
    }

    const oppPossession = rawOppPossession || ts.oppThreatHold > 0;
    const rawIncomingThreat =
      goalShot ||
      (ballComingFastAtUs && Math.abs(b.x - ownGoalX) < 1150) ||
      (oppCarryingTowardUs && Math.abs(b.x - ownGoalX) < 1250) ||
      (oppWillWinRace && Math.abs(b.x - ownGoalX) < 1200);

    if (rawIncomingThreat) {
      ts.incomingThreatHold = 0.34;
    } else if (weClearlyWonBall) {
      ts.incomingThreatHold = 0;
    } else if (ts.incomingThreatHold > 0) {
      ts.incomingThreatHold = Math.max(0, ts.incomingThreatHold - dt);
    }
    const incomingThreat = rawIncomingThreat || ts.incomingThreatHold > 0;

    let projOwnGoalY = H * 0.5;
    if (goalShot) {
      projOwnGoalY = path.at(-1).y;
    } else if (ballMovingTowardUs) {
      const tGoal = Math.abs(b.x - ownGoalX) / Math.max(90, b.vx * (-dir));
      projOwnGoalY = clamp(b.y + b.vy * tGoal, GOAL_TOP + 26, GOAL_BOTTOM - 26);
    } else if (oppPossession) {
      projOwnGoalY = clamp(lerp(H * 0.5, predY, 0.42), GOAL_TOP + 30, GOAL_BOTTOM - 30);
    }

    const advanceSpeed = b.vx * dir;
    const ballDepth = (b.x - ownGoalX) * dir;
    const outlet = path?.[4] ?? { x: predX, y: predY };
    const outletDepth = (outlet.x - ownGoalX) * dir;
    const opponentDriving = nearestOpp !== null && nearestOppDist < 125 &&
      nearestOpp.vx * (-dir) > 65 && (advanceSpeed < -45 || (nearestOpp.x - b.x) * dir > -14);
    const strikeTowardGoal = nearestOpp ? (nearestOpp.x - b.x) * dir : 0;
    const strikeY = nearestOpp && strikeTowardGoal > 8
      ? b.y + (b.y - nearestOpp.y) * Math.abs(ballDepth) / strikeTowardGoal
      : Infinity;
    const shotMargin = ts.inOwnDefense ? 55 : 30;
    const opponentCanShoot = nearestOpp !== null && distOwnX < 620 &&
      nearestOppDist <= nearestOpp.r + b.r + world.config.kickGap + 12 &&
      strikeY >= GOAL_TOP - shotMargin && strikeY <= GOAL_BOTTOM + shotMargin;
    const dangerReturning = goalShot || opponentCanShoot ||
      (ballComingFastAtUs && distOwnX < 740) ||
      (ballMovingTowardUs && outletDepth < 455) ||
      (opponentDriving && distOwnX < (ts.inOwnDefense ? 600 : 535));
    const opponentCanTurnClearance = nearestOpp !== null && nearestOppDist < 90 &&
      strikeTowardGoal > 8 && nearestOpp.vx * dir < 55;
    const clearanceLeaving = advanceSpeed > 55 && ballDepth > 300 && outletDepth > 425 &&
      (ballDepth >= 490 || !opponentCanTurnClearance);
    if (teamPlayers.length === 3) {
      // Losing the race alone doesn't require covering the posts. Follow an outward
      // clearance as a unit and recover the goal line for an actual return toward it.
      const defensiveLimit = ts.inOwnDefense ? 490 : 395;
      ts.inOwnDefense = dangerReturning || (Math.min(ballDepth, distOwnX) < defensiveLimit && !clearanceLeaving);
    } else {
      const enterDefDist = incomingThreat ? 740 : oppPossession ? 640 : 460;
      if (!ts.inOwnDefense && distOwnX < enterDefDist) ts.inOwnDefense = true;
      else if (ts.inOwnDefense && distOwnX > enterDefDist + 65) ts.inOwnDefense = false;
    }

    const inOwnDefense = ts.inOwnDefense;
    const inAttackZone = distOppX < 540 && !oppPossession && !incomingThreat && !inOwnDefense;
    const stepOut = teamPlayers.length === 3 && !inOwnDefense && !inAttackZone && !dangerReturning &&
      advanceSpeed >= -55 && distOwnX < 925 && (clearanceLeaving || distOwnX >= 470);
    const ballTop = predY < H * 0.5;

    // Find current support/anchor smooth anchors to pass continuity bias into discrete zone selectors
    const prevSup = teamPlayers.find((p) => this._getState(p.id).lastRole === 'support');
    const prevSupSt = prevSup ? this._getState(prevSup.id) : null;
    const prevSupPt = prevSupSt && prevSupSt.smoothX !== null ? { x: prevSupSt.smoothX, y: prevSupSt.smoothY } : null;

    const prevAnc = teamPlayers.find((p) => this._getState(p.id).lastRole === 'anchor');
    const prevAncSt = prevAnc ? this._getState(prevAnc.id) : null;
    const prevAncY = prevAncSt && prevAncSt.smoothY !== null ? prevAncSt.smoothY : H * 0.5;

    const freeZones = this._findFreeZones(team, teamPlayers, oppPlayers, predX, predY, null, prevSupPt);

    // ---------------- COMPUTE DYNAMIC 3-SLOT ANCHORS ----------------
    const presserAnchor = {
      x: clamp(predX - dir * 28, 22, W - 22),
      y: predY
    };

    let slotNames;
    let slotAnchors;

    if (inOwnDefense) {
      // Keep one defender in the goalmouth while the other screens the next ball.
      const ballCentral = Math.abs(predY - H * 0.5) < 105;
      const nearPostY = incomingThreat
        ? projOwnGoalY
        : ballCentral
          ? clamp(predY, GOAL_TOP + 38, GOAL_BOTTOM - 38)
          : ballTop
            ? GOAL_TOP + 30
            : GOAL_BOTTOM - 30;

      const ballInCorner = Math.abs(predY - H * 0.5) > 140;
      const slotPostY = ballInCorner
        ? (ballTop ? GOAL_TOP + 62 : GOAL_BOTTOM - 62)
        : (ballTop ? GOAL_BOTTOM - 56 : GOAL_TOP + 56);
      const screenDepth = goalShot ? 66 : clamp(distOwnX * 0.46, 75, 290);
      const slotPostAnchor = {
        x: ownGoalX + dir * screenDepth,
        y: goalShot ? slotPostY : lerp(slotPostY, predY, 0.24)
      };

      slotNames = ['presser', 'nearPost', 'slotPost'];
      slotAnchors = {
        presser: presserAnchor,
        nearPost: { x: ownGoalX + dir * (goalShot ? 12 : 30), y: nearPostY },
        slotPost: slotPostAnchor
      };
    } else if (inAttackZone) {
      // Active 3-player attacking triangle (penalty arc back player with Y continuity so zero twitching!)
      let supX = oppGoalX - dir * 175;
      let supY = ballTop ? GOAL_BOTTOM - 56 : GOAL_TOP + 56;
      for (const o of oppPlayers) {
        const d = Math.hypot(o.x - supX, o.y - supY);
        if (d < 100 && d > 1) {
          supX += ((supX - o.x) / d) * 38;
          supY += ((supY - o.y) / d) * 38;
        }
      }

      const arcX = oppGoalX - dir * 315;
      let bestArcY = prevAncY;
      let bestArcScore = -999;
      for (const candY of [235, 320, H * 0.5, H - 320, H - 235]) {
        const open = this._pointOpenness(arcX, candY, oppPlayers);
        const shotClear = this._segmentClearance(arcX, candY, oppGoalX, H * 0.5, oppPlayers, b.r);
        const passClear = this._segmentClearance(predX, predY, arcX, candY, oppPlayers, b.r);
        const centerCover = -Math.abs(candY - H * 0.5) * 0.35;
        // Continuity bonus stops anchor from flipping between y=235 and y=575!
        const contBonus = Math.max(0, 48 - Math.abs(candY - prevAncY) * 0.25);
        const sc = Math.min(open, 220) * 0.8 + (shotClear > 6 ? 55 : 0) + (passClear > 8 ? 45 : 0) + centerCover + contBonus;
        if (sc > bestArcScore) {
          bestArcScore = sc;
          bestArcY = candY;
        }
      }

      slotNames = ['presser', 'support', 'anchor'];
      slotAnchors = {
        presser: presserAnchor,
        support: { x: clamp(supX, 100, W - 100), y: clamp(supY, GOAL_TOP - 45, GOAL_BOTTOM + 45) },
        anchor: { x: arcX, y: bestArcY }
      };
    } else {
      // Midfield & Predictive Turnover Recovery
      const oppWingZones = freeZones.filter((z) => Math.abs(z.y - predY) > 145);
      const chosenSup = oppWingZones[0] || freeZones[0] || {
        x: clamp(predX + dir * 165, 160, W - 160),
        y: ballTop ? H - 170 : 170
      };

      let anchorX;
      let anchorY;
      if (stepOut) {
        anchorX = clamp(outlet.x - dir * (oppPossession ? 250 : 210), 90, W - 90);
        anchorY = lerp(H * 0.5, outlet.y, 0.42);
      } else if (oppPossession || incomingThreat) {
        // Predictive counter-defense: retreat immediately onto goal corridor EVEN if ball is still stationary!
        const dropBack = incomingThreat ? 365 : 300;
        anchorX = clamp(predX - dir * dropBack, 42, W - 42);
        anchorY = lerp(projOwnGoalY, predY, 0.24);
      } else {
        // Active midfield build-up: close & ready to take loose balls!
        anchorX = clamp(predX - dir * 210, 90, W - 90);
        anchorY = lerp(H * 0.5, predY, 0.45);
      }

      slotNames = ['presser', 'support', 'anchor'];
      const supportX = stepOut ? outlet.x + dir * (oppPossession ? 65 : 165) : chosenSup.x;
      const supportY = stepOut ? lerp(H * 0.5, chosenSup.y, 0.68) : chosenSup.y;
      slotAnchors = {
        presser: presserAnchor,
        support: { x: clamp(supportX, 140, W - 140), y: clamp(supportY, 90, H - 90) },
        anchor: { x: anchorX, y: anchorY }
      };
    }

    let roles = this._assignRoles(world, team, teamPlayers, slotNames, slotAnchors, inOwnDefense, incomingThreat, humanControlledId);
    const recovery = teamPlayers.length === 3
      ? this._chooseRearRecovery(world, team, teamPlayers, oppPlayers, roles, path, goalShot, deepClear, humanControlledId) : null;
    ts.recoveryHold = recovery
      ? (ts.recoveryId !== recovery.player.id ? (recovery.hold ?? 0.32) : Math.max(0, ts.recoveryHold - dt))
      : 0;
    ts.recoveryId = recovery?.player.id ?? null;
    if (recovery && roles.get(ts.recoveryId) !== 'presser') {
      roles = this._assignRoles(world, team, teamPlayers, slotNames, slotAnchors, inOwnDefense, incomingThreat, humanControlledId, ts.recoveryId);
    }
    if (stepOut) {
      const anchor = teamPlayers.find((p) => roles.get(p.id) === 'anchor');
      const support = teamPlayers.find((p) => roles.get(p.id) === 'support');
      if ((anchor.x - support.x) * dir > 75 && anchor.id !== humanControlledId && support.id !== humanControlledId) {
        roles.set(anchor.id, 'support');
        roles.set(support.id, 'anchor');
      }
    }

    const presserPlayer = teamPlayers.find((tp) => roles.get(tp.id) === 'presser');
    const presserDistBall = presserPlayer ? Math.hypot(presserPlayer.x - b.x, presserPlayer.y - b.y) : 999;
    const presserOnBall = presserPlayer && presserDistBall < 115 && (presserPlayer.x - b.x) * dir <= 16;
    const nearOwnMouth = deepClear && b.y > GOAL_TOP - 125 && b.y < GOAL_BOTTOM + 125;
    const presserGoalSide = presserPlayer && (b.x - presserPlayer.x) * dir >= 8;

    const out = {};
    for (const p of teamPlayers) {
      const role = roles.get(p.id);
      const st = this._getState(p.id);

      const roleChanged = st.lastRole !== role;
      if (roleChanged) {
        st.lastRole = role;
        st.roleHoldTimer = 0.30;
        st.settled = false;
        st.wrapping = false;
        st.wrapStage = 2;
      }

      if (p.id === humanControlledId) continue;

      if (st.kickCd > 0) st.kickCd = Math.max(0, st.kickCd - dt);
      if (st.roleHoldTimer > 0) st.roleHoldTimer = Math.max(0, st.roleHoldTimer - dt);
      if (st.planTimer > 0) st.planTimer = Math.max(0, st.planTimer - dt);
      if (st.avoidTimer > 0) st.avoidTimer = Math.max(0, st.avoidTimer - dt);
      if (st.retreatHold > 0) st.retreatHold = Math.max(0, st.retreatHold - dt);
      if (st.duelWrapTimer > 0) st.duelWrapTimer = Math.max(0, st.duelWrapTimer - dt);

      const dBall = Math.hypot(b.x - p.x, b.y - p.y);
      const kickReach = p.r + b.r + world.config.kickGap;
      const is5050 = dBall < 92 && nearestOppDist < 96;
      if (is5050) st.duelDuration += dt;
      else st.duelDuration = Math.max(0, st.duelDuration - dt * 2.5);

      let targetX = slotAnchors[role].x;
      let targetY = slotAnchors[role].y;
      let wantSprint = false;
      let wantNormal = false;
      let wantSuper = false;
      let urgentTarget = false; // fast smoothing on on-ball interception
      let instantSnap = false;  // immediate snap only on emergency goal saves / breakaway retreat

      let ballPlan = null;
      if (role === 'presser' || dBall < 265) {
        const myZones = this._findFreeZones(team, teamPlayers, oppPlayers, b.x, b.y, p.id);
        ballPlan = this._planBestBallAction(world, p, st, team, teamPlayers, oppPlayers, myZones);
      }

      const ballComingToMe =
        b.speed > 150 &&
        dBall < 430 &&
        ((p.x - b.x) * b.vx + (p.y - b.y) * b.vy) / (Math.max(1, dBall) * b.speed) > 0.62;

      const avoidOwnGoalBump = () => {
        const ballBetweenMeAndOwnGoal = (p.x - b.x) * dir > -8 && Math.abs(b.x - ownGoalX) < Math.abs(p.x - ownGoalX) + 12;
        if (ballBetweenMeAndOwnGoal && dBall < 210 && Math.abs(p.y - b.y) < p.r + b.r + 16) {
          const bypassSign = p.y <= b.y ? -1 : 1;
          const safeSign = b.y < 105 ? 1 : b.y > H - 105 ? -1 : bypassSign;
          targetY = clamp(b.y + safeSign * (p.r + b.r + 24), 26, H - 26);
        }
      };

      // ---------------- ROLE MOVEMENT ----------------
      if (role === 'nearPost') {
        const canCoverClear = nearOwnMouth && !presserGoalSide && (b.x - p.x) * dir >= 8;
        const save = goalShot ? this._findInterception(world, p, path, dir, true) : null;
        if (save && (save.x - p.x) * dir > -12) {
          targetX = save.x - dir * 16;
          targetY = save.y;
          instantSnap = true;
          urgentTarget = true;
          wantSprint = p.stamina > 0.12;
        } else if ((!recovery || canCoverClear) && dBall < 130 && Math.abs(b.x - ownGoalX) < 185 && (b.x - p.x) * dir > -14) {
          targetX = predX - dir * 18;
          targetY = predY;
          urgentTarget = true;
          wantSprint = p.stamina > 0.18;
        } else {
          if (incomingThreat) urgentTarget = true;
          avoidOwnGoalBump();
          wantSprint = (Math.hypot(targetX - p.x, targetY - p.y) > 105 || incomingThreat) && p.stamina > 0.14;
        }
      } else if (role === 'slotPost') {
        if (!recovery && dBall < 145 && Math.abs(b.x - ownGoalX) < 235 && (b.x - p.x) * dir > -14) {
          targetX = predX - dir * 16;
          targetY = predY;
          urgentTarget = true;
          wantSprint = p.stamina > 0.18;
        } else {
          if (incomingThreat) urgentTarget = true;
          avoidOwnGoalBump();
          wantSprint = (Math.hypot(targetX - p.x, targetY - p.y) > 125 || incomingThreat) && p.stamina > 0.18;
        }
      } else if (role === 'anchor') {
        // FULL ACTIVE BACK PLAYER (ALL ZONES) + PREDICTIVE TURNOVER RETREAT!
        const myETA = this._estimateBallETA(world, p, predX, predY, dir);
        const shotHeadingToOwnGoal = goalShot;

        // Opponent will win the ball (even stationary!) AND anchor is NOT well goal-side ahead of them!
        const rawBreakaway = !stepOut &&
          (oppWillWinRace || oppCarryingTowardUs) &&
          fastestOpp !== null &&
          ((p.x - fastestOpp.x) * dir > -180 || (p.x - b.x) * dir > -180) &&
          myETA > bestOppETA + 0.08;

        if (rawBreakaway) {
          st.retreatHold = 0.32;
        } else if (stepOut || weClearlyWonBall) {
          st.retreatHold = 0;
        }
        const oppBreakawayThreat = rawBreakaway || st.retreatHold > 0;

        const explicitMatePassToMe = !shotHeadingToOwnGoal &&
          ballComingToMe && b.lastTouchedBy === team && b.lastKickPlayerId !== p.id && world.tick - b.lastKickTick < 55;

        // Convenient winnable ball for anchor in ANY zone (including midfield!):
        // Only step up if WE can reach it before the opponent!
        const myGoalSide = (b.x - p.x) * dir > -22;
        const iBeatOpp = myETA <= bestOppETA + 0.06;
        const ballConvenientForMe =
          !shotHeadingToOwnGoal &&
          !oppBreakawayThreat &&
          iBeatOpp &&
          ballPlan &&
          ((!presserOnBall && myGoalSide && dBall < 275) ||
            (dBall < presserDistBall - 20 && myGoalSide && dBall < 320) ||
            (ballComingToMe && myGoalSide && dBall < 320 && !presserOnBall));

        const closeForOutlet =
          !shotHeadingToOwnGoal && !oppCarryingTowardUs && outletDepth > 540 &&
          (!stepOut || presserDistBall < 165) &&
          (nearestOppDist > 120 || (presserDistBall < 165 && nearestOppDist > 70));
        if (!recovery && (explicitMatePassToMe || ballConvenientForMe) && ballPlan) {
          targetX = clamp(predX - ballPlan.ux * 22, 24, W - 24);
          targetY = clamp(predY - ballPlan.uy * 22, 20, H - 20);
          urgentTarget = true;
          wantSprint = p.stamina > 0.16;
        } else if (closeForOutlet) {
          // Give the challenger a goal-side passing option and cover the second ball on the same flank.
          targetX = clamp(outlet.x - dir * 145, 90, W - 90);
          targetY = lerp(H * 0.5, outlet.y, 0.76);
          urgentTarget = true;
          instantSnap = (targetX - (st.smoothX ?? targetX)) * dir > 75 ||
            Math.abs(targetY - (st.smoothY ?? targetY)) > 100;
          wantSprint = Math.hypot(targetX - p.x, targetY - p.y) > 105 && p.stamina > 0.18;
        } else if (shotHeadingToOwnGoal || oppBreakawayThreat) {
          // IMMEDIATE full-sprint retreat to goal-side safety BEFORE opponent even reaches the stationary ball!
          if (shotHeadingToOwnGoal) {
            targetX = clamp(lerp(ownGoalX + dir * 34, b.x, 0.25), 24, W - 24);
          } else {
            const safeDistFromOwn = clamp(distOwnX - 360, 42, Math.max(42, distOwnX - 240));
            targetX = ownGoalX + dir * safeDistFromOwn;
          }
          targetY = projOwnGoalY;
          urgentTarget = true;
          instantSnap = true;
          avoidOwnGoalBump();
          wantSprint = p.stamina > 0.08;
        } else if (stepOut || (oppPossession && !ballConvenientForMe)) {
          urgentTarget = true;
          avoidOwnGoalBump();
          wantSprint = Math.hypot(targetX - p.x, targetY - p.y) > 90 && p.stamina > 0.14;
        } else {
          avoidOwnGoalBump();
          wantSprint = Math.hypot(targetX - p.x, targetY - p.y) > 155 && p.stamina > 0.26;
        }
      } else if (role === 'support') {
        if (!recovery && ballComingToMe && dBall < 420 && b.lastTouchedBy === team && b.lastKickPlayerId !== p.id) {
          targetX = clamp(b.x + b.vx * 0.20, 40, W - 40);
          targetY = clamp(b.y + b.vy * 0.20, 40, H - 40);
          urgentTarget = true;
          wantSprint = p.stamina > 0.20;
        } else if (!recovery && inAttackZone && !presserOnBall && dBall < 185 && ballPlan) {
          targetX = clamp(predX - ballPlan.ux * 20, 24, W - 24);
          targetY = clamp(predY - ballPlan.uy * 20, 20, H - 20);
          urgentTarget = true;
          wantSprint = p.stamina > 0.18;
        } else {
          wantSprint = stepOut
            ? (targetX - p.x) * dir > 120 && p.stamina > 0.22
            : Math.hypot(targetX - p.x, targetY - p.y) > 180 && p.stamina > 0.38;
        }
      } else {
        // 'presser' — On-Ball Attacker, Wall-Lifter, Passer & 50/50 Duelist!
        urgentTarget = true;
        instantSnap = true;
        const contestedReception = path && dBall < 190 && teamPlayers.some((mate) =>
          mate !== p && Math.hypot(mate.x - b.x, mate.y - b.y) < 130);
        const interception = recovery?.contact ??
          (goalShot || contestedReception ? this._findInterception(world, p, path, dir, goalShot) : null);
        const ux = ballPlan ? ballPlan.ux : dir;
        const uy = ballPlan ? ballPlan.uy : 0;

        const ballNearTopWall = predY < 105;
        const ballNearBotWall = predY > H - 105;
        const ballOnSideWall = ballNearTopWall || ballNearBotWall;
        const inOppCorner = distOppX < 115 && (predY < 95 || predY > H - 95);
        const deadBallEmergency = this.ballIdleTicks > 60;

        // Schmitt-trigger wrongSide state + latched 2-stage wrap (51px hysteresis band -> ZERO Stage 1/2 ping-pong!)
        const xAhead = (p.x - predX) * dir;
        if (!st.wrapping) {
          if (xAhead > 20 && dBall < 245 && !inOppCorner && !deadBallEmergency) {
            st.wrapping = true;
            st.wrapSign = ballNearTopWall ? 1 : ballNearBotWall ? -1 : (p.y < predY ? -1 : 1);
            const initLatClear = (p.y - predY) * st.wrapSign;
            st.wrapStage = (dBall < 92 && initLatClear < p.r + b.r + 20) ? 1 : 2;
          }
        } else {
          if (xAhead < -18 || dBall > 295 || inOppCorner || deadBallEmergency) {
            st.wrapping = false;
            st.wrapStage = 2;
          } else if (ballNearTopWall) {
            st.wrapSign = 1;
          } else if (ballNearBotWall) {
            st.wrapSign = -1;
          }
        }

        const outsideMouth = b.y < GOAL_TOP - 22 || b.y > GOAL_BOTTOM + 22;
        const boardWrap = !goalShot && !deepClear && st.wrapping && ballOnSideWall &&
          b.lastTouchedBy === team && b.vx * dir < -45 && dBall < 145 && nearestOppDist > 100;
        const setUpClear = nearOwnMouth && !goalShot && dBall < 120 &&
          (b.x - p.x) * dir > 17 && ballPlan && ux * dir > 0.35;
        if (deepClear && outsideMouth) {
          // Reach the ball along the end line. A full wrap can pull the challenger all the way into goal.
          const clearPoint = interception && interception.time < 0.9 ? interception : { x: predX, y: predY };
          targetX = clamp(clearPoint.x - (setUpClear ? ux : dir) * 26,
            -world.config.playerMarginX + 6, W + world.config.playerMarginX - 6);
          targetY = clearPoint.y - (setUpClear ? uy * 26 : 0);
          wantSprint = p.stamina > 0.12;
        } else if (boardWrap) {
          // Get goal-side while leaving room on the inside of the board for the ball.
          const wallSide = ballNearTopWall ? 1 : -1;
          targetX = clamp(predX - dir * 62, 24, W - 24);
          targetY = clamp(predY + wallSide * (p.r + b.r + 28), 30, H - 30);
          wantSprint = p.stamina > 0.16;
        } else if (interception && !goalShot &&
            (path || (interception.x - p.x) * dir > -50)) {
          // Finish the selected reception at contact range. Falling back to wrap here
          // would send the bot sideways just as the ball reaches it.
          const setUpForward = setUpClear || (b.lastTouchedBy === team && b.speed < 140 && distOppX < 980 &&
            dBall < 105 && ballPlan && ballPlan.ux * dir > 0.16);
          targetX = clamp(interception.x - (setUpForward ? ux * 32 : dir * 22),
            -world.config.playerMarginX + 6, W + world.config.playerMarginX - 6);
          targetY = interception.y - (setUpForward ? uy * 32 : 0);
          wantSprint = p.stamina > 0.16 && dBall > kickReach;
        } else if (goalShot) {
          targetX = interception?.x ?? ownGoalX + dir * 8;
          targetY = interception?.y ?? projOwnGoalY;
          wantSprint = p.stamina > 0.12;
        } else if (inOppCorner) {
          const cornerSign = predY < H * 0.5 ? 1 : -1;
          targetX = clamp(predX + dir * 24, -world.config.playerMarginX + 6, W + world.config.playerMarginX - 6);
          targetY = clamp(predY - cornerSign * 26, -world.config.playerMarginY + 4, H + world.config.playerMarginY - 4);
          wantSprint = p.stamina > 0.18;
        } else if (st.wrapping && ballPlan?.kind !== 'pass_reset') {
          const wrapSign = st.wrapSign;
          const latClear = (p.y - predY) * wrapSign;
          const minClear = p.r + b.r + 20;

          if (st.wrapStage === 1) {
            if (latClear >= minClear || dBall > 125) st.wrapStage = 2;
          } else {
            if (dBall < 74 && latClear < minClear - 8) st.wrapStage = 1;
          }

          if (st.wrapStage === 1) {
            targetX = clamp(p.x + dir * 20, 30, W - 30);
            targetY = clamp(predY + wrapSign * (minClear + 28), 32, H - 32);
          } else {
            targetX = clamp(predX - dir * 74, -24, W + 24);
            targetY = clamp(predY + wrapSign * (minClear + 10), 28, H - 28);
          }
          wantSprint = p.stamina > 0.20;
        } else if (is5050) {
          if (st.duelWrapTimer <= 0) {
            st.duelWrapDir = Math.sin(this.time * 3.1 + st.phase * 12) >= 0 ? 1 : -1;
            st.duelWrapTimer = 0.42 + st.phase * 0.24;
          }
          let latY = st.duelWrapDir * 26;
          if (b.y < 78) latY = -30;
          else if (b.y > H - 78) latY = 30;
          targetX = b.x - dir * 22;
          targetY = clamp(b.y + latY, -world.config.playerMarginY + 2, H + world.config.playerMarginY - 2);
          wantSprint = p.stamina > 0.16;
        } else if (
          ballOnSideWall &&
          ballPlan &&
          (ballPlan.kind === 'wall_lift' || ballPlan.kind === 'wall_hug_lift' || ballPlan.kind === 'pass_bank' || ballPlan.kind === 'shot_bank')
        ) {
          const offset = clamp(dBall * 0.28, 12, 46);
          targetX = predX - ux * offset;
          targetY = clamp(predY - uy * offset, -world.config.playerMarginY + 4, H + world.config.playerMarginY - 4);
          wantSprint = (dBall > 110 && p.stamina > 0.24) || (nearestOppDist < 180 && p.stamina > 0.16);
        } else {
          const offset = ballPlan && ballPlan.shouldCarry
            ? clamp(dBall * 0.20, 6, 36)
            : clamp(dBall * 0.25, 9, 48);
          targetX = clamp(predX - ux * offset, -world.config.playerMarginX + 6, W + world.config.playerMarginX - 6);
          targetY = clamp(predY - uy * offset, -world.config.playerMarginY + 6, H + world.config.playerMarginY - 6);
          wantSprint =
            (dBall > 115 && dBall < 520 && p.stamina > 0.25) ||
            (b.speed < 120 && dBall > 90 && p.stamina > 0.22) ||
            (nearestOppDist < 180 && dBall < 235 && p.stamina > 0.16);
        }
      }

      // Presser opponent body-block avoidance WITH 0.24s commitment (prevents side-to-side vibrating!)
      if (role === 'presser' && dBall > kickReach + 16 && (!deepClear || dBall > 145)) {
        if (st.avoidTimer > 0) {
          targetX += st.avoidX;
          targetY += st.avoidY;
        } else {
          const toTx = targetX - p.x;
          const toTy = targetY - p.y;
          const toTLen = Math.hypot(toTx, toTy) || 1;
          const tux = toTx / toTLen;
          const tuy = toTy / toTLen;
          for (const o of oppPlayers) {
            const ox = o.x - p.x;
            const oy = o.y - p.y;
            const od = Math.hypot(ox, oy);
            if (od > 1 && od < p.r + o.r + 18) {
              if ((ox / od) * tux + (oy / od) * tuy > 0.52) {
                let sideX = -tuy;
                let sideY = tux;
                if (sideX * (W * 0.5 - p.x) + sideY * (H * 0.5 - p.y) < 0) {
                  sideX = -sideX;
                  sideY = -sideY;
                }
                st.avoidX = sideX * 115;
                st.avoidY = sideY * 115;
                st.avoidTimer = 0.24;
                targetX += st.avoidX;
                targetY += st.avoidY;
                break;
              }
            }
          }
        }
      } else if (role !== 'presser') {
        let sepX = 0;
        let sepY = 0;
        const minSep = (role === 'nearPost' || role === 'slotPost') ? 76 : 148;
        for (const mate of teamPlayers) {
          if (mate.id === p.id) continue;
          const dxm = p.x - mate.x;
          const dym = p.y - mate.y;
          const dm = Math.hypot(dxm, dym);
          if (dm > 1 && dm < minSep) {
            const push = (minSep - dm) / minSep;
            sepX += (dxm / dm) * push * 110;
            sepY += (dym / dm) * push * 110;
          }
        }
        targetX += sepX;
        targetY += sepY;
      }

      let yieldingBall = false;
      const receivingPass = role === 'support' && ballComingToMe && b.lastKickPlayerId === presserPlayer?.id &&
        world.tick - b.lastKickTick < 32 && b.lastWallBounceTick < b.lastKickTick && b.speed > 210;
      const coveringTheMouth = role === 'nearPost' && nearOwnMouth && !presserGoalSide;
      if (teamPlayers.length === 3 && role !== 'presser' && !goalShot && !receivingPass && !coveringTheMouth &&
          dBall < 145 && presserDistBall < 200) {
        const toBallX = b.x - p.x;
        const toBallY = b.y - p.y;
        const moveX = targetX - p.x;
        const moveY = targetY - p.y;
        const moveLength = Math.hypot(moveX, moveY);
        const along = (moveX * toBallX + moveY * toBallY) / Math.max(1, moveLength);
        const clearance = Math.sqrt(Math.max(0, dBall * dBall - along * along));
        if (dBall <= kickReach + 12 ||
            (along > 0 && along < Math.min(moveLength + 12, 118) && clearance < kickReach + 10)) {
          // Move out of the route instead of crossing the ball to reach the next formation slot.
          const retreat = 78 / Math.max(1, dBall);
          targetX = clamp(p.x - toBallX * retreat, -world.config.playerMarginX + 6, W + world.config.playerMarginX - 6);
          targetY = clamp(p.y - toBallY * retreat, -world.config.playerMarginY + 6, H + world.config.playerMarginY - 6);
          yieldingBall = true;
          instantSnap = true;
          urgentTarget = true;
          wantSprint = false;
        }
      }

      const fieldSide = (p.x - b.x) * dir;
      const liableToShuntIntoMouth = dBall < 115 && this._cutsAcrossOwnMouth(
        ballDepth, b.y, -fieldSide / Math.max(1, dBall), (b.y - p.y) / Math.max(1, dBall)
      );
      if (!nearOwnMouth || goalShot || dBall > 230 || (role !== 'presser' && role !== 'nearPost') ||
          (fieldSide <= -34 && !liableToShuntIntoMouth)) {
        st.goalWrapSide = 0;
      } else if (!st.goalWrapSide && (fieldSide > 12 || liableToShuntIntoMouth)) {
        st.goalWrapSide = p.y <= predY ? -1 : 1;
      }

      if (st.goalWrapSide) {
        // Avoid becoming a second impulse toward goal. Clear the ball's path laterally,
        // then get between it and the goal before making contact again.
        const side = st.goalWrapSide;
        const separation = p.r + b.r;
        const shotLiningUp = nearestOppDist < 135 && strikeTowardGoal > 25 &&
          strikeY > GOAL_TOP - 35 && strikeY < GOAL_BOTTOM + 35;
        const laneMargin = shotLiningUp ? 6 : 12;
        const laneY = clamp(predY + side * (separation + (shotLiningUp ? 13 : 30)), 28, H - 28);
        const laneIsClear = (p.y - predY) * side > separation + laneMargin &&
          (p.y - b.y) * side > separation + laneMargin;
        const ballLeavingLane = (p.y - b.y) * side > separation - 5 && b.vy * side < -35;
        targetX = laneIsClear || ballLeavingLane
          ? clamp(predX - dir * (separation - 9), -world.config.playerMarginX + 6, W + world.config.playerMarginX - 6)
          : p.x + dir * 9;
        targetY = laneY;
        urgentTarget = true;
        instantSnap = true;
        wantSprint = p.stamina > 0.14;
      }

      // Smooth off-ball targets exponentially; snap on role change, first frame, or emergency goal-save/breakaway retreat
      if (st.smoothX === null || instantSnap || roleChanged) {
        st.smoothX = targetX;
        st.smoothY = targetY;
      } else {
        const alpha = urgentTarget ? Math.min(1, dt * 16) : Math.min(1, dt * 7.5);
        st.smoothX = lerp(st.smoothX, targetX, alpha);
        st.smoothY = lerp(st.smoothY, targetY, alpha);
      }
      const moveTargetX = st.smoothX;
      const moveTargetY = st.smoothY;

      // ---------------- DECISIVE KICK, PASS, WALL-LIFT & SHOT EXECUTION ----------------
      if (!yieldingBall && dBall <= kickReach + 2 && st.kickCd <= 0) {
        const kdx = (b.x - p.x) / Math.max(1, dBall);
        const kdy = (b.y - p.y) / Math.max(1, dBall);
        const towardOwn = -kdx * dir;
        const ownGoalDepth = (b.x - ownGoalX) * dir;
        const ownGoalY = b.y + kdy * ownGoalDepth / Math.max(towardOwn, 0.001);
        const crossesOwnMouth = towardOwn > 0 && ownGoalDepth >= 0 && ownGoalDepth < 350 &&
          ownGoalY >= GOAL_TOP - b.r && ownGoalY <= GOAL_BOTTOM + b.r;
        const unsafeClear = crossesOwnMouth || this._cutsAcrossOwnMouth(ownGoalDepth, b.y, kdx * dir, kdy) ||
          (towardOwn > 0.42 && distOwnX < 620);

        const can2ClickWall =
          world.tick - b.lastWallBounceTick <= 16 &&
          b.lastWallKickerId === p.id &&
          b.lastKickTick <= b.lastWallBounceTick &&
          !unsafeClear &&
          kdx * dir > 0.05;

        if (can2ClickWall) {
          wantSuper = p.charge >= 1 && p.stamina > 0.34 && distOppX < 780;
          wantNormal = !wantSuper;
          st.kickCd = 0.20;
          st.planTimer = 0;
        } else if (!unsafeClear && ballPlan) {
          const align = kdx * ballPlan.ux + kdy * ballPlan.uy;
          const underPressure = nearestOppDist < 145 && ballPlan.kind !== 'pass_reset';
          const effectiveAlign = underPressure ? Math.min(ballPlan.minAlign, 0.64) : ballPlan.minAlign;

          const distToOppX = Math.max(1, (oppGoalX - b.x) * dir);
          const projGoalY = kdx * dir > 0.34 ? b.y + (kdy / (kdx * dir)) * distToOppX : -999;
          const onTarget =
            distOppX < 840 &&
            kdx * dir > 0.35 &&
            projGoalY > GOAL_TOP - 15 &&
            projGoalY < GOAL_BOTTOM + 15;

          if (onTarget && (this._segmentClearance(b.x, b.y, oppGoalX, projGoalY, oppPlayers, b.r) > 2 || distOppX < 460)) {
            wantSuper = p.charge >= 1 && p.stamina > 0.34 && !is5050;
            wantNormal = !wantSuper;
            st.kickCd = is5050 ? (0.16 + st.phase * 0.07) : 0.24;
            st.planTimer = 0;
          } else if (!ballPlan.shouldCarry && align >= effectiveAlign) {
            const useSuper = ballPlan.preferSuper && p.charge >= 1 && p.stamina > 0.34 && !is5050;
            wantSuper = useSuper;
            wantNormal = !useSuper;
            st.kickCd = ballPlan.kind === 'wall_hug_lift' ? 0.16 : 0.24;
            st.planTimer = 0;
          } else if (is5050 && (kdx * dir > -0.25 || (st.duelDuration > 0.5 && Math.abs(kdy) > 0.45))) {
            wantNormal = true;
            st.kickCd = 0.15 + st.phase * 0.08;
            st.planTimer = 0;
          } else if (inOwnDefense && kdx * dir > 0.10) {
            wantSuper = p.charge >= 1 && p.stamina > 0.40 && distOwnX < 260;
            wantNormal = !wantSuper;
            st.kickCd = 0.22;
            st.planTimer = 0;
          } else if (kdx * dir > 0.20 && nearestOppDist < 170) {
            wantNormal = true;
            st.kickCd = 0.24 + st.phase * 0.08;
            st.planTimer = 0;
          } else if (this.ballIdleTicks > 60) {
            wantNormal = true;
            st.kickCd = 0.18;
            st.planTimer = 0;
          }
        }
      }

      // Arrival hysteresis deadzone (eliminates standing-in-place micro-twitching for off-ball roles!)
      const mdx = moveTargetX - p.x;
      const mdy = moveTargetY - p.y;
      const mLen = Math.hypot(mdx, mdy);

      let shouldMove = true;
      if (role === 'presser' || urgentTarget) {
        st.settled = false;
        shouldMove = mLen > 7;
      } else {
        if (!st.settled && mLen < 18) st.settled = true;
        else if (st.settled && mLen > 34) st.settled = false;
        shouldMove = !st.settled;
      }

      let jx = 0;
      let jy = 0;
      if (world.tick < 24 && role === 'presser') {
        jy = (st.phase - 0.5) * 0.16;
      }

      out[p.id] = {
        dx: shouldMove && mLen > 1 ? mdx / mLen + jx : 0,
        dy: shouldMove && mLen > 1 ? mdy / mLen + jy : 0,
        sprint: shouldMove && wantSprint,
        kickNormal: wantNormal,
        kickSuper: wantSuper
      };
    }

    return out;
  }
}

return { TacticalTeamAI };
})();
modules.bot = (() => {
const { FIELD, GOAL_TOP, GOAL_BOTTOM } = modules.config;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

class SparringBot {
  constructor() {
    this.mode = 'sparring'; // 'sparring' | 'gk' | 'dummy'
    this.kickPulseCooldown = 0;
    this.kickHoldTicks = 0;
  }

  computeInput(world, botPlayer, humanPlayer, dt) {
    if (this.mode === 'dummy' || world.goalPauseTimer > 0) {
      return { dx: 0, dy: 0, sprint: false, kickNormal: false, kickSuper: false };
    }

    if (this.kickPulseCooldown > 0) this.kickPulseCooldown -= dt;
    if (this.kickHoldTicks > 0) this.kickHoldTicks--;

    const b = world.ball;
    const W = FIELD.width;
    const H = FIELD.height;
    const targetGoalX = 0;
    const targetGoalY = H * 0.5;

    // Predict ball slightly ahead (0.18s)
    const predX = clamp(b.x + b.vx * 0.16, 20, W - 20);
    const predY = clamp(b.y + b.vy * 0.16, 20, H - 20);

    const distToBall = Math.hypot(b.x - botPlayer.x, b.y - botPlayer.y);
    const kickReach = botPlayer.r + b.r + world.config.kickGap;

    let targetX = predX;
    let targetY = predY;
    let wantSprint = false;
    let wantNormalKick = false;
    let wantSuperKick = false;

    if (this.mode === 'gk') {
      // Goalkeeper mode: defend right goal mouth and clear danger
      const ballThreat = b.x > W - 310 && Math.abs(b.y - H * 0.5) < 250;
      if (ballThreat && distToBall < 220) {
        targetX = predX + 18;
        targetY = predY;
        wantSprint = distToBall > 70 && botPlayer.stamina > 0.25;
      } else {
        targetX = W - 56;
        // Track ball Y projected toward goal line
        const t = b.vx > 30 ? clamp((W - 50 - b.x) / b.vx, 0, 0.45) : 0.12;
        const projY = b.y + b.vy * t;
        targetY = clamp(projY, GOAL_TOP + 34, GOAL_BOTTOM - 34);
        wantSprint = Math.abs(targetY - botPlayer.y) > 95 && botPlayer.stamina > 0.35;
      }

      if (distToBall <= kickReach + 4 && botPlayer.x >= b.x - 10) {
        if (this.kickPulseCooldown <= 0) {
          wantSuperKick = botPlayer.charge >= 1 && botPlayer.stamina > 0.35;
          wantNormalKick = !wantSuperKick;
          this.kickPulseCooldown = 0.24;
          this.kickHoldTicks = 3;
        }
      }
    } else {
      // Full 1v1 Sparring mode (with wall-safe 2-stage wrap & wall-bank lift/shot!)
      const { wallBounceNormal: eN, wallBounceTangent: eT } = world.config;

      // Check if human is directly blocking our line to the left goal
      const humanBlocking =
        humanPlayer.x < predX - 15 &&
        humanPlayer.x > predX - 280 &&
        Math.abs(humanPlayer.y - predY) < 95;

      let aimX = targetGoalX;
      let aimY = targetGoalY + (humanPlayer.y < H * 0.5 ? 72 : -72);

      // If blocked ahead or near top/bottom wall, use wall-bank lift/shot!
      if (humanBlocking || predY < 95 || predY > H - 95) {
        const wallY = predY < H * 0.5 ? world.ballWallInset : H - world.ballWallInset;
        const tgtX = Math.max(40, predX - 360);
        const tgtY = predY < H * 0.5 ? 190 : H - 190;
        const d1 = Math.abs(predY - wallY);
        const d2 = Math.abs(tgtY - wallY);
        if (d1 >= 6 && d1 * eN + d2 * eT > 1) {
          aimX = clamp(predX + (tgtX - predX) * ((d1 * eN) / (d1 * eN + d2 * eT)), 36, W - 36);
          aimY = wallY;
        }
      }

      const toGoalX = aimX - predX;
      const toGoalY = aimY - predY;
      const toGoalLen = Math.hypot(toGoalX, toGoalY) || 1;
      const gx = toGoalX / toGoalLen;
      const gy = toGoalY / toGoalLen;

      // Check if bot is on the wrong side (closer to left goal than the ball)
      const wrongSide = botPlayer.x < predX - 14;

      if (wrongSide) {
        // Wall-safe 2-stage wrap: NEVER wrap into top/bottom wall, detach laterally FIRST!
        let wrapSign;
        if (predY < 105) wrapSign = 1;
        else if (predY > H - 105) wrapSign = -1;
        else wrapSign = botPlayer.y < predY ? -1 : 1;

        const latClear = (botPlayer.y - predY) * wrapSign;
        const minClear = botPlayer.r + b.r + 20;
        if (latClear < minClear && distToBall < 155) {
          targetX = clamp(botPlayer.x - 16, 30, W - 30);
          targetY = clamp(predY + wrapSign * (minClear + 26), 32, H - 32);
        } else {
          targetX = clamp(predX + 78, 40, W + 24);
          targetY = clamp(predY + wrapSign * (minClear + 10), 28, H - 28);
        }
        wantSprint = botPlayer.stamina > 0.25 && distToBall > 75;
      } else {
        // Line up slightly behind the ball along attack/wall-bank vector
        const approachOffset = clamp(distToBall * 0.26, 10, 52);
        targetX = clamp(predX - gx * approachOffset, -28, W + 28);
        targetY = clamp(predY - gy * approachOffset, -16, H + 16);

        // If ball is very close to own goal, defend aggressively
        if (b.x > W - 280) {
          targetX = predX + 22;
          targetY = predY;
        }

        const humanDist = Math.hypot(b.x - humanPlayer.x, b.y - humanPlayer.y);
        const contesting5050 = humanDist < 180 && distToBall < 220;
        wantSprint =
          (contesting5050 && botPlayer.stamina > 0.15) ||
          (distToBall > 160 && botPlayer.stamina > 0.38);
      }

      // Kick decision: aligned with aim vector, 2-click wall pinch, or safe clear
      if (distToBall <= kickReach + 4) {
        const kickDirX = (b.x - botPlayer.x) / Math.max(1, distToBall);
        const kickDirY = (b.y - botPlayer.y) / Math.max(1, distToBall);
        const align = kickDirX * gx + kickDirY * gy;
        const can2ClickWall =
          world.tick - b.lastWallBounceTick <= 16 &&
          b.lastWallKickerId === botPlayer.id &&
          b.lastKickTick <= b.lastWallBounceTick &&
          kickDirX < -0.05;
        const alignedAttack = kickDirX < -0.22 && align > 0.68;
        const safeClear = kickDirX < 0.08 && b.x > W - 260;

        if ((can2ClickWall || alignedAttack || safeClear) && this.kickPulseCooldown <= 0) {
          const goodShotLine =
            b.x < W * 0.68 &&
            kickDirX < -0.35 &&
            Math.abs(b.y + kickDirY * (b.x / Math.max(0.25, -kickDirX)) - H * 0.5) < 210;

          if ((goodShotLine || can2ClickWall) && botPlayer.charge >= 1 && botPlayer.stamina > 0.35) {
            wantSuperKick = true;
          } else {
            wantNormalKick = true;
          }
          this.kickPulseCooldown = can2ClickWall ? 0.20 : 0.26;
          this.kickHoldTicks = 2;
        }
      }
    }

    const dx = targetX - botPlayer.x;
    const dy = targetY - botPlayer.y;
    const dLen = Math.hypot(dx, dy);

    return {
      dx: dLen > 8 ? dx / dLen : 0,
      dy: dLen > 8 ? dy / dLen : 0,
      sprint: wantSprint,
      kickNormal: wantNormalKick || (this.kickHoldTicks > 0 && !wantSuperKick),
      kickSuper: wantSuperKick
    };
  }
}

return { SparringBot };
})();
modules.controller = (() => {
const { DT, physics, SPRINT_SECONDS } = modules.arena;
const { FIELD } = modules.config;
const { TacticalTeamAI } = modules.team_ai;
const { SparringBot } = modules.bot;

const W = FIELD.width;
const mirror = p => ({ ...p, x: W - p.x, vx: -p.vx });

function createController(format, human) {
  const team = new TacticalTeamAI();
  const duel = [new SparringBot(), new SparringBot()];
  let cornerTicks = 0;
  return (arena, input) => {
    const ball = { ...arena.ball, r: physics.BALL_RADIUS * W };
    const players = arena.players.map(p => ({ ...p, vx: p.vx * W, vy: p.vy * W, r: physics.PLAYER_RADIUS * W }));
    const world = {
      format, players, ball, tick: arena.tick,
      ballWallInset: physics.INSET * W,
      config: {
        kickGap: physics.RANGE * W / physics.REFERENCE - players[0].r - ball.r,
        wallBounceNormal: physics.WALL_BOUNCE[1], wallBounceTangent: physics.WALL_TANGENT_60HZ,
        playerMarginX: 0, playerMarginY: 0
      },
      getMovementSpeeds: p => ({ runPxS: p.runSpeed * W, sprintPxS: p.sprintSpeed * W, sprintDuration: SPRINT_SECONDS }),
      predictBallPath: arena.predictBallPath
    };
    const inCorner = Math.min(ball.x, W - ball.x) < 110 && Math.min(ball.y, FIELD.height - ball.y) < 110;
    cornerTicks = inCorner ? cornerTicks + 1 : 0;
    const commands = format === '3v3' ? team.computeAllInputs(world, DT, human ? players[0].id : null) : {};
    return players.map((p, i) => {
      if (human && i === 0) return input;
      let cmd = commands[p.id];
      if (format === '1v1') {
        // SparringBot attacks to the left in its local coordinates.
        cmd = i ? duel[i].computeInput(world, p, players[0], DT)
          : duel[i].computeInput({ ...world, ball: mirror(ball) }, mirror(p), mirror(players[1]), DT);
        if (!i) cmd.dx *= -1;
      }
      const action = cmd.kickSuper ? 'release' : cmd.kickNormal ? 'quick' : undefined;
      const distance = Math.hypot(p.x - ball.x, p.y - ball.y);
      // Break a repeated exchange against both walls by letting the defender clear.
      const attacking = p.team === 'blue' ? ball.x > W / 2 : ball.x < W / 2;
      if (attacking && cornerTicks > 150 && cornerTicks % 150 < 45 && distance < 170) {
        return { x: W / 2 - p.x, y: FIELD.height / 2 - p.y };
      }
      const unchallenged = players.every(o => o.team === p.team ||
        Math.hypot(o.x - ball.x, o.y - ball.y) > distance + 130);
      const charging = !action && (!cmd.sprint || unchallenged) && distance < 540 &&
        (ball.x - p.x) * (p.team === 'blue' ? 1 : -1) > 0;
      return { x: cmd.dx, y: cmd.dy, shift: cmd.sprint, charging, action };
    });
  };
}

return { createController };
})();
modules.match = (() => {
const { FIELD, PLAYER_MOVEMENT, PLAYER_RADIUS } = modules.config;
const { createArena, DT } = modules.arena;
const { SPRINT_MULTIPLIER } = modules.gameplay;
const { createController } = modules.controller;

const { width, height } = FIELD;

function player(team, name, presetId, x, y, {
  runSpeed = PLAYER_MOVEMENT.runSpeed,
  sprintSpeed = runSpeed * SPRINT_MULTIPLIER
} = {}) {
  return {
    team,
    name,
    presetId,
    x: width * x,
    y: height * y,
    r: PLAYER_RADIUS,
    runSpeed,
    sprintSpeed,
    vx: 0,
    vy: 0,
    sprintTrail: [],
    facingX: team === 'blue' ? 1 : -1,
    facingY: 0
  };
}

const formations = {
  '1v1': () => [
    player('blue', 'Игрок 1', 'buffon', 0.30, 0.5),
    player('red', 'Akashi', 'dida', 0.70, 0.5)
  ],
  '3v3': () => [
    player('blue', 'Offender', 'kerzhakov', 0.415, 0.50),
    player('blue', 'deepexsense', 'buffon', 0.365, 0.625),
    player('blue', 'ingannamorte', 'dida', 0.365, 0.375, { runSpeed: 0.102 }),
    player('red', 'Akashi', 'kerzhakov', 0.585, 0.50),
    player('red', 'Хенаро', 'buffon', 0.635, 0.375),
    player('red', 'Strдж', 'buffon', 0.635, 0.625)
  ]
};

const ticks = seconds => Math.round(seconds / DT);

function createMatch(format, human, seconds = 120, random = Math.random) {
  let control, arena;
  const match = {
    human, score: { red: 0, blue: 0 }, remaining: ticks(seconds),
    get seconds() { return Math.ceil(this.remaining * DT); },
    get arena() { return arena; },
    step
  };

  function kickoff() {
    const players = format === 'solo' ? formations['1v1']().slice(0, 1) : formations[format]();
    if (format === 'solo') players[0].x = width / 2 - 55;
    if (human) players[0].name = 'Вы';
    else if (format === '1v1') players[0].name = 'Offender';
    // Vary the approach angle without changing ball placement or shot strength.
    for (const p of players) p.approach = (random() - 0.5) * 0.36;
    arena = createArena(players);
    control = createController(format, human);
    match.phase = 'countdown';
    match.delay = ticks(3);
  }

  function step(input = {}) {
    if (match.phase === 'finished') return;
    if (match.phase !== 'playing') {
      if (match.phase === 'goal') {
        const inputs = format === 'solo' ? [input] : control(arena, input);
        arena.stepGoal(inputs);
      }
      if (--match.delay > 0) return;
      if (match.phase === 'goal') kickoff();
      else match.phase = 'playing';
      return;
    }
    const inputs = format === 'solo' ? [input] : control(arena, input);
    if (arena.tick < ticks(0.35)) {
      inputs.forEach((cmd, i) => {
        if ((!human || i) && cmd.x) cmd.y += arena.players[i].approach;
      });
    }
    const conceded = arena.step(inputs);
    if (conceded) {
      match.ownGoal = arena.ball.lastTouchedBy === conceded;
      match.scorer = conceded === 'blue' ? 'red' : 'blue';
      match.score[match.scorer]++;
      match.phase = 'goal';
      match.delay = ticks(3);
    }
    if (--match.remaining === 0) match.phase = 'finished';
  }
  kickoff();
  return match;
}

return { createMatch };
})();
const PRESETS = [
  {
    "id": "base",
    "key": "1",
    "name": "1 · База (текущий)",
    "short": "База (M=2, e=0, торец 0,68)",
    "M": 2,
    "e": 0.0,
    "wallEnd": 0.68,
    "wallSide": 0.77,
    "carryRangePx": 62,
    "carryRun": 0.10572193520888687,
    "ballRadiusPx": 9.8
  },
  {
    "id": "m6_e25",
    "key": "2",
    "name": "2 · M=6, e=0,25 + торец 0,76",
    "short": "M=6, e=0,25, торец 0,76, carry=50",
    "M": 6,
    "e": 0.25,
    "wallEnd": 0.76,
    "wallSide": 0.77,
    "carryRangePx": 50,
    "carryRun": 0.108,
    "ballRadiusPx": 9.8
  },
  {
    "id": "m8_e25",
    "key": "3",
    "name": "3 · M=8, e=0,25 + торец 0,76",
    "short": "M=8, e=0,25, торец 0,76, carry=50",
    "M": 8,
    "e": 0.25,
    "wallEnd": 0.76,
    "wallSide": 0.77,
    "carryRangePx": 50,
    "carryRun": 0.108,
    "ballRadiusPx": 9.8
  },
  {
    "id": "m6_e30",
    "key": "4",
    "name": "4 · M=6, e=0,30 + торец 0,77",
    "short": "M=6, e=0,30, торец 0,77, carry=50",
    "M": 6,
    "e": 0.3,
    "wallEnd": 0.77,
    "wallSide": 0.77,
    "carryRangePx": 50,
    "carryRun": 0.108,
    "ballRadiusPx": 9.8
  },
  {
    "id": "m6_e25_r118",
    "key": "5",
    "name": "5 · M=6, e=0,25 + R=11,8",
    "short": "M=6, e=0,25, R=11,8, торец 0,76",
    "M": 6,
    "e": 0.25,
    "wallEnd": 0.76,
    "wallSide": 0.77,
    "carryRangePx": 50,
    "carryRun": 0.108,
    "ballRadiusPx": 11.8
  }
];
function applyTuning(cfg) {
  modules.arena.physics.setWeightTuning(cfg);
  modules.gameplay.CARRY.run = cfg.carryRun;
}
function createFixedDisplayBall() {
  let ox = 0, oy = 0;
  return function fixedDisplayBall(previous, match, dt, damping) {
    const { ball, players, tick } = match.arena;
    if ((match.phase !== 'playing' && match.phase !== 'goal') || tick !== previous.tick + 1) {
      ox = 0; oy = 0;
      return ball;
    }
    if (ball.lastWallBounceTick === tick) {
      ox = 0; oy = 0;
      return ball;
    }
    const stepX = ball.x - previous.x;
    const stepY = ball.y - previous.y;
    const stepLen = Math.hypot(stepX, stepY);
    const travel = -Math.expm1(-damping * dt) / damping;
    const nextX = ball.vx * travel;
    const nextY = ball.vy * travel;
    const nextLen = Math.hypot(nextX, nextY);

    if (ball.lastKickTick === tick && nextLen > 1e-6) {
      let align = 1;
      if (stepLen > 1.5) {
        const cos = (stepX * nextX + stepY * nextY) / (stepLen * nextLen);
        align = Math.max(0, Math.min(1, cos / 0.5));
      }
      if (align > 0) {
        const dx = nextX - stepX;
        const dy = nextY - stepY;
        const dLen = Math.hypot(dx, dy);
        let scale = Math.min(0.33 * align, 4 / Math.max(1e-8, dLen));
        for (let i = 0; i < 10; i++) {
          if (!players.some(p => Math.hypot(ball.x + dx * scale - p.x, ball.y + dy * scale - p.y) < 42)) break;
          scale *= 0.7;
        }
        ox = dx * scale;
        oy = dy * scale;
      } else {
        ox = 0; oy = 0;
      }
    } else if (ox || oy) {
      if (stepLen > 1e-6 && (stepX * ox + stepY * oy) < 0) {
        ox = 0; oy = 0;
      } else {
        ox *= 0.55;
        oy *= 0.55;
        if (Math.hypot(ox, oy) < 0.05) {
          ox = 0; oy = 0;
        } else {
          let scale = 1;
          for (let i = 0; i < 10; i++) {
            if (!players.some(p => Math.hypot(ball.x + ox * scale - p.x, ball.y + oy * scale - p.y) < 42)) break;
            scale *= 0.7;
          }
          ox *= scale;
          oy *= scale;
        }
      }
    }
    if (!ox && !oy) return ball;
    return { ...ball, x: ball.x + ox, y: ball.y + oy };
  };
}
applyTuning(PRESETS[0]);

const physics = modules.arena.physics;
const { createMatch } = modules.match;
const { createArena, DT } = modules.arena;
const { displayBall, CARRY } = modules.gameplay;
const { FIELD } = modules.config;

export { modules, physics, applyTuning, createFixedDisplayBall, PRESETS, createMatch, createArena, displayBall, FIELD, DT, CARRY };
