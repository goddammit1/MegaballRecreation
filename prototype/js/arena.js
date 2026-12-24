import * as solver from '../../lab/physics.js';
import { FIELD, PLAYER_RADIUS, BALL_RADIUS, GOAL_TOP, GOAL_BOTTOM } from './config.js';
import { stepPlayerMovement } from './player_movement.js';
import {
  SPRINT_SECONDS,
  RECOVERY_SECONDS,
  QUICK_KICK,
  END_WALL_BOUNCE,
  DEDUP_KICK_NET_GAIN,
  CONTACT_PRESETS,
  DEFAULT_CONTACT_PRESET,
} from './gameplay.js';

export const physics = solver.default ?? globalThis.CourtPhysics;
export const DT = physics.DT;
const { width, height } = FIELD;
export { SPRINT_SECONDS };
export function createGoal(ballRadiusPx = CONTACT_PRESETS[DEFAULT_CONTACT_PRESET].ballRadiusPx) {
  const clearance = (FIELD.postRadius + ballRadiusPx) / width;
  return {
    top: GOAL_TOP / width, bottom: GOAL_BOTTOM / width,
    endInset: 19 / physics.REFERENCE,
    endBounce: END_WALL_BOUNCE,
    offset: FIELD.postOffset / width,
    postRadius: FIELD.postRadius / width,
    clearance,
    netDepth: (FIELD.postOffset + FIELD.goalDepth - ballRadiusPx) / width,
    sideInset: Math.sqrt(clearance ** 2 - (FIELD.postOffset / width) ** 2),
    playerNetDepth: (FIELD.postOffset + FIELD.goalDepth - PLAYER_RADIUS) / width,
    playerSideInset: (FIELD.postRadius + PLAYER_RADIUS) / width
  };
}
export const goal = createGoal();

function move(p, { x = 0, y = 0, shift, charging, action, quick, release }, ball, carryRange, carryConfig, preventDoubleKick = false, arenaGoal = null) {
  if (!shift) p.sprintLocked = false;
  const sprint = shift && !p.sprintLocked && !charging && Boolean(x || y);
  if (sprint) {
    p.stamina -= DT / SPRINT_SECONDS;
    if (p.stamina < 1e-10) {
      p.stamina = 0;
      p.sprintLocked = true;
    }
  } else p.stamina = Math.min(1, p.stamina + DT / RECOVERY_SECONDS);

  const carrying = ball && Math.hypot(p.x - ball.x, p.y - ball.y) <= carryRange
    && x * (ball.x - p.x) + y * (ball.y - p.y) > 0;

  // The keyboard sends edges, the controller sends an explicit kick type.
  const wantQuick = quick || action === 'quick';
  const wantRelease = release || action === 'release';
  const heldQuick = preventDoubleKick && wantQuick && charging && !wantRelease;
  const full = p.charge >= 1 && (wantRelease || heldQuick);

  // A release can be followed by a fresh E press even within the same tick.
  // Only a successful Space hit during an ongoing hold consumes that hold.
  if (preventDoubleKick && (!charging || wantRelease)) p.chargeConsumed = false;
  const activeCharge = charging && !(preventDoubleKick && p.chargeConsumed);
  const priorCharge = wantRelease ? 0 : p.charge;
  p.charge = activeCharge ? Math.min(1, priorCharge + DT) : 0;
  p.kickRing = activeCharge ? (p.charge >= 1 ? 'super' : 'normal') : null;
  stepPlayerMovement(p, x, y, sprint, DT, 0, carrying, activeCharge, carryConfig, arenaGoal);

  if (!wantQuick && !wantRelease) return null;
  return {
    strength: full ? physics.KICK * 1.3 : wantQuick ? QUICK_KICK : physics.KICK,
    kind: full ? 'super' : wantQuick ? 'quick' : 'release',
    consumeHold: heldQuick
  };
}

export function createArena(players, options = {}) {
  const contactPreset = typeof options.contact === 'string'
    ? (CONTACT_PRESETS[options.contact] ?? CONTACT_PRESETS[DEFAULT_CONTACT_PRESET])
    : (options.contact ?? CONTACT_PRESETS[DEFAULT_CONTACT_PRESET]);
  const preventDoubleKick = Boolean(options.preventDoubleKick);
  // Use the same inclusive boundary and tolerance as physics.kickBall.
  const kickRangePx = (physics.RANGE + 1e-9) * width / physics.REFERENCE;
  const arenaGoal = createGoal(contactPreset.ballRadiusPx);
  const carryConfig = { run: contactPreset.carryRun, charge: contactPreset.carryCharge };
  const carryRange = contactPreset.carryRangePx * width / physics.REFERENCE;
  const state = {
    ball: { position: [0.5, height / (2 * width)], velocity: [0, 0], goal: arenaGoal },
    contact: {
      restitution: contactPreset.restitution,
      playerInverseMass: contactPreset.playerInverseMass,
      separation: physics.PLAYER_RADIUS + contactPreset.ballRadiusPx / physics.REFERENCE,
      dedupKickNetGain: options.dedupKickNetGain ?? DEDUP_KICK_NET_GAIN
    },
    ballContacts: preventDoubleKick ? new Set() : null,
    extents: [1, height / width], range: physics.RANGE, rebounds: 0
  };
  const ball = { x: width / 2, y: height / 2, r: BALL_RADIUS, vx: 0, vy: 0, speed: 0,
    lastKickTick: -Infinity, lastWallBounceTick: -Infinity };
  const bodies = players.map((p, i) => {
    Object.assign(p, { id: p.team + i, stamina: 1, charge: 0 });
    if (preventDoubleKick) {
      p.chargeConsumed = false;
      p.kickLock = null;
    }
    return { id: p.id, inset: 0, position: [0, 0], velocity: [0, 0] };
  });
  let tick = 0;
  let lastStepEvents = null;

  function predictBallPath(dt, count, stride) {
    const copy = { ball: { position: [...state.ball.position], velocity: [...state.ball.velocity], goal: arenaGoal }, rebounds: 0 };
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

  function updateKickLocks(rebounded) {
    if (!preventDoubleKick) return;
    const bx = state.ball.position[0] * width;
    const by = state.ball.position[1] * width;
    const contacts = state.ballContacts;
    for (const [i, p] of players.entries()) {
      if (!p.kickLock) continue;
      const otherTouched = contacts.size > 1 || (contacts.size === 1 && !contacts.has(bodies[i]));
      const outOfRange = Math.hypot(p.x - bx, p.y - by) > kickRangePx;
      if (rebounded || state.rebounds !== p.kickLock.reboundsAtKick || otherTouched || outOfRange) {
        p.kickLock = null;
      }
    }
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

  function applyKicks(requests, afterGoal) {
    const kickEvents = [];
    const actors = [];
    for (const [i, p] of players.entries()) {
      if (p.strikeFlash && (p.strikeFlash.progress += DT / 0.16) >= 1) p.strikeFlash = null;
      if (requests[i] || state.lastContact === p.id) actors.push(i);
    }

    // Keep the original addition order and touch history even in a shuffled replay.
    // Standalone arenas without a match roster use the resolved positions.
    if (preventDoubleKick && actors.length > 1) {
      actors.sort((i, j) => {
        const a = players[i], b = players[j];
        return (a.rosterIndex ?? -1) - (b.rosterIndex ?? -1) || a.x - b.x || a.y - b.y;
      });
    }
    for (const i of actors) {
      const p = players[i];
      if (!afterGoal && state.lastContact === p.id) ball.lastTouchedBy = p.team;
      const req = requests[i];
      if (!req || (!afterGoal && state.concedingTeam) || (preventDoubleKick && p.kickLock)) continue;
      const preVx = state.ball.velocity[0] * width;
      const preVy = state.ball.velocity[1] * width;
      physics.kickBall(state, bodies[i], req.strength);
      if (!state.kick.hit) continue;

      p.strikeFlash = { kind: req.kind === 'super' ? 'super' : 'normal', progress: 0 };
      ball.lastKickTick = tick;
      ball.lastKickPlayerId = p.id;
      if (preventDoubleKick) {
        p.kickLock = { tick, reboundsAtKick: state.rebounds };
        if (req.consumeHold) {
          p.charge = 0;
          p.kickRing = null;
          p.chargeConsumed = true;
        }
      }
      if (!afterGoal) {
        ball.lastTouchedBy = p.team;
        kickEvents.push({
          playerId: p.id,
          team: p.team,
          kind: req.kind,
          preVx,
          preVy,
          postVx: state.ball.velocity[0] * width,
          postVy: state.ball.velocity[1] * width,
          playerX: p.x,
          playerY: p.y,
          ballX: state.ball.position[0] * width,
          ballY: state.ball.position[1] * width
        });
      }
    }

    // A hit unlocks earlier kickers for the next tick. Simultaneous kickers
    // all keep their own lock, regardless of iteration order.
    if (preventDoubleKick && ball.lastKickTick === tick) {
      for (const p of players) {
        if (p.kickLock && p.kickLock.tick !== tick) p.kickLock = null;
      }
    }
    return kickEvents;
  }

  function advance(inputs, afterGoal) {
    if (!Array.isArray(inputs)) inputs = [inputs];
    const ballBefore = { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy };
    tick++;
    const requests = players.map((p, i) => move(p, inputs[i] ?? {}, ball, carryRange, carryConfig, preventDoubleKick, arenaGoal));
    syncBodies();
    const before = state.rebounds;
    if (afterGoal) {
      // The score is locked, but the players and elastic net are still live.
      physics.advanceBall(state, DT, state.extents, true);
      physics.solveContacts(state, bodies, true);
    } else {
      physics.stepArena(state, bodies, 0);
    }
    syncPlayers();
    const rebounded = state.rebounds !== before;
    if (rebounded) {
      ball.lastWallBounceTick = tick;
      ball.lastWallKickerId = ball.lastKickPlayerId;
    }
    updateKickLocks(rebounded);
    const kickEvents = applyKicks(requests, afterGoal);
    if (afterGoal) {
      syncBall();
      return;
    }
    if (state.goalRemainder > 0) {
      physics.advanceBall(state, state.goalRemainder, state.extents, true);
      state.goalRemainder = 0;
      physics.solveContacts(state, bodies, true);
      syncPlayers();
    }
    syncBall();
    lastStepEvents = {
      tick,
      ballBefore,
      ballAfter: { x: ball.x, y: ball.y, vx: ball.vx, vy: ball.vy },
      rebounded,
      contactPlayerId: state.lastContact,
      kicks: kickEvents,
      concedingTeam: state.concedingTeam ?? null
    };
    return state.concedingTeam;
  }

  function syncBall() {
    ball.x = state.ball.position[0] * width;
    ball.y = state.ball.position[1] * width;
    ball.vx = state.ball.velocity[0] * width;
    ball.vy = state.ball.velocity[1] * width;
    ball.speed = Math.hypot(ball.vx, ball.vy);
  }
  return {
    players,
    ball,
    ballRadius: contactPreset.ballRadiusPx,
    carryRange,
    step: inputs => advance(inputs, false),
    stepGoal: inputs => advance(inputs, true),
    afterGoal: () => advance([], true),
    predictBallPath,
    get lastStepEvents() { return lastStepEvents; },
    get tick() { return tick; }
  };
}
