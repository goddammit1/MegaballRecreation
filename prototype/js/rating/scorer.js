// Post-match player rating engine (1.0 - 10.0, neutral base 6.0).
// Combines VAEP/EPV action value deltas from any StateValueProvider with
// deterministic anchor events, duration normalization, AFK guard and tanh saturation.

export const DEFAULT_SCORER_CONFIG = Object.freeze({
  baseRating: 6.0,
  minRating: 1.0,
  maxRating: 10.0,
  referenceSeconds: 120,
  minDurationSeconds: 30,
  // Saturation scales (calibrated on 120 NN matches: med 6.2, p10 4.7, p90 7.9, p99 9.4).
  kUp: 6.6,
  kDown: 7.2,
  // Expected average raw contribution per reference 120 s (3v3) of active play (VORP baseline)
  // so 2-min and 5-min matches share the same median without duration drift.
  expectedRawPerRef: 1.4,
  // Relative balance (~65-70% VAEP deltaV, ~30-35% anchor events).
  vaepScale: 2.0,
  actionClipMin: -0.85,
  actionClipMax: 0.95,
  noiseDeadzone: 0.01,
  missedChanceThreshold: 0.32,
  missedChanceAfterMax: 0.14,
  mistakeMultiplier: 1.15,
  // Anchor event weights (interceptions are scored via VAEP deltaDef to avoid ping-pong inflation).
  goalWeight: 0.75,
  assistWeight: 0.45,
  preAssistWeight: 0.15,
  saveWeight: 0.20,
  interceptionWeight: 0.0,
  ownGoalPenalty: 1.20,
  concededGoalPenalty: 0.15,
  // Off-ball & team context.
  offBallMaxBonus: 0.20,
  winBonus: 0.30,
  lossPenalty: 0.25,
  // AFK / low participation guard (active when playedSeconds >= 20).
  afkMinSeconds: 20,
  afkTargetDistPerMin: 2200,
  afkTargetTouchesPerMin: 1.5,
  afkMaxPenalty: 1.6
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function round3(v) {
  return Math.round(v * 1000) / 1000;
}

/**
 * Maps normalized raw contribution score to [1.0, 10.0] around 6.0 via smooth tanh.
 */
export function scoreToRating(normScore, cfg = DEFAULT_SCORER_CONFIG) {
  const base = cfg.baseRating;
  const upSpan = cfg.maxRating - base;
  const downSpan = base - cfg.minRating;
  const mapped = normScore >= 0
    ? base + upSpan * Math.tanh(normScore / cfg.kUp)
    : base - downSpan * Math.tanh(-normScore / cfg.kDown);
  return round1(clamp(mapped, cfg.minRating, cfg.maxRating));
}

/**
 * Computes 1.0 - 10.0 ratings and human-readable breakdowns for all match players.
 */
export function computeMatchRatings({
  playerEntries,
  score,
  actionLog,
  valueProvider,
  meta = {},
  config = DEFAULT_SCORER_CONFIG
}) {
  const cfg = config === DEFAULT_SCORER_CONFIG ? config : { ...DEFAULT_SCORER_CONFIG, ...config };
  const finalized = actionLog ? actionLog.finalize() : { snapshots: [], actions: [], activity: new Map(), liveTicks: 0 };
  const { snapshots, actions, activity, liveTicks } = finalized;
  const playedSeconds = Number.isFinite(meta.playedSeconds) && meta.playedSeconds > 0
    ? meta.playedSeconds
    : liveTicks / 60;
  const source = valueProvider?.source ?? 'static';

  // Cache state evaluations per (snapshotIdx, team) so each frame is evaluated at most once.
  const cacheBlue = new Map();
  const cacheRed = new Map();
  function evalAt(idx, team) {
    const cache = team === 'blue' ? cacheBlue : cacheRed;
    let val = cache.get(idx);
    if (!val) {
      const snap = snapshots[idx];
      val = snap && valueProvider
        ? valueProvider.evaluateState(snap, team)
        : { pScore: 0.05, pConcede: 0.05 };
      cache.set(idx, val);
    }
    return val;
  }

  const accById = new Map();
  for (const s of playerEntries) {
    accById.set(s.id, {
      vaepDelta: 0,
      progression: 0,
      chances: 0,
      defense: 0,
      mistakes: 0,
      actionCount: 0
    });
  }

  for (let i = 0; i < actions.length; i++) {
    const act = actions[i];
    const acc = accById.get(act.playerId);
    if (!acc) continue;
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

    // Deadzone tiny neutral micro-oscillations so harmless back-passing cannot farm score.
    if (Math.abs(deltaOff) < cfg.noiseDeadzone) deltaOff = 0;
    if (Math.abs(deltaDef) < cfg.noiseDeadzone) deltaDef = 0;

    // Extra weight on clear missed big chances or severe defensive errors.
    const missedBigChance =
      act.isKick &&
      !act.terminalGoal &&
      before.pScore >= cfg.missedChanceThreshold &&
      after.pScore <= cfg.missedChanceAfterMax &&
      deltaOff < 0;
    if (missedBigChance) {
      deltaOff *= cfg.mistakeMultiplier;
    }

    const costlyDefensiveError = deltaDef <= -0.18;
    if (costlyDefensiveError) {
      deltaDef *= cfg.mistakeMultiplier;
    }

    const rawDelta = clamp(deltaOff + deltaDef, cfg.actionClipMin, cfg.actionClipMax);
    acc.vaepDelta += rawDelta;
    acc.actionCount++;

    // Decompose into readable positive/negative categories for post-match display.
    if (deltaOff > 0) {
      if (after.pScore >= 0.25 || act.terminalGoal?.scoringTeam === act.team) {
        acc.chances += deltaOff;
      } else {
        acc.progression += deltaOff;
      }
    } else if (deltaOff < 0) {
      acc.mistakes += deltaOff;
    }

    if (deltaDef > 0) {
      acc.defense += deltaDef;
    } else if (deltaDef < 0) {
      acc.mistakes += deltaDef;
    }
  }

  const winner = score && score.blue !== score.red
    ? (score.blue > score.red ? 'blue' : 'red')
    : null;
  let blueCount = 0;
  let redCount = 0;
  for (const s of playerEntries) {
    if (s.team === 'blue') blueCount++;
    else if (s.team === 'red') redCount++;
  }
  const teamSize = Math.max(1, Math.min(3, Math.max(blueCount, redCount)));
  const exposure = (Math.max(playedSeconds, cfg.minDurationSeconds) / cfg.referenceSeconds) * (3 / teamSize);
  const durationScale = Math.sqrt(exposure);
  const expectedBaseline = playedSeconds >= cfg.afkMinSeconds
    ? cfg.expectedRawPerRef * (playedSeconds / cfg.referenceSeconds) * (3 / teamSize)
    : 0;

  const rows = playerEntries.map(s => {
    const acc = accById.get(s.id);
    const actInfo = activity.get(s.id);

    const vaepScore = acc.vaepDelta * cfg.vaepScale;
    const concededByTeam = score
      ? (s.team === 'blue' ? (score.red || 0) : (score.blue || 0))
      : 0;
    const anchorScore =
      s.goals * cfg.goalWeight +
      s.assists * cfg.assistWeight +
      s.preAssists * cfg.preAssistWeight +
      s.saves * cfg.saveWeight +
      s.interceptions * cfg.interceptionWeight -
      s.ownGoals * cfg.ownGoalPenalty -
      concededByTeam * cfg.concededGoalPenalty;

    let offBallBonus = 0;
    if (actInfo && actInfo.defPressureTicks >= 30) {
      const coverRatio = clamp(actInfo.offBallCoverTicks / actInfo.defPressureTicks, 0, 1);
      offBallBonus = coverRatio * cfg.offBallMaxBonus;
    }

    let teamMod = 0;
    if (winner) {
      teamMod = winner === s.team ? cfg.winBonus : -cfg.lossPenalty;
    }

    let afkPenalty = 0;
    if (playedSeconds >= cfg.afkMinSeconds) {
      const distPerMin = ((actInfo?.distancePx ?? 0) / playedSeconds) * 60;
      const touchesPerMin = ((s.touches ?? 0) / playedSeconds) * 60;
      const moveFactor = clamp(distPerMin / cfg.afkTargetDistPerMin, 0, 1);
      const touchFactor = clamp(touchesPerMin / cfg.afkTargetTouchesPerMin, 0, 1);
      const participation = 0.65 * moveFactor + 0.35 * touchFactor;
      if (participation < 0.5) {
        afkPenalty = -((0.5 - participation) / 0.5) * cfg.afkMaxPenalty;
      }
    }

    const totalRaw = vaepScore + anchorScore + offBallBonus + teamMod + afkPenalty - expectedBaseline;
    const normScore = totalRaw / durationScale;
    const rating = scoreToRating(normScore, cfg);

    return {
      ...s,
      rating,
      ratingRaw: round3(normScore),
      ratingSource: source,
      breakdown: {
        progression: round2(acc.progression),
        chances: round2(acc.chances),
        defense: round2(acc.defense + offBallBonus / cfg.vaepScale),
        mistakes: round2(acc.mistakes)
      }
    };
  });

  let mvpId = null;
  let best = null;
  for (const r of rows) {
    if (
      !best ||
      r.rating > best.rating ||
      (r.rating === best.rating && r.ratingRaw > best.ratingRaw) ||
      (r.rating === best.rating && r.ratingRaw === best.ratingRaw && r.goals > best.goals)
    ) {
      best = r;
      mvpId = r.id;
    }
  }

  return { rows, mvpId, ratingSource: source };
}
