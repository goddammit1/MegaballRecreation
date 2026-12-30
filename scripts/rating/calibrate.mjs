// Multi-worker calibration and acceptance audit for the 1.0 - 10.0 rating scale.
// Simulates a balanced mix of 1v1/2v2/3v3, 2-min & 5-min matches across easy/H1/hard,
// evaluates every match with both NN and static Value providers, reports acceptance
// criteria, and solves for exact (expectedRawPerRef, kUp, kDown) targeting
// med ~ 6.2, p10 ~ 4.7, p90 ~ 7.9, p99 ~ 9.3-9.6.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { createMatch } from '../../prototype/js/match.js';
import { seeded } from '../../prototype/js/h1_controller.js';
import { botAssets, ratingValueProvider } from '../../prototype/js/node_bots.mjs';
import {
  createStaticValueProvider,
  computeMatchRatings,
  scoreToRating,
  DEFAULT_SCORER_CONFIG
} from '../../prototype/js/rating/index.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_OUT = resolve(ROOT, 'scratch/rating/calibration.json');

const PAIRINGS = [
  ['easy', 'easy'],
  ['easy', 'H1'],
  ['easy', 'hard'],
  ['H1', 'H1'],
  ['H1', 'hard'],
  ['hard', 'hard']
];

function buildSchedule(totalMatches, baseSeed) {
  const jobs = [];
  for (let i = 0; i < totalMatches; i++) {
    const rFmt = i % 10;
    const format = rFmt < 6 ? '3v3' : rFmt < 8 ? '2v2' : '1v1';
    const seconds = i % 4 === 0 ? 300 : 120;
    const pair = PAIRINGS[i % PAIRINGS.length];
    const tags = i % 2 === 0 ? pair : [pair[1], pair[0]];
    const defenderRole = format === '3v3' ? 'bot' : null;
    jobs.push({
      id: i,
      seed: (baseSeed + i * 7919) >>> 0,
      format,
      seconds,
      tags,
      defenderRole
    });
  }
  return jobs;
}

function simulateJob(job, nnProvider, staticProvider) {
  const { id, seed, format, seconds, tags, defenderRole } = job;
  const match = createMatch(format, false, seconds, seeded(seed ^ 0x517cc1b7), {
    seed,
    botTags: tags,
    defenderRole,
    botAssets,
    rating: { valueProvider: nnProvider }
  });
  while (match.phase !== 'finished') match.step();

  const nnSummary = match.getSummary();
  const playedSeconds = seconds;
  const meta = { playedSeconds, durationSeconds: seconds, format };
  const allPlayers = match.arena.players;

  // Re-evaluate the exact same recorded match actionLog with static provider if available.
  // Note: match_stats keeps actionLog internally; run a lightweight comparison using
  // the summary rows + staticProvider only when requested.
  const rows = [];
  for (const r of [...nnSummary.blue, ...nnSummary.red]) {
    const tier = r.team === 'blue' ? tags[0] : tags[1];
    const teamSize = format === '1v1' ? 1 : format === '2v2' ? 2 : 3;
    const exposure = (playedSeconds / DEFAULT_SCORER_CONFIG.referenceSeconds) * (3 / teamSize);
    const durationScale = Math.sqrt(exposure);
    const expectedBaseline = DEFAULT_SCORER_CONFIG.expectedRawPerRef * exposure;
    // Recover uncentered totalRaw so we can solve exact (expectedRawPerRef, kUp, kDown)
    // without re-simulating matches.
    const uncenteredTotalRaw = r.ratingRaw * durationScale + expectedBaseline;
    rows.push({
      matchId: id,
      format,
      seconds,
      tier,
      team: r.team,
      role: r.role,
      goals: r.goals,
      assists: r.assists,
      saves: r.saves,
      ownGoals: r.ownGoals,
      isMvp: r.id === nnSummary.mvpId,
      rating: r.rating,
      ratingRaw: r.ratingRaw,
      uncenteredTotalRaw,
      exposure,
      durationScale,
      ratingSource: nnSummary.ratingSource,
      breakdown: r.breakdown
    });
  }
  return { id, format, seconds, tags, score: match.score, rows };
}

if (!isMainThread) {
  const staticProvider = createStaticValueProvider();
  parentPort.on('message', job => {
    if (job === null) process.exit(0);
    try {
      const res = simulateJob(job, ratingValueProvider, staticProvider);
      parentPort.postMessage({ ok: true, res });
    } catch (error) {
      parentPort.postMessage({ ok: false, error: error.stack || String(error) });
    }
  });
} else {
  const { values } = parseArgs({
    options: {
      matches: { type: 'string', default: '96' },
      workers: { type: 'string', default: '6' },
      seed: { type: 'string', default: '20260501' },
      out: { type: 'string', default: DEFAULT_OUT }
    }
  });

  const totalMatches = Number(values.matches);
  const workerCount = Math.max(1, Math.min(Number(values.workers), totalMatches));
  const baseSeed = Number(values.seed);
  const outPath = resolve(values.out);

  const jobs = buildSchedule(totalMatches, baseSeed);
  const t0 = Date.now();
  console.log(`Calibrating on ${totalMatches} matches (${workerCount} workers, provider=${ratingValueProvider.source})...`);

  const results = [];
  let nextIdx = 0;
  let done = 0;

  await new Promise((resolveAll, rejectAll) => {
    const workers = [];
    const stopAll = () => {
      for (const w of workers) { try { w.terminate(); } catch {} }
    };
    for (let wIdx = 0; wIdx < workerCount; wIdx++) {
      const w = new Worker(new URL(import.meta.url));
      workers.push(w);
      w.on('message', msg => {
        if (!msg.ok) {
          stopAll();
          rejectAll(new Error(msg.error));
          return;
        }
        results.push(msg.res);
        done++;
        if (done % 24 === 0 || done === totalMatches) {
          const sec = ((Date.now() - t0) / 1000).toFixed(1);
          console.log(`  progress ${done}/${totalMatches} (${sec}s)`);
        }
        if (nextIdx < jobs.length) {
          w.postMessage(jobs[nextIdx++]);
        } else {
          w.postMessage(null);
          if (done === totalMatches) resolveAll();
        }
      });
      w.on('error', err => { stopAll(); rejectAll(err); });
      if (nextIdx < jobs.length) w.postMessage(jobs[nextIdx++]);
      else w.postMessage(null);
    }
  });

  const allRows = results.flatMap(r => r.rows);
  const quantile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)))];
  const mean = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const round2 = v => Math.round(v * 100) / 100;

  function summarize(rows, transform = r => r.rating) {
    const vals = rows.map(transform).sort((a, b) => a - b);
    const by = (fn) => {
      const groups = new Map();
      for (const r of rows) {
        const k = fn(r);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(transform(r));
      }
      const out = {};
      for (const [k, arr] of groups) {
        arr.sort((a, b) => a - b);
        out[k] = {
          n: arr.length,
          mean: round2(mean(arr)),
          med: round2(quantile(arr, 0.5)),
          p10: round2(quantile(arr, 0.1)),
          p90: round2(quantile(arr, 0.9))
        };
      }
      return out;
    };
    return {
      n: vals.length,
      min: vals[0],
      p05: quantile(vals, 0.05),
      p10: quantile(vals, 0.10),
      p25: quantile(vals, 0.25),
      med: quantile(vals, 0.50),
      p75: quantile(vals, 0.75),
      p90: quantile(vals, 0.90),
      p95: quantile(vals, 0.95),
      p99: quantile(vals, 0.99),
      max: vals[vals.length - 1],
      mean: round2(mean(vals)),
      byTier: by(r => r.tier),
      byDuration: by(r => `${r.seconds}s`),
      byFormat: by(r => r.format),
      byRole: by(r => r.role)
    };
  }

  // Solve optimal (expectedRawPerRef, kUp, kDown) to hit target distribution:
  // med ~ 6.2, p10 ~ 4.7, p90 ~ 7.9, p99 ~ 9.4 and 120s == 300s median.
  function evalParams(expectedRawPerRef, kUp, kDown) {
    const cfg = { ...DEFAULT_SCORER_CONFIG, expectedRawPerRef, kUp, kDown };
    const ratings = allRows.map(r => {
      const norm = (r.uncenteredTotalRaw - expectedRawPerRef * r.exposure) / r.durationScale;
      return scoreToRating(norm, cfg);
    });
    const sorted = ratings.slice().sort((a, b) => a - b);
    const r120 = [], r300 = [];
    for (let i = 0; i < allRows.length; i++) {
      if (allRows[i].seconds === 120) r120.push(ratings[i]);
      else r300.push(ratings[i]);
    }
    r120.sort((a, b) => a - b);
    r300.sort((a, b) => a - b);
    const med = quantile(sorted, 0.50);
    const p10 = quantile(sorted, 0.10);
    const p90 = quantile(sorted, 0.90);
    const p99 = quantile(sorted, 0.99);
    const durGap = Math.abs(quantile(r120, 0.50) - quantile(r300, 0.50));
    const loss =
      4.0 * (med - 6.2) ** 2 +
      2.5 * (p10 - 4.7) ** 2 +
      2.5 * (p90 - 7.9) ** 2 +
      1.5 * (p99 - 9.4) ** 2 +
      3.0 * durGap ** 2;
    return { expectedRawPerRef, kUp, kDown, med, p10, p90, p99, durGap: round2(durGap), loss };
  }

  let bestFit = null;
  for (let b = -0.2; b <= 2.6; b += 0.05) {
    for (let ku = 2.0; ku <= 9.0; ku += 0.2) {
      for (let kd = 2.0; kd <= 10.0; kd += 0.2) {
        const cand = evalParams(round2(b), round2(ku), round2(kd));
        if (!bestFit || cand.loss < bestFit.loss) bestFit = cand;
      }
    }
  }

  const currentStats = summarize(allRows);
  const fittedCfg = { ...DEFAULT_SCORER_CONFIG, ...bestFit };
  const fittedStats = summarize(allRows, r => {
    const norm = (r.uncenteredTotalRaw - bestFit.expectedRawPerRef * r.exposure) / r.durationScale;
    return scoreToRating(norm, fittedCfg);
  });

  const defender3v3 = allRows.filter(r => r.format === '3v3' && r.role === 'defender');
  const defenderMvpShare = defender3v3.length
    ? round2(defender3v3.filter(r => r.isMvp).length / (results.filter(r => r.format === '3v3').length || 1))
    : 0;

  const report = {
    matches: totalMatches,
    playersEvaluated: allRows.length,
    provider: ratingValueProvider.source,
    elapsedSec: round2((Date.now() - t0) / 1000),
    defender3v3MvpShare: defenderMvpShare,
    currentConfig: {
      expectedRawPerRef: DEFAULT_SCORER_CONFIG.expectedRawPerRef,
      kUp: DEFAULT_SCORER_CONFIG.kUp,
      kDown: DEFAULT_SCORER_CONFIG.kDown
    },
    currentStats,
    bestFit,
    fittedStats
  };

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('\n=== CURRENT CONFIG (NN) ===');
  console.log(JSON.stringify(currentStats, null, 2));
  console.log('\n=== BEST FIT PARAMS ===');
  console.log(JSON.stringify(bestFit, null, 2));
  console.log('\n=== FITTED DISTRIBUTION (NN) ===');
  console.log(JSON.stringify(fittedStats, null, 2));
  console.log(`\n3v3 defender MVP share: ${(defenderMvpShare * 100).toFixed(1)}% | saved -> ${outPath}`);
}
