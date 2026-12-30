// Lightweight 10 Hz + event-driven snapshot and player action log.
// Records snapshots during live play with zero neural-net work in the 60 Hz loop;
// actions and evaluation windows [beforeIdx, afterIdx] are resolved once at match end.
import { FIELD } from '../config.js';

const W = FIELD.width;
const H = FIELD.height;
const SAMPLE_STRIDE = 6; // 60 Hz / 6 = 10 Hz
const CARRY_MERGE_TICKS = 36; // 0.6 s consecutive touches -> single carry
const ACTION_LOOKAHEAD_TICKS = 48; // 0.8 s fallback horizon when no next action exists
const TURNOVER_LOOKAHEAD_TICKS = 150; // 2.5 s window to resolve pass reception or opponent interception
const GOAL_ATTRIBUTION_TICKS = 180; // 3.0 s max flight for terminal goal attribution

function makeSnapshot(tick, episodeId, ballSrc, players) {
  const list = new Array(players.length);
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    list[i] = {
      id: p.id,
      team: p.team,
      x: p.x,
      y: p.y,
      vx: (p.vx ?? 0) * W,
      vy: (p.vy ?? 0) * W,
      stamina: p.stamina ?? 1,
      kickLock: Boolean(p.kickLock),
      role: p.role ?? 'field'
    };
  }
  return {
    tick,
    episodeId,
    ball: {
      x: ballSrc.x,
      y: ballSrc.y,
      vx: ballSrc.vx ?? 0,
      vy: ballSrc.vy ?? 0
    },
    players: list
  };
}

function isInGoalCorridor(p, ball, ownGoalX) {
  const vx = ownGoalX - ball.x;
  const vy = H / 2 - ball.y;
  const len = Math.hypot(vx, vy);
  if (len < 10) return false;
  const ux = vx / len;
  const uy = vy / len;
  const rx = p.x - ball.x;
  const ry = p.y - ball.y;
  const along = rx * ux + ry * uy;
  if (along < -20 || along > len + 20) return false;
  const perp = Math.abs(rx * uy - ry * ux);
  return perp <= 135;
}

export function createActionLog() {
  const snapshots = [];
  const rawActions = [];
  const episodes = [];
  const activity = new Map();

  let episodeId = 0;
  let liveTicks = 0;
  let lastKickoffTick = -1;
  let openCarry = null;
  let lastPos = new Map();
  let teamLastTouch = null;

  function ensureActivity(p) {
    let a = activity.get(p.id);
    if (!a) {
      a = {
        id: p.id,
        team: p.team,
        distancePx: 0,
        activeTicks: 0,
        offBallCoverTicks: 0,
        defPressureTicks: 0
      };
      activity.set(p.id, a);
    }
    return a;
  }

  function pushSnapshot(snap) {
    const idx = snapshots.length;
    snapshots.push(snap);
    return idx;
  }

  function closeOpenCarry() {
    openCarry = null;
  }

  function onKickoff(players = []) {
    closeOpenCarry();
    episodeId++;
    lastKickoffTick = -1;
    teamLastTouch = null;
    lastPos = new Map();
    for (const p of players) {
      ensureActivity(p);
      lastPos.set(p.id, { x: p.x, y: p.y });
    }
    episodes.push({
      episodeId,
      startSnapIdx: snapshots.length,
      endSnapIdx: snapshots.length,
      goal: null
    });
  }

  function currentEpisode() {
    if (!episodes.length) {
      episodes.push({
        episodeId: ++episodeId,
        startSnapIdx: snapshots.length,
        endSnapIdx: snapshots.length,
        goal: null
      });
    }
    return episodes[episodes.length - 1];
  }

  function updateActivity(arena) {
    const players = arena.players;
    const ball = arena.ball;
    if (!players || !players.length) return;

    // Track movement distance and defensive off-ball positioning.
    const ballInBlueHalf = ball.x < W * 0.52;
    const ballInRedHalf = ball.x > W * 0.48;

    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const a = ensureActivity(p);
      const prev = lastPos.get(p.id);
      if (prev) {
        const stepDist = Math.hypot(p.x - prev.x, p.y - prev.y);
        if (stepDist < 120) a.distancePx += stepDist;
        if (stepDist > 0.25) a.activeTicks++;
      }
      lastPos.set(p.id, { x: p.x, y: p.y });

      const underPressure = p.team === 'blue'
        ? (ballInBlueHalf && teamLastTouch !== 'blue')
        : (ballInRedHalf && teamLastTouch !== 'red');
      if (underPressure) {
        a.defPressureTicks++;
        const ownGoalX = p.team === 'blue' ? 0 : W;
        const distBall = Math.hypot(p.x - ball.x, p.y - ball.y);
        if (distBall > 68 && isInGoalCorridor(p, ball, ownGoalX)) {
          a.offBallCoverTicks++;
        }
      }
    }
  }

  function onStep(events, arena, flags = {}) {
    if (!events || !arena) return;
    liveTicks++;
    const ep = currentEpisode();
    const tick = events.tick ?? arena.tick ?? liveTicks;
    const players = arena.players || [];
    const kicks = events.kicks || [];
    const contactId = events.contactPlayerId ?? null;
    const saveIds = flags.saveIds;
    const interceptionIds = flags.interceptionIds;

    const hasEvent = kicks.length > 0 || Boolean(contactId) || Boolean(events.concedingTeam);
    const isPeriodic = lastKickoffTick < 0 || (tick - lastKickoffTick) % SAMPLE_STRIDE === 0;
    if (lastKickoffTick < 0) lastKickoffTick = tick;

    updateActivity(arena);

    if (!hasEvent && !isPeriodic) return;

    let beforeIdx = -1;
    if (hasEvent && events.ballBefore) {
      beforeIdx = pushSnapshot(makeSnapshot(tick, ep.episodeId, events.ballBefore, players));
    }
    const afterBall = events.ballAfter ?? arena.ball;
    const afterIdx = pushSnapshot(makeSnapshot(tick, ep.episodeId, afterBall, players));
    if (beforeIdx < 0) beforeIdx = afterIdx;
    ep.endSnapIdx = afterIdx;

    const byId = new Map(players.map(p => [p.id, p]));
    const kickedIds = new Set();

    for (let i = 0; i < kicks.length; i++) {
      const k = kicks[i];
      kickedIds.add(k.playerId);
      const isSave = Boolean(saveIds && saveIds.has(k.playerId));
      const isInterception = Boolean(interceptionIds && interceptionIds.has(k.playerId));
      const prevTeam = teamLastTouch;
      teamLastTouch = k.team;

      // Close any open carry (if same player, carry ends cleanly right before this kick).
      if (openCarry) {
        if (openCarry.playerId === k.playerId) {
          openCarry.endTick = tick;
          openCarry.postContactIdx = beforeIdx;
        }
        closeOpenCarry();
      }

      let type = 'kick';
      if (isSave) type = 'save';
      else if (isInterception) type = 'interception';

      rawActions.push({
        id: rawActions.length,
        episodeId: ep.episodeId,
        playerId: k.playerId,
        team: k.team,
        type,
        startTick: tick,
        endTick: tick,
        beforeIdx,
        postContactIdx: afterIdx,
        afterIdx: -1,
        isKick: true,
        isSave,
        isInterception,
        wasRegain: Boolean(prevTeam && prevTeam !== k.team),
        terminalGoal: null
      });
    }

    if (contactId && !kickedIds.has(contactId)) {
      const cp = byId.get(contactId);
      if (cp) {
        const isSave = Boolean(saveIds && saveIds.has(contactId));
        const isInterception = Boolean(interceptionIds && interceptionIds.has(contactId));
        const prevTeam = teamLastTouch;
        teamLastTouch = cp.team;

        const canMergeCarry =
          !isSave &&
          !isInterception &&
          openCarry &&
          openCarry.episodeId === ep.episodeId &&
          openCarry.playerId === contactId &&
          tick - openCarry.endTick <= CARRY_MERGE_TICKS;

        if (canMergeCarry) {
          openCarry.endTick = tick;
          openCarry.postContactIdx = afterIdx;
          openCarry.touchCount++;
        } else {
          closeOpenCarry();
          let type = 'carry';
          if (isSave) type = 'save';
          else if (isInterception) type = 'interception';

          const action = {
            id: rawActions.length,
            episodeId: ep.episodeId,
            playerId: contactId,
            team: cp.team,
            type,
            startTick: tick,
            endTick: tick,
            beforeIdx,
            postContactIdx: afterIdx,
            afterIdx: -1,
            isKick: false,
            isSave,
            isInterception,
            wasRegain: Boolean(prevTeam && prevTeam !== cp.team),
            touchCount: 1,
            terminalGoal: null
          };
          rawActions.push(action);
          if (type === 'carry') openCarry = action;
        }
      }
    }
  }

  function onGoal(concedingTeam, arena, goalRecord = null) {
    closeOpenCarry();
    const ep = currentEpisode();
    const scoringTeam = concedingTeam === 'blue' ? 'red' : 'blue';
    const tick = arena?.tick ?? liveTicks;
    ep.goal = {
      scoringTeam,
      concedingTeam,
      tick,
      kind: goalRecord?.kind ?? 'goal',
      scorerId: goalRecord?.scorerId ?? null,
      ownGoalPlayerId: goalRecord?.ownGoalPlayerId ?? null
    };
  }

  function findSnapshotAtOrAfter(ep, targetTick, fallbackIdx) {
    let bestIdx = fallbackIdx;
    for (let i = ep.startSnapIdx; i <= ep.endSnapIdx && i < snapshots.length; i++) {
      const s = snapshots[i];
      if (s.episodeId !== ep.episodeId) continue;
      bestIdx = i;
      if (s.tick >= targetTick) return i;
    }
    return bestIdx;
  }

  function finalize() {
    const epMap = new Map(episodes.map(e => [e.episodeId, e]));
    const resolved = rawActions.map(a => ({ ...a }));

    for (let i = 0; i < resolved.length; i++) {
      const act = resolved[i];
      const ep = epMap.get(act.episodeId);
      const next = i + 1 < resolved.length && resolved[i + 1].episodeId === act.episodeId
        ? resolved[i + 1]
        : null;
      const horizonTick = act.endTick + ACTION_LOOKAHEAD_TICKS;

      if (next && next.startTick - act.endTick <= TURNOVER_LOOKAHEAD_TICKS) {
        if (next.team === act.team || next.isSave) {
          // Teammate reception, self-continuation (carry -> kick), or forced save:
          // evaluate at the state immediately before the next action.
          act.afterIdx = next.beforeIdx !== act.beforeIdx ? next.beforeIdx : act.postContactIdx;
        } else {
          // Opponent intercepted or won the ball (not a save): evaluate after
          // opponent's contact so kicking straight into an opponent does not get
          // credited with phantom forward-flight value.
          act.afterIdx = next.postContactIdx;
          if (act.type === 'carry' || act.type === 'kick') {
            act.lostPossession = true;
          }
        }
      } else if (ep?.goal && ep.goal.tick - act.endTick <= GOAL_ATTRIBUTION_TICKS) {
        // Last action before goal within flight window -> terminal goal outcome.
        act.afterIdx = ep.endSnapIdx;
        act.terminalGoal = {
          scoringTeam: ep.goal.scoringTeam,
          concedingTeam: ep.goal.concedingTeam,
          kind: ep.goal.kind
        };
      } else if (ep) {
        act.afterIdx = findSnapshotAtOrAfter(ep, horizonTick, ep.endSnapIdx);
      } else {
        act.afterIdx = act.postContactIdx;
      }

      if (act.afterIdx < 0 || act.afterIdx >= snapshots.length) {
        act.afterIdx = act.postContactIdx;
      }
    }

    return {
      snapshots,
      actions: resolved,
      activity,
      liveTicks
    };
  }

  return {
    onKickoff,
    onStep,
    onGoal,
    finalize,
    getSnapshots: () => snapshots,
    getActions: () => rawActions,
    getActivity: () => activity,
    getLiveTicks: () => liveTicks
  };
}
