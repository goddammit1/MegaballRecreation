import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';
import { createRatingEngine } from './rating/index.js';

const W = FIELD.width;
const CONTROL_WINDOW_TICKS = 18;
const ASSIST_WINDOW_TICKS = 360;
const OWN_GOAL_WINDOW_TICKS = 240;
const SAVE_COOLDOWN_TICKS = 48;
const INTERCEPT_COOLDOWN_TICKS = 72;

function isOnTarget(ball, targetTeam) {
  const speed = Math.hypot(ball.vx, ball.vy);
  if (speed <= 170) return false;
  const ownGoalX = targetTeam === 'blue' ? 0 : W;
  const towardDir = targetTeam === 'blue' ? -1 : 1;
  if (ball.vx * towardDir <= 40) return false;
  if (Math.abs(ownGoalX - ball.x) >= 780) return false;
  const t = (ownGoalX - ball.x) / ball.vx;
  if (t <= 0) return false;
  const projY = ball.y + ball.vy * t;
  return projY >= GOAL_TOP - 8 && projY <= GOAL_BOTTOM + 8;
}

function isTowardOwnGoal(kick) {
  const attackDir = kick.team === 'blue' ? 1 : -1;
  if (kick.postVx * (-attackDir) <= 70) return false;
  const ownGoalX = kick.team === 'blue' ? 0 : W;
  const t = (ownGoalX - kick.ballX) / kick.postVx;
  if (t <= 0) return false;
  const projY = kick.ballY + kick.postVy * t;
  return projY >= GOAL_TOP - 45 && projY <= GOAL_BOTTOM + 45;
}

function noOppWithin(players, team, x, y, radius) {
  for (const p of players) {
    if (p.team !== team && Math.hypot(p.x - x, p.y - y) < radius) return false;
  }
  return true;
}

export function createMatchStats(initialPlayers = [], options = {}) {
  const playerStats = new Map();
  const goalsLog = [];
  const ratingEngine = createRatingEngine(options);
  let activeEpisode = null;
  let ownGoalCandidate = null;
  let recentByTeam = { blue: [], red: [] };
  let control = { playerId: null, team: null, ticks: 0, controlled: false };
  let lastControlByPlayer = new Map();
  let lastBallTeam = null;
  let saveCd = new Map();
  let interceptCd = new Map();

  function ensurePlayer(p) {
    let entry = playerStats.get(p.id);
    if (!entry) {
      entry = {
        id: p.id,
        name: p.name,
        team: p.team,
        presetId: p.presetId ?? null,
        role: p.role ?? 'field',
        goals: 0,
        assists: 0,
        preAssists: 0,
        saves: 0,
        interceptions: 0,
        ownGoals: 0,
        touches: 0,
        kicks: 0,
        defensiveCovers: 0
      };
      playerStats.set(p.id, entry);
    } else {
      entry.name = p.name;
      entry.team = p.team;
      entry.presetId = p.presetId ?? entry.presetId;
      entry.role = p.role ?? entry.role;
    }
    return entry;
  }

  for (const p of initialPlayers) ensurePlayer(p);

  function resetEpisodeState() {
    activeEpisode = null;
    ownGoalCandidate = null;
    recentByTeam = { blue: [], red: [] };
    control = { playerId: null, team: null, ticks: 0, controlled: false };
    lastControlByPlayer = new Map();
    lastBallTeam = null;
  }

  function onKickoff(players) {
    for (const p of players) ensurePlayer(p);
    resetEpisodeState();
    ratingEngine.onKickoff(players);
  }

  function trimRecent(team, tick) {
    recentByTeam[team] = recentByTeam[team].filter(item => tick - item.tick <= ASSIST_WINDOW_TICKS);
  }

  function recordRecentTouch(team, playerId, tick, viaKick) {
    trimRecent(team, tick);
    recentByTeam[team].push({ playerId, tick, viaKick });
  }

  function updatePossession(events, arena) {
    const players = arena.players;
    const ball = arena.ball;
    if (!players.length) return;

    let nearest = null;
    let nearestDist = Infinity;
    for (const p of players) {
      const d = Math.hypot(p.x - ball.x, p.y - ball.y);
      if (d < nearestDist) {
        nearestDist = d;
        nearest = p;
      }
    }
    if (!nearest) return;

    let oppDist = Infinity;
    for (const p of players) {
      if (p.team !== nearest.team) {
        const d = Math.hypot(p.x - nearest.x, p.y - nearest.y);
        if (d < oppDist) oppDist = d;
      }
    }

    const relSpeed = Math.hypot(ball.vx - nearest.vx * W, ball.vy - nearest.vy * W);
    const touchedByOther = Boolean(events.contactPlayerId && events.contactPlayerId !== nearest.id) ||
      events.kicks.some(k => k.playerId !== nearest.id);

    if (touchedByOther || nearestDist > 72) {
      control = { playerId: null, team: null, ticks: 0, controlled: false };
    } else if ((events.contactPlayerId === nearest.id || nearestDist <= 58) && relSpeed < 220 && oppDist > 75) {
      if (control.playerId === nearest.id) {
        control.ticks++;
      } else {
        control = { playerId: nearest.id, team: nearest.team, ticks: 1, controlled: false };
      }
      if (
        control.ticks >= 8 ||
        (ball.speed < 140 && oppDist > 95 && control.ticks >= 4) ||
        (ball.speed < 70 && nearestDist <= 64 && control.ticks >= 3)
      ) {
        control.controlled = true;
      }
    } else if (control.playerId === nearest.id && (relSpeed >= 260 || oppDist <= 65)) {
      control = { playerId: null, team: null, ticks: 0, controlled: false };
    }

    if (control.controlled && control.playerId) {
      lastControlByPlayer.set(control.playerId, events.tick);
    }
  }

  function hasRecentControl(playerId, preVx, preVy, x, y, team, players, tick) {
    const lastTick = lastControlByPlayer.get(playerId);
    if (lastTick !== undefined && tick - lastTick <= CONTROL_WINDOW_TICKS) return true;
    return Math.hypot(preVx, preVy) < 160 && noOppWithin(players, team, x, y, 95);
  }

  function onStep(events, arena) {
    if (!events) return;
    const players = arena.players;
    for (const p of players) ensurePlayer(p);

    const prevBallTeam = lastBallTeam;
    const byId = new Map(players.map(p => [p.id, p]));
    const kickedIds = new Set(events.kicks.map(k => k.playerId));

    updatePossession(events, arena);

    for (const k of events.kicks) {
      const st = playerStats.get(k.playerId);
      if (st) {
        st.kicks++;
        st.touches++;
      }
      const attackDir = k.team === 'blue' ? 1 : -1;
      const hadControl = hasRecentControl(
        k.playerId, k.preVx, k.preVy, k.ballX, k.ballY, k.team, players, events.tick
      );
      const towardOwn = isTowardOwnGoal(k);

      if (hadControl && towardOwn) {
        ownGoalCandidate = { playerId: k.playerId, team: k.team, tick: events.tick };
        activeEpisode = null;
      } else if (!towardOwn) {
        if (ownGoalCandidate && (k.team !== ownGoalCandidate.team || k.postVx * attackDir > 60)) {
          ownGoalCandidate = null;
        }
        if (!activeEpisode || activeEpisode.team !== k.team) {
          if (!activeEpisode || hadControl || k.postVx * attackDir > 110) {
            activeEpisode = { team: k.team, initiatorId: k.playerId, startTick: events.tick, viaKick: true };
          }
        } else if (k.playerId !== activeEpisode.initiatorId && k.postVx * attackDir > 40) {
          activeEpisode.initiatorId = k.playerId;
        }
        recordRecentTouch(k.team, k.playerId, events.tick, true);
      }

      lastBallTeam = k.team;
    }

    if (events.contactPlayerId && !kickedIds.has(events.contactPlayerId)) {
      const cp = byId.get(events.contactPlayerId);
      if (cp) {
        const st = playerStats.get(cp.id);
        if (st) st.touches++;
        const hadControl = hasRecentControl(
          cp.id, events.ballBefore.vx, events.ballBefore.vy,
          events.ballBefore.x, events.ballBefore.y, cp.team, players, events.tick
        );
        const attackDir = cp.team === 'blue' ? 1 : -1;
        if (!activeEpisode) {
          if (hadControl && events.ballAfter.vx * attackDir > 20) {
            activeEpisode = { team: cp.team, initiatorId: cp.id, startTick: events.tick, viaKick: false };
          }
        }
        if (cp.team === activeEpisode?.team && hadControl) {
          recordRecentTouch(cp.team, cp.id, events.tick, false);
        }
        lastBallTeam = cp.team;
      }
    }

    // Saves & Interceptions on players who touched or kicked the ball this tick
    const actors = new Set([...kickedIds]);
    if (events.contactPlayerId) actors.add(events.contactPlayerId);
    const saveIds = new Set();
    const interceptionIds = new Set();
    for (const actorId of actors) {
      const actor = byId.get(actorId);
      if (!actor) continue;
      const st = playerStats.get(actorId);
      if (!st) continue;
      const attackerTeam = activeEpisode?.team ?? prevBallTeam;
      if (
        attackerTeam &&
        attackerTeam !== actor.team &&
        isOnTarget(events.ballBefore, actor.team) &&
        !isOnTarget(events.ballAfter, actor.team) &&
        events.concedingTeam !== actor.team &&
        events.tick - (saveCd.get(actorId) ?? -999) >= SAVE_COOLDOWN_TICKS
      ) {
        st.saves++;
        saveCd.set(actorId, events.tick);
        saveIds.add(actorId);
      } else if (
        prevBallTeam &&
        prevBallTeam !== actor.team &&
        (Math.hypot(events.ballBefore.vx, events.ballBefore.vy) > 110 || !noOppWithin(players, actor.team, actor.x, actor.y, 90)) &&
        events.tick - (interceptCd.get(actorId) ?? -999) >= INTERCEPT_COOLDOWN_TICKS
      ) {
        const clearDir = actor.team === 'blue' ? 1 : -1;
        const slowed = Math.hypot(events.ballAfter.vx, events.ballAfter.vy) < Math.hypot(events.ballBefore.vx, events.ballBefore.vy) * 0.7;
        if (events.ballAfter.vx * clearDir > -40 || slowed) {
          st.interceptions++;
          interceptCd.set(actorId, events.tick);
          interceptionIds.add(actorId);
        }
      }
    }

    ratingEngine.onStep(events, arena, { saveIds, interceptionIds });

    // Clear active episode if defending team gains confirmed control or clears ball safely away from own goal
    if (activeEpisode) {
      const defTeam = activeEpisode.team === 'blue' ? 'red' : 'blue';
      const defOwnGoalX = defTeam === 'blue' ? 0 : W;
      const defClearDir = defTeam === 'blue' ? 1 : -1;
      const cleared = Math.abs(arena.ball.x - defOwnGoalX) > 340 && arena.ball.vx * defClearDir > 120;
      const controlledByDef = control.controlled && control.team === defTeam;
      if (cleared || controlledByDef) {
        activeEpisode = null;
      }
    }
  }

  function onGoal(concedingTeam, arena, matchInfo = {}) {
    const scoringTeam = concedingTeam === 'blue' ? 'red' : 'blue';
    const byId = new Map(arena.players.map(p => [p.id, p]));
    const tick = arena.tick;

    let kind = 'team_goal';
    let scorerId = null;
    let scorerName = null;
    let assistId = null;
    let assistName = null;
    let preAssistId = null;
    let ownGoalPlayerId = null;
    let ownGoalPlayerName = null;

    if (activeEpisode && activeEpisode.team === scoringTeam) {
      kind = 'goal';
      scorerId = activeEpisode.initiatorId;
      const scorer = byId.get(scorerId);
      scorerName = scorer?.name ?? playerStats.get(scorerId)?.name ?? null;
      const scorerStat = playerStats.get(scorerId);
      if (scorerStat) scorerStat.goals++;

      trimRecent(scoringTeam, tick);
      const history = recentByTeam[scoringTeam];
      for (let i = history.length - 1; i >= 0; i--) {
        const cand = history[i];
        if (cand.playerId !== scorerId) {
          if (!assistId) {
            assistId = cand.playerId;
            assistName = byId.get(assistId)?.name ?? playerStats.get(assistId)?.name ?? null;
            const assistStat = playerStats.get(assistId);
            if (assistStat) assistStat.assists++;
          } else if (cand.playerId !== assistId && !preAssistId) {
            preAssistId = cand.playerId;
            const preStat = playerStats.get(preAssistId);
            if (preStat) preStat.preAssists++;
            break;
          }
        }
      }
    } else if (
      ownGoalCandidate &&
      ownGoalCandidate.team === concedingTeam &&
      tick - ownGoalCandidate.tick <= OWN_GOAL_WINDOW_TICKS
    ) {
      kind = 'own_goal';
      ownGoalPlayerId = ownGoalCandidate.playerId;
      ownGoalPlayerName = byId.get(ownGoalPlayerId)?.name ?? playerStats.get(ownGoalPlayerId)?.name ?? null;
      const ogStat = playerStats.get(ownGoalPlayerId);
      if (ogStat) ogStat.ownGoals++;
    }

    const record = {
      kind,
      scoringTeam,
      concedingTeam,
      scorerId,
      scorerName,
      assistId,
      assistName,
      preAssistId,
      ownGoalPlayerId,
      ownGoalPlayerName,
      tick,
      seconds: matchInfo.seconds ?? 0,
      overtime: Boolean(matchInfo.overtime)
    };
    goalsLog.push(record);
    ratingEngine.onGoal(concedingTeam, arena, record);
    return record;
  }

  function getPlayerStats() {
    return Array.from(playerStats.values(), s => ({ ...s }));
  }

  function getSummary(score, players = [], meta = {}) {
    for (const p of players) ensurePlayer(p);
    const evaluated = ratingEngine.evaluate({
      playerEntries: Array.from(playerStats.values()),
      score,
      meta
    });

    return {
      blue: evaluated.rows.filter(r => r.team === 'blue'),
      red: evaluated.rows.filter(r => r.team === 'red'),
      mvpId: evaluated.mvpId,
      ratingSource: evaluated.ratingSource,
      goalsLog: goalsLog.map(g => ({ ...g }))
    };
  }

  return {
    onKickoff,
    onStep,
    onGoal,
    getSummary,
    getPlayerStats,
    getActionLog: () => ratingEngine.actionLog
  };
}
