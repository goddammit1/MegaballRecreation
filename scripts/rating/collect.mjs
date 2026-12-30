// Multi-format, multi-tier match dataset collector for the VAEP/EPV Value network.
// Runs matches for (seconds + horizon) live seconds and emits snapshots only during
// the first `seconds`, giving every emitted frame an exact, uncensored `horizon`-second
// future lookahead within its episode (zero right-censoring / survivorship bias).
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { setPriority, constants } from 'node:os';
import { FIELD } from '../../prototype/js/config.js';
import { DT } from '../../prototype/js/arena.js';
import { createMatch } from '../../prototype/js/match.js';
import { make3v3Factory } from '../../prototype/js/bots_3v3.mjs';
import { seeded } from '../../prototype/js/h1_controller.js';
import { botAssets } from '../../prototype/js/node_bots.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEFAULT_OUT = resolve(ROOT, 'scratch/rating/dataset');
const ROW_WIDTH = 44;
const FIELD_W = FIELD.width;
const SAMPLE_STRIDE = 6; // 60 Hz / 6 = 10 Hz

const DIRS = [
  [0, 0],
  [1, 0], [1, 1], [0, 1], [-1, 1],
  [-1, 0], [-1, -1], [0, -1], [1, -1]
];

function dirIndex(x, y) {
  for (let i = 0; i < DIRS.length; i++) {
    if (DIRS[i][0] === x && DIRS[i][1] === y) return i;
  }
  return 0;
}

// Wraps make3v3Factory with optional 20 Hz per-player action noise so the Value
// network observes realistic off-policy mistakes (bad touches, misses, turnovers).
function makeNoisyFactory(tags, seed, noiseMode, noiseRate) {
  const baseFactory = make3v3Factory(tags, false, seed, botAssets);
  if (!noiseRate || noiseMode === 'none') return baseFactory;

  let kickoffIdx = 0;
  return (format, human) => {
    const inner = baseFactory(format, human);
    const rng = seeded((seed ^ (0x9e3779b9 * (++kickoffIdx))) >>> 0);
    let overrides = null;

    return (arena, input) => {
      const cmds = inner(arena, input);
      const n = cmds.length;
      const half = n >> 1;
      const phase = arena.tick % 3;

      if (phase === 0 || !overrides || overrides.length !== n) {
        overrides = new Array(n).fill(null);
        for (let i = 0; i < n; i++) {
          const team = i < half ? 'blue' : 'red';
          if (noiseMode === 'blue' && team !== 'blue') continue;
          if (noiseMode === 'red' && team !== 'red') continue;
          if (rng() >= noiseRate) continue;

          const base = cmds[i];
          const r = rng();
          if (r < 0.55) {
            // Direction mistake: rotate by +-45 deg or stall briefly
            const idx = dirIndex(base.x || 0, base.y || 0);
            let nextIdx;
            if (idx === 0) {
              nextIdx = 1 + Math.floor(rng() * 8);
            } else if (rng() < 0.30) {
              nextIdx = 0;
            } else {
              const delta = rng() < 0.5 ? 1 : 7;
              nextIdx = 1 + ((idx - 1 + delta) % 8);
            }
            const [nx, ny] = DIRS[nextIdx];
            overrides[i] = { x: nx, y: ny, shift: Boolean(nextIdx && base.shift), kickMode: 'keep' };
          } else if (r < 0.75) {
            // Sprint timing mistake
            overrides[i] = { x: base.x || 0, y: base.y || 0, shift: !base.shift, kickMode: 'keep' };
          } else {
            // Kick mistake: drop planned kick or panic-kick
            overrides[i] = {
              x: base.x || 0,
              y: base.y || 0,
              shift: Boolean(base.shift),
              kickMode: base.action === 'quick' ? 'drop' : 'force'
            };
          }
        }
      }

      return cmds.map((base, i) => {
        const ov = overrides[i];
        if (!ov) return base;
        let action = base.action;
        if (phase === 0) {
          if (ov.kickMode === 'drop') action = undefined;
          else if (ov.kickMode === 'force') action = 'quick';
        }
        return { x: ov.x, y: ov.y, shift: ov.shift, action };
      });
    };
  };
}

function packSnapshot(arena, teamSize, isPeriodic) {
  const row = new Float32Array(ROW_WIDTH);
  const { ball, players } = arena;
  row[0] = ball.x;
  row[1] = ball.y;
  row[2] = ball.vx;
  row[3] = ball.vy;

  let bIdx = 0;
  let rIdx = 0;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    let off;
    if (p.team === 'blue') {
      if (bIdx >= 3) continue;
      off = 4 + bIdx * 6;
      bIdx++;
    } else {
      if (rIdx >= 3) continue;
      off = 22 + rIdx * 6;
      rIdx++;
    }
    row[off] = p.x;
    row[off + 1] = p.y;
    row[off + 2] = p.vx * FIELD_W;
    row[off + 3] = p.vy * FIELD_W;
    row[off + 4] = p.stamina;
    row[off + 5] = p.kickLock ? 1 : 0;
  }
  row[40] = teamSize;
  row[41] = -1; // dtBlueGoal (resolved at episode end)
  row[42] = -1; // dtRedGoal  (resolved at episode end)
  row[43] = isPeriodic ? 1 : 0;
  return row;
}

function simulateJob(job) {
  const { matchId, seed, format, tags, defenderRole, noiseMode, noiseRate, seconds, horizon } = job;
  const teamSize = format === '1v1' ? 1 : format === '2v2' ? 2 : 3;
  const totalSeconds = seconds + horizon;
  const sampleTicks = Math.round(seconds / DT);

  const controllerFactory = makeNoisyFactory(tags, seed, noiseMode, noiseRate);
  const match = createMatch(format, false, totalSeconds, seeded(seed ^ 0x517cc1b7), {
    seed,
    botTags: tags,
    defenderRole,
    controllerFactory,
    botAssets
  });

  const emittedRows = [];
  let episodeBuffer = [];
  let liveTicksElapsed = 0;
  let goalsInSampleWindow = 0;
  let bluePos = 0;
  let redPos = 0;
  let periodicCount = 0;
  let eventCount = 0;

  function flushEpisode(scoringTeam, goalTick) {
    for (let i = 0; i < episodeBuffer.length; i++) {
      const { epTick, row } = episodeBuffer[i];
      if (scoringTeam) {
        const dtSec = (goalTick - epTick) * DT;
        if (scoringTeam === 'blue') {
          row[41] = dtSec;
          if (dtSec > 0 && dtSec <= horizon) bluePos++;
        } else {
          row[42] = dtSec;
          if (dtSec > 0 && dtSec <= horizon) redPos++;
        }
      }
      emittedRows.push(row);
    }
    episodeBuffer = [];
  }

  let safety = 0;
  const maxSteps = (totalSeconds + 180) * 60;
  while (match.phase !== 'finished') {
    if (++safety > maxSteps) throw Error(`Match ${matchId} exceeded safety step limit`);
    const wasPlaying = match.phase === 'playing';
    match.step();
    if (!wasPlaying) continue;

    liveTicksElapsed++;
    const arena = match.arena;
    const ev = arena.lastStepEvents;
    const conceded = ev?.concedingTeam ?? null;

    if (conceded) {
      const scoringTeam = conceded === 'blue' ? 'red' : 'blue';
      if (liveTicksElapsed <= sampleTicks) goalsInSampleWindow++;
      flushEpisode(scoringTeam, arena.tick);
    } else if (liveTicksElapsed <= sampleTicks) {
      const isPeriodic = arena.tick % SAMPLE_STRIDE === 0;
      const isKick = Boolean(ev && ev.kicks && ev.kicks.length > 0);
      if (isPeriodic || isKick) {
        const row = packSnapshot(arena, teamSize, isPeriodic);
        episodeBuffer.push({ epTick: arena.tick, row });
        if (isPeriodic) periodicCount++;
        else eventCount++;
      }
    }
  }

  // Remaining episode ended cleanly at match clock (t = seconds + horizon),
  // so every buffered frame (t <= seconds) went >= horizon seconds without a goal.
  flushEpisode(null, 0);

  const flat = new Float32Array(emittedRows.length * ROW_WIDTH);
  for (let i = 0; i < emittedRows.length; i++) {
    flat.set(emittedRows[i], i * ROW_WIDTH);
  }

  return {
    meta: {
      matchId,
      split: job.split,
      seed,
      format,
      tags,
      defenderRole,
      noiseMode,
      noiseRate,
      score: match.score,
      goalsInSampleWindow,
      frames: emittedRows.length,
      periodicFrames: periodicCount,
      eventFrames: eventCount,
      bluePos,
      redPos
    },
    buffer: flat.buffer
  };
}

function weightedPick(items, r) {
  let acc = 0;
  for (const [val, w] of items) {
    acc += w;
    if (r < acc) return val;
  }
  return items[items.length - 1][0];
}

function buildJobs(count, baseSeed, seconds, horizon) {
  const rng = seeded(baseSeed);
  const fmtSpecs = [
    ...Array(6).fill('3v3_def'),
    ...Array(6).fill('3v3_std'),
    ...Array(5).fill('2v2'),
    ...Array(3).fill('1v1')
  ];
  const matchupWeights = [
    [['easy', 'easy'], 0.14],
    [['easy', 'H1'], 0.08],
    [['H1', 'easy'], 0.08],
    [['H1', 'H1'], 0.20],
    [['H1', 'hard'], 0.09],
    [['hard', 'H1'], 0.09],
    [['hard', 'hard'], 0.20],
    [['easy', 'hard'], 0.06],
    [['hard', 'easy'], 0.06]
  ];
  const noiseWeights = [
    [['none', 0.0], 0.65],
    [['blue', 0.10], 0.10],
    [['red', 0.10], 0.10],
    [['both', 0.08], 0.15]
  ];
  const fmtCounters = { '3v3_def': 0, '3v3_std': 0, '2v2': 0, '1v1': 0 };

  const jobs = [];
  for (let i = 0; i < count; i++) {
    const fmtSpec = fmtSpecs[i % fmtSpecs.length];
    const fmtIdx = fmtCounters[fmtSpec]++;
    const format = fmtSpec.startsWith('3v3') ? '3v3' : fmtSpec;
    const defenderRole = fmtSpec === '3v3_def' ? 'bot' : null;
    const tags = weightedPick(matchupWeights, rng());
    const [noiseMode, noiseRate] = weightedPick(noiseWeights, rng());
    const mod = fmtIdx % 10;
    const split = mod < 8 ? 'train' : mod === 8 ? 'val' : 'test';
    const seed = (baseSeed + 7919 * (i + 1)) >>> 0;
    jobs.push({
      matchId: i,
      split,
      seed,
      format,
      tags,
      defenderRole,
      noiseMode,
      noiseRate,
      seconds,
      horizon
    });
  }
  return jobs;
}

async function runMain() {
  const { values: opts } = parseArgs({
    options: {
      count: { type: 'string', default: '1500' },
      workers: { type: 'string', default: '8' },
      seconds: { type: 'string', default: '120' },
      horizon: { type: 'string', default: '8' },
      seed: { type: 'string', default: '20260410' },
      out: { type: 'string', default: DEFAULT_OUT }
    }
  });

  const count = Number(opts.count);
  const workers = Math.max(1, Math.min(12, Number(opts.workers)));
  const seconds = Number(opts.seconds);
  const horizon = Number(opts.horizon);
  const baseSeed = Number(opts.seed);
  const outDir = resolve(opts.out);

  mkdirSync(outDir, { recursive: true });
  setPriority(0, constants.priority.PRIORITY_BELOW_NORMAL);

  const jobs = buildJobs(count, baseSeed, seconds, horizon);
  const streams = {
    train: createWriteStream(join(outDir, 'train.f32')),
    val: createWriteStream(join(outDir, 'val.f32')),
    test: createWriteStream(join(outDir, 'test.f32'))
  };
  const splitTotals = {
    train: { matches: 0, frames: 0, periodicFrames: 0, eventFrames: 0, bluePos: 0, redPos: 0 },
    val: { matches: 0, frames: 0, periodicFrames: 0, eventFrames: 0, bluePos: 0, redPos: 0 },
    test: { matches: 0, frames: 0, periodicFrames: 0, eventFrames: 0, bluePos: 0, redPos: 0 }
  };
  const formatTotals = {
    '1v1': { matches: 0, frames: 0, goals: 0, pos: 0 },
    '2v2': { matches: 0, frames: 0, goals: 0, pos: 0 },
    '3v3': { matches: 0, frames: 0, goals: 0, pos: 0 }
  };

  const metas = new Array(count);
  const started = Date.now();
  let next = 0;
  let completed = 0;

  // Serialize results into split files cleanly in deterministic matchId order
  const pending = new Map();
  let nextWriteId = 0;

  function flushOrdered() {
    while (pending.has(nextWriteId)) {
      const { meta, buffer } = pending.get(nextWriteId);
      pending.delete(nextWriteId);
      metas[nextWriteId] = meta;

      const bytes = Buffer.from(buffer);
      streams[meta.split].write(bytes);

      const st = splitTotals[meta.split];
      st.matches++;
      st.frames += meta.frames;
      st.periodicFrames += meta.periodicFrames;
      st.eventFrames += meta.eventFrames;
      st.bluePos += meta.bluePos;
      st.redPos += meta.redPos;

      const ft = formatTotals[meta.format];
      ft.matches++;
      ft.frames += meta.frames;
      ft.goals += meta.goalsInSampleWindow;
      ft.pos += meta.bluePos + meta.redPos;

      nextWriteId++;
    }
  }

  const workerUrl = new URL(import.meta.url);
  await Promise.all(Array.from({ length: Math.min(workers, jobs.length) }, () => new Promise((done, fail) => {
    const w = new Worker(workerUrl);
    function sendNext() {
      if (next < jobs.length) w.postMessage(jobs[next++]);
      else w.postMessage(null);
    }
    w.on('message', msg => {
      pending.set(msg.meta.matchId, msg);
      flushOrdered();
      completed++;
      if (completed % 25 === 0 || completed === jobs.length) {
        const elapsed = (Date.now() - started) / 1000;
        const rate = completed / Math.max(elapsed, 0.001);
        const eta = (jobs.length - completed) / Math.max(rate, 0.001);
        console.error(
          `[${completed}/${jobs.length}] ${elapsed.toFixed(1)}s (${rate.toFixed(2)} m/s, ETA ${eta.toFixed(0)}s)`
        );
      }
      sendNext();
    });
    w.on('error', fail);
    w.on('exit', code => code ? fail(Error('worker exit ' + code)) : done());
    sendNext();
  })));

  flushOrdered();
  await Promise.all(Object.values(streams).map(s => new Promise((res, rej) => {
    s.on('error', rej);
    s.end(res);
  })));

  const elapsedSec = (Date.now() - started) / 1000;
  const manifest = {
    schema: 'rating-dataset-v1',
    rowWidth: ROW_WIDTH,
    sampleStride: SAMPLE_STRIDE,
    sampleHz: 60 / SAMPLE_STRIDE,
    seconds,
    horizon,
    baseSeed,
    elapsedSec: Math.round(elapsedSec * 10) / 10,
    splits: splitTotals,
    formats: formatTotals,
    matches: metas
  };
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  console.log('\nDataset collection complete:');
  console.log(`  Output: ${outDir} (${elapsedSec.toFixed(1)}s)`);
  for (const [k, s] of Object.entries(splitTotals)) {
    const posRate = s.frames ? ((s.bluePos + s.redPos) / (2 * s.frames) * 100).toFixed(2) : '0.00';
    console.log(
      `  ${k.padEnd(5)}: ${s.matches} matches, ${s.frames} frames (${s.periodicFrames} periodic + ${s.eventFrames} kick), ` +
      `pos_rate=${posRate}% (blue=${s.bluePos}, red=${s.redPos})`
    );
  }
  for (const [fmt, f] of Object.entries(formatTotals)) {
    const gpm = f.matches ? (f.goals / f.matches).toFixed(2) : '0.00';
    const pr = f.frames ? (f.pos / (2 * f.frames) * 100).toFixed(2) : '0.00';
    console.log(`  ${fmt.padEnd(5)}: ${f.matches} matches, ${f.frames} frames, goals/match=${gpm}, pos_rate=${pr}%`);
  }
}

if (!isMainThread) {
  parentPort.on('message', job => {
    if (job === null) {
      parentPort.close();
      return;
    }
    const result = simulateJob(job);
    parentPort.postMessage(result, [result.buffer]);
  });
} else if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMain();
}
