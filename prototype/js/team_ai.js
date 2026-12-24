import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';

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
export class TacticalTeamAI {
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
        if (p.role === 'defender') cost -= 45;
      } else if (slot === 'support') {
        if (p.presetId === 'kerzhakov') cost -= 18;
      }
      return cost;
    };

    if (teamPlayers.length === 2) {
      const s0 = slotNames[0];
      const s1 = inOwnDefense ? 'nearPost' : (incomingThreat ? 'anchor' : 'support');
      const human = humanControlledId ? teamPlayers.find((p) => p.id === humanControlledId) : null;
      if (human) {
        const bot = teamPlayers.find((p) => p.id !== human.id);
        let d0 = Math.hypot(human.x - slotAnchors[s0].x, human.y - slotAnchors[s0].y);
        let d1 = Math.hypot(human.x - slotAnchors[s1].x, human.y - slotAnchors[s1].y);
        if (s0 === 'presser' && Math.hypot(human.x - b.x, human.y - b.y) < 165) d0 -= 90;
        if ((s1 === 'nearPost' || s1 === 'anchor') && Math.abs(human.x - ownGoalX) < 180) d1 -= 95;
        if (d0 <= d1) {
          roles.set(human.id, s0);
          roles.set(bot.id, s1);
        } else {
          roles.set(human.id, s1);
          roles.set(bot.id, s0);
        }
        return roles;
      }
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
    const path = (world.format === '3v3' || world.format === '2v2') && b.speed > (nearGoalLine ? 2.5 : 22)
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
