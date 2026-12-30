// Records a full 3v3 match at 60 Hz together with exact frame-by-frame live rating
// trajectories and per-action VAEP/anchor breakdowns (both NN and Static providers)
// for visual review in prototype/rating_review.html.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FIELD } from '../../prototype/js/config.js';
import { DT } from '../../prototype/js/arena.js';
import { createMatch } from '../../prototype/js/match.js';
import { createMatchStats } from '../../prototype/js/match_stats.js';
import { seeded } from '../../prototype/js/h1_controller.js';
import { botAssets, ratingValueProvider } from '../../prototype/js/node_bots.mjs';
import {
  createStaticValueProvider,
  scoreToRating,
  DEFAULT_SCORER_CONFIG
} from '../../prototype/js/rating/index.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_OUT = resolve(ROOT, 'prototype/js/rating/review_match.json');

const PHASE_CODE = { countdown: 0, playing: 1, goal: 2, finished: 3 };
const r1 = v => Math.round(v * 10) / 10;
const r2 = v => Math.round(v * 100) / 100;
const r3 = v => Math.round(v * 1000) / 1000;
const r4 = v => Math.round(v * 10000) / 10000;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function formatClock(liveTick, totalSeconds) {
  const sec = liveTick * DT;
  const rem = Math.max(0, totalSeconds - sec);
  const mm = Math.floor(sec / 60);
  const ss = (sec % 60).toFixed(1).padStart(4, '0');
  const rmm = Math.floor(rem / 60);
  const rss = String(Math.ceil(rem % 60) % 60).padStart(2, '0');
  return { elapsed: `${mm}:${ss}`, clock: `${rmm}:${rss}` };
}

function simulateAndScoreCandidate({ seed, blueTag, redTag, seconds, defenderRole }) {
  const match = createMatch('3v3', false, seconds, seeded(seed ^ 0x517cc1b7), {
    seed,
    botTags: [blueTag, redTag],
    defenderRole,
    botAssets,
    rating: { valueProvider: ratingValueProvider }
  });
  while (match.phase !== 'finished') match.step();
  const sum = match.getSummary();
  const all = [...sum.blue, ...sum.red];
  const ratings = all.map(p => p.rating);
  const spread = Math.max(...ratings) - Math.min(...ratings);
  const totalGoals = match.score.blue + match.score.red;
  const totalSaves = all.reduce((a, p) => a + p.saves, 0);
  const totalAssists = all.reduce((a, p) => a + p.assists, 0);
  const totalInts = all.reduce((a, p) => a + p.interceptions, 0);
  const bothScored = match.score.blue >= 1 && match.score.red >= 1;
  // Favor an eventful, balanced 3v3 match with goals on both sides, saves, assists, and clear spread
  const quality =
    (bothScored ? 30 : 0) +
    (totalGoals >= 3 && totalGoals <= 6 ? 25 : totalGoals >= 2 ? 10 : -20) +
    Math.min(totalSaves, 6) * 5 +
    Math.min(totalAssists, 4) * 6 +
    Math.min(totalInts, 10) * 1.5 +
    Math.min(spread, 4.5) * 8;
  return { seed, score: match.score, totalGoals, totalSaves, totalAssists, spread, quality, sum };
}

function pickBestSeed({ startSeed, scanCount, blueTag, redTag, seconds, defenderRole }) {
  let best = null;
  for (let i = 0; i < scanCount; i++) {
    const cand = simulateAndScoreCandidate({
      seed: startSeed + i * 97,
      blueTag,
      redTag,
      seconds,
      defenderRole
    });
    if (!best || cand.quality > best.quality) best = cand;
  }
  return best;
}

function buildProviderTrace({
  provider,
  playerRoster,
  finalizedLog,
  snapToFrame,
  liveTickByFrame,
  frameByLiveTick,
  anchorHistory,
  activityHistory,
  scoreHistory,
  totalFrames,
  totalLiveTicks,
  totalSeconds,
  expectedSummary
}) {
  const cfg = DEFAULT_SCORER_CONFIG;
  const { snapshots, actions } = finalizedLog;
  const teamSize = 3;
  const finalPlayedSec = totalLiveTicks * DT;
  const exposure = (Math.max(finalPlayedSec, cfg.minDurationSeconds) / cfg.referenceSeconds) * (3 / teamSize);
  const durationScale = Math.sqrt(exposure);

  // Cache state values per (snapIdx, team)
  const cacheBlue = new Map();
  const cacheRed = new Map();
  function evalAt(idx, team) {
    const cache = team === 'blue' ? cacheBlue : cacheRed;
    let val = cache.get(idx);
    if (!val) {
      const snap = snapshots[idx];
      val = snap ? provider.evaluateState(snap, team) : { pScore: 0.05, pConcede: 0.05 };
      cache.set(idx, val);
    }
    return val;
  }

  // Evaluate every action identically to scorer.js
  const evaluatedActions = [];
  for (let i = 0; i < actions.length; i++) {
    const act = actions[i];
    if (act.beforeIdx < 0 || act.beforeIdx >= snapshots.length) continue;

    const before = evalAt(act.beforeIdx, act.team);
    let after;
    if (act.terminalGoal) {
      after = act.terminalGoal.scoringTeam === act.team
        ? { pScore: 1.0, pConcede: 0.0 }
        : { pScore: 0.0, pConcede: 1.0 };
    } else if (act.afterIdx >= 0 && act.afterIdx < snapshots.length) {
      after = evalAt(act.afterIdx, act.team);
    } else {
      after = before;
    }

    let deltaOff = after.pScore - before.pScore;
    let deltaDef = -(after.pConcede - before.pConcede);
    if (Math.abs(deltaOff) < cfg.noiseDeadzone) deltaOff = 0;
    if (Math.abs(deltaDef) < cfg.noiseDeadzone) deltaDef = 0;

    const missedBigChance =
      act.isKick &&
      !act.terminalGoal &&
      before.pScore >= cfg.missedChanceThreshold &&
      after.pScore <= cfg.missedChanceAfterMax &&
      deltaOff < 0;
    if (missedBigChance) deltaOff *= cfg.mistakeMultiplier;

    const costlyDefensiveError = deltaDef <= -0.18;
    if (costlyDefensiveError) deltaDef *= cfg.mistakeMultiplier;

    const rawDelta = clamp(deltaOff + deltaDef, cfg.actionClipMin, cfg.actionClipMax);
    const frameStart = snapToFrame[act.beforeIdx] ?? 0;
    const frameResolve = snapToFrame[act.afterIdx] ?? frameStart;
    const snapBefore = snapshots[act.beforeIdx];

    let prog = 0, chanc = 0, def = 0, mist = 0;
    if (deltaOff > 0) {
      if (after.pScore >= 0.25 || act.terminalGoal?.scoringTeam === act.team) chanc += deltaOff;
      else prog += deltaOff;
    } else if (deltaOff < 0) {
      mist += deltaOff;
    }
    if (deltaDef > 0) def += deltaDef;
    else if (deltaDef < 0) mist += deltaDef;

    evaluatedActions.push({
      id: act.id,
      playerId: act.playerId,
      team: act.team,
      type: act.type,
      isKick: Boolean(act.isKick),
      isSave: Boolean(act.isSave),
      isInterception: Boolean(act.isInterception),
      lostPossession: Boolean(act.lostPossession),
      missedBigChance: Boolean(missedBigChance),
      costlyDefensiveError: Boolean(costlyDefensiveError),
      terminalGoal: act.terminalGoal ? { ...act.terminalGoal } : null,
      frameStart,
      frameResolve,
      ballX: r1(snapBefore?.ball?.x ?? FIELD.width / 2),
      ballY: r1(snapBefore?.ball?.y ?? FIELD.height / 2),
      pScoreBefore: r3(before.pScore),
      pScoreAfter: r3(after.pScore),
      pConcedeBefore: r3(before.pConcede),
      pConcedeAfter: r3(after.pConcede),
      deltaOff: r3(deltaOff),
      deltaDef: r3(deltaDef),
      rawDelta: r4(rawDelta),
      prog,
      chanc,
      def,
      mist
    });
  }

  // Group VAEP actions and anchor events by frameResolve for clean sequential replay
  const vaepByFrame = new Map();
  for (const ea of evaluatedActions) {
    if (!vaepByFrame.has(ea.frameResolve)) vaepByFrame.set(ea.frameResolve, []);
    vaepByFrame.get(ea.frameResolve).push(ea);
  }
  const anchorEventsByFrame = new Map();
  for (const ae of anchorHistory) {
    if (!anchorEventsByFrame.has(ae.frame)) anchorEventsByFrame.set(ae.frame, []);
    anchorEventsByFrame.get(ae.frame).push(ae);
  }

  // Running state per player
  const byId = new Map(playerRoster.map(p => [p.id, p]));
  const state = new Map();
  for (const p of playerRoster) {
    state.set(p.id, {
      vaepDelta: 0,
      progression: 0,
      chances: 0,
      defense: 0,
      mistakes: 0,
      goals: 0,
      assists: 0,
      preAssists: 0,
      saves: 0,
      interceptions: 0,
      ownGoals: 0,
      touches: 0,
      kicks: 0
    });
  }

  function computePlayerRatingAt(playerId, frameIdx) {
    const p = byId.get(playerId);
    const st = state.get(playerId);
    const liveTick = liveTickByFrame[frameIdx];
    const playedSec = liveTick * DT;
    const actSnap = activityHistory[frameIdx]?.[playerId];
    const sc = scoreHistory[frameIdx];
    const winner = sc.blue !== sc.red ? (sc.blue > sc.red ? 'blue' : 'red') : null;
    const conceded = p.team === 'blue' ? sc.red : sc.blue;

    const vaepScore = st.vaepDelta * cfg.vaepScale;
    const anchorScore =
      st.goals * cfg.goalWeight +
      st.assists * cfg.assistWeight +
      st.preAssists * cfg.preAssistWeight +
      st.saves * cfg.saveWeight +
      st.interceptions * cfg.interceptionWeight -
      st.ownGoals * cfg.ownGoalPenalty -
      conceded * cfg.concededGoalPenalty;

    let offBallBonus = 0;
    if (actSnap && actSnap.defPressureTicks >= 30) {
      const coverRatio = clamp(actSnap.offBallCoverTicks / actSnap.defPressureTicks, 0, 1);
      offBallBonus = coverRatio * cfg.offBallMaxBonus;
    }

    let teamMod = 0;
    if (winner) teamMod = winner === p.team ? cfg.winBonus : -cfg.lossPenalty;

    let afkPenalty = 0;
    if (playedSec >= cfg.afkMinSeconds) {
      const distPerMin = ((actSnap?.distancePx ?? 0) / playedSec) * 60;
      const touchesPerMin = (st.touches / playedSec) * 60;
      const moveFactor = clamp(distPerMin / cfg.afkTargetDistPerMin, 0, 1);
      const touchFactor = clamp(touchesPerMin / cfg.afkTargetTouchesPerMin, 0, 1);
      const participation = 0.65 * moveFactor + 0.35 * touchFactor;
      if (participation < 0.5) {
        afkPenalty = -((0.5 - participation) / 0.5) * cfg.afkMaxPenalty;
      }
    }

    const expectedBaseline = cfg.expectedRawPerRef * (playedSec / cfg.referenceSeconds) * (3 / teamSize);
    const totalRaw = vaepScore + anchorScore + offBallBonus + teamMod + afkPenalty - expectedBaseline;
    const normScore = totalRaw / durationScale;
    const exactMapped = normScore >= 0
      ? cfg.baseRating + (cfg.maxRating - cfg.baseRating) * Math.tanh(normScore / cfg.kUp)
      : cfg.baseRating - (cfg.baseRating - cfg.minRating) * Math.tanh(-normScore / cfg.kDown);
    const rating = scoreToRating(normScore, cfg);
    return {
      rating,
      ratingExact: r2(clamp(exactMapped, cfg.minRating, cfg.maxRating)),
      normScore,
      offBallBonus
    };
  }

  // Step through all frames to emit exact timeline curves (sampled every 6 frames = 10 Hz + end)
  // and exact per-event rating deltas
  const timeline = []; // [frameIdx, liveSec, rExact0..5, rDisp0..5]
  const events = [];
  const playerIds = playerRoster.map(p => p.id);

  for (let f = 0; f < totalFrames; f++) {
    const aList = anchorEventsByFrame.get(f);
    if (aList) {
      for (const ae of aList) {
        const st = state.get(ae.playerId);
        if (!st) continue;
        if (ae.kind === 'touch') {
          st.touches++;
          if (ae.viaKick) st.kicks++;
          continue;
        }
        const beforeR = computePlayerRatingAt(ae.playerId, f);
        if (ae.kind === 'goal') st.goals++;
        else if (ae.kind === 'assist') st.assists++;
        else if (ae.kind === 'pre_assist') st.preAssists++;
        else if (ae.kind === 'save') st.saves++;
        else if (ae.kind === 'interception') st.interceptions++;
        else if (ae.kind === 'own_goal') st.ownGoals++;
        const afterR = computePlayerRatingAt(ae.playerId, f);
        const deltaR = r2(afterR.ratingExact - beforeR.ratingExact);
        if (ae.kind !== 'interception') {
          const clk = formatClock(liveTickByFrame[f], totalSeconds);
          events.push({
            id: `anc_${events.length}`,
            category: 'anchor',
            kind: ae.kind,
            frameStart: ae.frame,
            frameResolve: ae.frame,
            liveSec: r1(liveTickByFrame[f] * DT),
            elapsed: clk.elapsed,
            playerId: ae.playerId,
            playerName: byId.get(ae.playerId).name,
            team: byId.get(ae.playerId).team,
            ratingBefore: beforeR.ratingExact,
            ratingAfter: afterR.ratingExact,
            ratingDelta: deltaR,
            ballX: ae.ballX,
            ballY: ae.ballY,
            note: ae.note || ''
          });
        }
      }
    }

    const vList = vaepByFrame.get(f);
    if (vList) {
      for (const ea of vList) {
        const st = state.get(ea.playerId);
        if (!st) continue;
        const beforeR = computePlayerRatingAt(ea.playerId, f);
        st.vaepDelta += ea.rawDelta;
        st.progression += ea.prog;
        st.chances += ea.chanc;
        st.defense += ea.def;
        st.mistakes += ea.mist;
        const afterR = computePlayerRatingAt(ea.playerId, f);
        const deltaR = r2(afterR.ratingExact - beforeR.ratingExact);
        const clk = formatClock(liveTickByFrame[ea.frameStart], totalSeconds);
        events.push({
          id: `act_${ea.id}`,
          category: 'vaep',
          kind: ea.type,
          frameStart: ea.frameStart,
          frameResolve: ea.frameResolve,
          liveSec: r1(liveTickByFrame[ea.frameStart] * DT),
          elapsed: clk.elapsed,
          playerId: ea.playerId,
          playerName: byId.get(ea.playerId).name,
          team: ea.team,
          isKick: ea.isKick,
          isSave: ea.isSave,
          isInterception: ea.isInterception,
          lostPossession: ea.lostPossession,
          missedBigChance: ea.missedBigChance,
          costlyDefensiveError: ea.costlyDefensiveError,
          terminalGoal: ea.terminalGoal,
          pScoreBefore: ea.pScoreBefore,
          pScoreAfter: ea.pScoreAfter,
          pConcedeBefore: ea.pConcedeBefore,
          pConcedeAfter: ea.pConcedeAfter,
          deltaOff: ea.deltaOff,
          deltaDef: ea.deltaDef,
          rawDelta: ea.rawDelta,
          ratingBefore: beforeR.ratingExact,
          ratingAfter: afterR.ratingExact,
          ratingDelta: deltaR,
          ballX: ea.ballX,
          ballY: ea.ballY
        });
      }
    }

    if (f % 6 === 0 || f === totalFrames - 1 || vList || (aList && aList.some(a => a.kind !== 'touch'))) {
      const exacts = [];
      const disps = [];
      const statsRow = [];
      for (const pid of playerIds) {
        const cur = computePlayerRatingAt(pid, f);
        const st = state.get(pid);
        exacts.push(cur.ratingExact);
        disps.push(cur.rating);
        statsRow.push([
          st.goals,
          st.assists,
          st.saves,
          st.interceptions,
          st.ownGoals,
          r2(st.progression),
          r2(st.chances),
          r2(st.defense + cur.offBallBonus / cfg.vaepScale),
          r2(st.mistakes)
        ]);
      }
      timeline.push({
        f,
        t: r2(liveTickByFrame[f] * DT),
        r: disps,
        rx: exacts,
        s: statsRow
      });
    }
  }

  // Strictly verify final frame matches expectedSummary from match.getSummary()
  const finalExpected = new Map([...expectedSummary.blue, ...expectedSummary.red].map(r => [r.id, r]));
  const lastPoint = timeline[timeline.length - 1];
  for (let i = 0; i < playerIds.length; i++) {
    const pid = playerIds[i];
    const exp = finalExpected.get(pid);
    const got = computePlayerRatingAt(pid, totalFrames - 1);
    assert.equal(
      got.rating,
      exp.rating,
      `${provider.source} final rating mismatch for ${pid}: ${got.rating} vs ${exp.rating}`
    );
    assert.ok(
      Math.abs(r3(got.normScore) - exp.ratingRaw) <= 0.002,
      `${provider.source} final raw mismatch for ${pid}: ${r3(got.normScore)} vs ${exp.ratingRaw}`
    );
    assert.equal(lastPoint.r[i], exp.rating);
  }

  // Live 10 Hz goal-threat meter [frameIdx, pBlueGoal8s, pRedGoal8s]
  const threat = [];
  for (let lt = 1; lt <= totalLiveTicks; lt += 6) {
    const fi = frameByLiveTick[lt];
    if (fi === undefined) continue;
    // Find nearest snapshot index at or before this frame
    let bestSnap = -1;
    for (let si = 0; si < snapToFrame.length; si++) {
      if (snapToFrame[si] <= fi) bestSnap = si;
      else break;
    }
    if (bestSnap < 0) continue;
    const ev = evalAt(bestSnap, 'blue');
    threat.push([fi, r3(ev.pScore), r3(ev.pConcede)]);
  }

  return {
    source: provider.source,
    summary: expectedSummary,
    timeline,
    events,
    threat
  };
}

async function run() {
  const { values: opts } = parseArgs({
    options: {
      seed: { type: 'string' },
      scan: { type: 'string', default: '24' },
      blue: { type: 'string', default: 'hard' },
      red: { type: 'string', default: 'H1' },
      seconds: { type: 'string', default: '120' },
      defender: { type: 'string', default: 'bot' },
      out: { type: 'string', default: DEFAULT_OUT }
    }
  });

  const blueTag = opts.blue;
  const redTag = opts.red;
  const seconds = Number(opts.seconds);
  const defenderRole = opts.defender === 'none' ? null : opts.defender;

  let chosenSeed;
  if (opts.seed) {
    chosenSeed = Number(opts.seed);
  } else {
    console.log(`Scanning ${opts.scan} candidate seeds for an eventful 3v3 (${blueTag} vs ${redTag})...`);
    const best = pickBestSeed({
      startSeed: 420101,
      scanCount: Number(opts.scan),
      blueTag,
      redTag,
      seconds,
      defenderRole
    });
    chosenSeed = best.seed;
    console.log(
      `Selected seed ${chosenSeed}: score ${best.score.blue}:${best.score.red}, ` +
      `saves=${best.totalSaves}, assists=${best.totalAssists}, ratingSpread=${best.spread.toFixed(1)}`
    );
  }

  // Re-run chosen seed cleanly while recording every 60 Hz frame and shadowing stats/actionLog
  const match = createMatch('3v3', false, seconds, seeded(chosenSeed ^ 0x517cc1b7), {
    seed: chosenSeed,
    botTags: [blueTag, redTag],
    defenderRole,
    botAssets,
    rating: { valueProvider: ratingValueProvider }
  });
  const shadowNN = createMatchStats([], { valueProvider: ratingValueProvider });
  const staticProvider = createStaticValueProvider();

  let prevArena = match.arena;
  shadowNN.onKickoff(match.arena.players);

  const playerRoster = match.arena.players.map(p => ({
    id: p.id,
    name: p.name,
    team: p.team,
    presetId: p.presetId,
    role: p.role ?? 'field'
  }));
  const playerIdxById = new Map(playerRoster.map((p, i) => [p.id, i]));

  const frames = [];
  const snapToFrame = [];
  const liveTickByFrame = [];
  const frameByLiveTick = [];
  const anchorHistory = [];
  const activityHistory = [];
  const scoreHistory = [];
  const goalsOverlay = [];

  let liveTick = 0;
  let prevStatsById = new Map(shadowNN.getPlayerStats().map(s => [s.id, { ...s }]));

  function snapshotActivity() {
    const act = shadowNN.getActionLog().getActivity();
    const out = {};
    for (const [id, a] of act.entries()) {
      out[id] = {
        distancePx: a.distancePx,
        offBallCoverTicks: a.offBallCoverTicks,
        defPressureTicks: a.defPressureTicks
      };
    }
    return out;
  }

  function pushFrame(kickMask) {
    const a = match.arena;
    const fIdx = frames.length;
    const row = [
      r1(a.ball.x),
      r1(a.ball.y),
      ...a.players.flatMap(p => [r1(p.x), r1(p.y)]),
      PHASE_CODE[match.phase] ?? 1,
      r1(match.remaining * DT),
      match.score.blue,
      match.score.red,
      kickMask,
      liveTick
    ];
    frames.push(row);
    liveTickByFrame.push(liveTick);
    activityHistory.push(snapshotActivity());
    scoreHistory.push({ blue: match.score.blue, red: match.score.red });
    return fIdx;
  }

  // Record initial kickoff frame
  pushFrame(0);

  while (match.phase !== 'finished') {
    const wasPlaying = match.phase === 'playing';
    const preSeconds = match.seconds;
    const preOvertime = match.overtime;
    const preSnapCount = shadowNN.getActionLog().getSnapshots().length;

    match.step();

    // Detect fresh arena after goal kickoff reset
    if (match.arena !== prevArena) {
      prevArena = match.arena;
      shadowNN.onKickoff(match.arena.players);
    }

    let kickMask = 0;
    let conceded = null;
    if (wasPlaying) {
      liveTick++;
      const ev = match.arena.lastStepEvents;
      if (ev?.kicks) {
        for (const k of ev.kicks) {
          const idx = playerIdxById.get(k.playerId);
          if (idx !== undefined) kickMask |= 1 << idx;
        }
      }
      shadowNN.onStep(ev, match.arena);
      conceded = ev?.concedingTeam ?? null;
      if (conceded) {
        shadowNN.onGoal(conceded, match.arena, {
          seconds: preSeconds,
          overtime: preOvertime
        });
      }
    }

    const fIdx = pushFrame(kickMask);
    if (wasPlaying) frameByLiveTick[liveTick] = fIdx;

    // Map any newly added snapshots in actionLog to this frame index
    const postSnapCount = shadowNN.getActionLog().getSnapshots().length;
    for (let si = preSnapCount; si < postSnapCount; si++) {
      snapToFrame[si] = fIdx;
    }

    if (wasPlaying) {
      const curStats = shadowNN.getPlayerStats();
      for (const s of curStats) {
        const prev = prevStatsById.get(s.id);
        if (!prev) continue;
        if (s.touches > prev.touches) {
          const dt = s.touches - prev.touches;
          const dk = s.kicks - prev.kicks;
          for (let t = 0; t < dt; t++) {
            anchorHistory.push({
              frame: fIdx,
              playerId: s.id,
              kind: 'touch',
              viaKick: t < dk
            });
          }
        }
        if (s.saves > prev.saves) {
          anchorHistory.push({
            frame: fIdx,
            playerId: s.id,
            kind: 'save',
            ballX: r1(match.arena.ball.x),
            ballY: r1(match.arena.ball.y),
            note: 'Сейв (+якорь)'
          });
        }
        if (s.interceptions > prev.interceptions) {
          anchorHistory.push({
            frame: fIdx,
            playerId: s.id,
            kind: 'interception',
            ballX: r1(match.arena.ball.x),
            ballY: r1(match.arena.ball.y),
            note: 'Перехват'
          });
        }
        if (s.goals > prev.goals) {
          anchorHistory.push({
            frame: fIdx,
            playerId: s.id,
            kind: 'goal',
            ballX: r1(match.arena.ball.x),
            ballY: r1(match.arena.ball.y),
            note: `Гол (${match.score.blue}:${match.score.red})`
          });
        }
        if (s.assists > prev.assists) {
          anchorHistory.push({
            frame: fIdx,
            playerId: s.id,
            kind: 'assist',
            ballX: r1(match.arena.ball.x),
            ballY: r1(match.arena.ball.y),
            note: 'Ассист (+якорь)'
          });
        }
        if (s.preAssists > prev.preAssists) {
          anchorHistory.push({
            frame: fIdx,
            playerId: s.id,
            kind: 'pre_assist',
            ballX: r1(match.arena.ball.x),
            ballY: r1(match.arena.ball.y),
            note: 'Предголевой пас'
          });
        }
        if (s.ownGoals > prev.ownGoals) {
          anchorHistory.push({
            frame: fIdx,
            playerId: s.id,
            kind: 'own_goal',
            ballX: r1(match.arena.ball.x),
            ballY: r1(match.arena.ball.y),
            note: 'Автогол (-якорь)'
          });
        }
      }
      prevStatsById = new Map(curStats.map(s => [s.id, { ...s }]));

      if (conceded && match.lastGoal) {
        goalsOverlay.push({
          frame: fIdx,
          liveSec: r1(liveTick * DT),
          score: { ...match.score },
          ...match.lastGoal
        });
      }
    }
  }

  const realSummary = match.getSummary();
  const shadowSummaryNN = shadowNN.getSummary(match.score, match.arena.players, {
    playedSeconds: liveTick * DT,
    durationSeconds: seconds,
    format: '3v3'
  });
  assert.deepEqual(shadowSummaryNN, realSummary, 'Shadow NN summary must match match.getSummary() identically');

  // Also compute exact Static summary for optional comparison toggle in UI
  const shadowStatic = createMatchStats([], { valueProvider: staticProvider });
  const finalizedLog = shadowNN.getActionLog().finalize();
  // Evaluate static directly via scorer on identical playerEntries & finalizedLog
  const { computeMatchRatings } = await import('../../prototype/js/rating/scorer.js');
  const staticEval = computeMatchRatings({
    playerEntries: shadowNN.getPlayerStats(),
    score: match.score,
    actionLog: shadowNN.getActionLog(),
    valueProvider: staticProvider,
    meta: { playedSeconds: liveTick * DT, durationSeconds: seconds, format: '3v3' }
  });
  const staticSummary = {
    blue: staticEval.rows.filter(r => r.team === 'blue'),
    red: staticEval.rows.filter(r => r.team === 'red'),
    mvpId: staticEval.mvpId,
    ratingSource: 'static',
    goalsLog: realSummary.goalsLog
  };

  const traceNN = buildProviderTrace({
    provider: ratingValueProvider,
    playerRoster,
    finalizedLog,
    snapToFrame,
    liveTickByFrame,
    frameByLiveTick,
    anchorHistory,
    activityHistory,
    scoreHistory,
    totalFrames: frames.length,
    totalLiveTicks: liveTick,
    totalSeconds: seconds,
    expectedSummary: realSummary
  });

  const traceStatic = buildProviderTrace({
    provider: staticProvider,
    playerRoster,
    finalizedLog,
    snapToFrame,
    liveTickByFrame,
    frameByLiveTick,
    anchorHistory,
    activityHistory,
    scoreHistory,
    totalFrames: frames.length,
    totalLiveTicks: liveTick,
    totalSeconds: seconds,
    expectedSummary: staticSummary
  });

  const payload = {
    schema: 'rating-review-v1',
    meta: {
      format: '3v3',
      seed: chosenSeed,
      botTags: [blueTag, redTag],
      defenderRole,
      seconds,
      hz: 60,
      totalFrames: frames.length,
      liveTicks: liveTick,
      score: match.score
    },
    players: playerRoster,
    goals: goalsOverlay,
    frames,
    traces: {
      nn: traceNN,
      static: traceStatic
    }
  };

  const outPath = resolve(opts.out);
  const jsonText = JSON.stringify(payload);
  writeFileSync(outPath, jsonText, 'utf8');

  console.log(`\nSaved review match: ${outPath} (${(jsonText.length / 1024).toFixed(1)} KB, ${frames.length} frames)`);
  console.log(`Match: 3v3 ${blueTag} vs ${redTag} (seed=${chosenSeed}, defender=${defenderRole}) | Score ${match.score.blue}:${match.score.red}`);
  console.log('\nFinal Ratings (NN vs Static):');
  const staticById = new Map([...staticSummary.blue, ...staticSummary.red].map(r => [r.id, r]));
  for (const r of [...realSummary.blue, ...realSummary.red]) {
    const sr = staticById.get(r.id);
    const mvp = realSummary.mvpId === r.id ? ' [MVP]' : '';
    const role = r.role === 'defender' ? ' (DEF)' : '';
    console.log(
      `  ${r.team.padEnd(4)} ${(r.name + role).padEnd(19)} NN=${r.rating.toFixed(1)} (raw ${r.ratingRaw >= 0 ? '+' : ''}${r.ratingRaw.toFixed(2)})` +
      ` | Stat=${sr.rating.toFixed(1)} | G:${r.goals} A:${r.assists} Sv:${r.saves} Int:${r.interceptions} OG:${r.ownGoals}` +
      ` | prog:${r.breakdown.progression} ch:${r.breakdown.chances} def:${r.breakdown.defense} mist:${r.breakdown.mistakes}${mvp}`
    );
  }

  const notable = traceNN.events
    .filter(e => Math.abs(e.ratingDelta) >= 0.12)
    .sort((a, b) => Math.abs(b.ratingDelta) - Math.abs(a.ratingDelta))
    .slice(0, 12);
  console.log(`\nTop ${notable.length} biggest live NN rating swings (out of ${traceNN.events.length} events):`);
  for (const e of notable) {
    const sign = e.ratingDelta >= 0 ? '+' : '';
    const extra = e.category === 'vaep'
      ? `P_sc ${e.pScoreBefore.toFixed(2)}->${e.pScoreAfter.toFixed(2)}, P_cn ${e.pConcedeBefore.toFixed(2)}->${e.pConcedeAfter.toFixed(2)}, dV=${e.rawDelta >= 0 ? '+' : ''}${e.rawDelta.toFixed(2)}`
      : e.note;
    console.log(
      `  [${e.elapsed}] ${e.team.padEnd(4)} ${e.playerName.padEnd(13)} ${e.kind.padEnd(12)} ` +
      `${e.ratingBefore.toFixed(2)} -> ${e.ratingAfter.toFixed(2)} (${sign}${e.ratingDelta.toFixed(2)}) | ${extra}`
    );
  }
}

await run();
