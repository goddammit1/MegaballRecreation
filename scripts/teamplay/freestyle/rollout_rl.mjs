// Parallel 3v3 rollout collector for F1 self-play + defense PPO + on-policy DAgger.
// Saves standard 60 Hz .bin captures (compatible with collect.mjs/wall.mjs/audit.py)
// and per-player 20 Hz RL transition buffers (.f32, 145 floats/step).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainThread } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { parallel, worker, root } from '../hard/rollouts.mjs';
import { botAssets } from '../../../prototype/js/node_bots.mjs';
import { createMatch } from '../../../prototype/js/match.js';
import { makeH1Controller, seeded } from '../../../prototype/js/h1_controller.js';
import { createPolicy } from '../../../prototype/js/h1/runtime_actor.mjs';
import { createHardPolicy } from '../../../prototype/js/hard/policy.mjs';
import { createFreestyle } from '../../../prototype/js/freestyle/policy.mjs';
import { FIELD } from '../../../prototype/js/config.js';

const W = FIELD.width, H = FIELD.height, X = W / 2, Y = H / 2;
const BIN_W = 48;
const RL_W = 145;
const colors = ['blue', 'red'];
const index = id => id ? Number(id.at(-1)) : -1;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function makeTrajectory(frames) {
  const values = new Float32Array(frames * BIN_W);
  let offset = 0;
  function step(event, players) {
    const { tick, ballAfter: b, kicks, contactPlayerId, rebounded, concedingTeam } = event;
    values.set([b.x - X, b.y - Y, b.vx, b.vy], offset);
    for (let i = 0; i < 6; i++) {
      const p = players[i];
      values.set([p.x - X, p.y - Y, p.vx * W, p.vy * W, p.stamina, +!!p.kickLock], offset + 4 + 6 * i);
    }
    const mask = kicks.reduce((m, k) => m | 1 << index(k.playerId), 0);
    values.set([tick, mask, index(contactPlayerId), +rebounded, colors.indexOf(concedingTeam),
      kicks[0]?.preVx ?? 0, kicks[0]?.preVy ?? 0, +(kicks[0]?.kind === 'super')], offset + 40);
    offset += BIN_W;
  }
  function save(path, meta) {
    const bytes = Buffer.from(values.buffer);
    writeFileSync(path, Buffer.concat([Buffer.from(JSON.stringify({
      ...meta, hz: 60, frames, width: BIN_W, sha: sha(bytes)
    }) + '\n'), bytes]));
  }
  return { step, save };
}

function makeRLFactory(tags, seed, weightsCur, weightsOpp, onStep) {
  const { model, decoder } = botAssets;
  const f1Cur = createFreestyle(model, decoder, weightsCur);
  const f1Opp = weightsOpp ? createFreestyle(model, decoder, weightsOpp) : null;
  const hard = tags.includes('hard') ? createHardPolicy(model, decoder, botAssets.hard.weights) : null;
  const h1 = tags.includes('H1') ? createPolicy(model, decoder) : null;
  let kickoff = 0;
  return format => {
    if (format !== '3v3') throw Error('3v3 only');
    const pair = tags.map((tag, side) => {
      if (tag === 'F1') return f1Cur.start(false, rec => onStep(side, rec));
      if (tag === 'F1_opp') return f1Opp.start(false, null);
      if (tag === 'hard') return hard.start(false);
      return h1;
    });
    const normTags = tags.map(t => (t === 'F1' || t === 'F1_opp') ? 'H1' : t);
    return makeH1Controller({
      tags: normTags, human: false, seed: seed + 101 * (++kickoff),
      policy: (history, side, random, options) => pair[side](history, side, random, options)
    });
  };
}

function packRow(rec, reward, done) {
  const row = new Float32Array(RL_W);
  row.set(rec.dIn, 0);
  row.set(rec.baseMove, 123);
  row[132] = rec.rawSprint;
  row[133] = rec.rawKick;
  row[134] = rec.defMode;
  row[135] = rec.sprintScale;
  row[136] = rec.temp;
  row[137] = rec.move;
  row[138] = rec.sprint;
  row[139] = rec.kick;
  row[140] = rec.moveMask;
  row[141] = rec.sprintMask;
  row[142] = rec.kickMask;
  row[143] = reward;
  row[144] = done;
  return row;
}

async function simulate(job) {
  const { id, seed, tags, seconds, out, weightsPath, oppWeightsPath, saveBin } = job;
  const curBytes = readFileSync(weightsPath);
  const weightsCur = JSON.parse(curBytes);
  const weightsOpp = oppWeightsPath ? JSON.parse(readFileSync(oppWeightsPath)) : null;

  // Per-side, per-player chronological trajectory buffers
  const logSides = tags.map((t, s) => t === 'F1' ? s : -1).filter(s => s >= 0);
  const pending = { 0: [null, null, null], 1: [null, null, null] };
  const playerRows = { 0: [[], [], []], 1: [[], [], []] };
  const prevState = {
    0: { weHave: false, theyHave: false, pinTicks: 0, phi: null },
    1: { weHave: false, theyHave: false, pinTicks: 0, phi: null }
  };
  const winAcc = {
    0: { r: 0, ownShot: false, oppShot: false, intercept: false, stealer: -1, done: 0 },
    1: { r: 0, ownShot: false, oppShot: false, intercept: false, stealer: -1, done: 0 }
  };

  function flushSide(side, extraR, done, players, indR = null) {
    const pend = pending[side];
    if (!pend[0] && !pend[1] && !pend[2]) return;
    const acc = winAcc[side];
    let teamR = acc.r + extraR;
    if (acc.oppShot) teamR -= 1.10;
    if (acc.ownShot) teamR += 0.65;
    if (acc.intercept) teamR += 0.25;
    for (let i = 0; i < 3; i++) {
      if (!pend[i]) continue;
      let pr = teamR + (indR ? indR[i] : 0) + (acc.stealer === i ? 0.15 : 0);
      if (players) {
        const p = players[side * 3 + i];
        if (p.stamina < 0.10 && pend[i].sprint) pr -= 0.004;
      }
      playerRows[side][i].push(packRow(pend[i], pr, done));
      pend[i] = null;
    }
    acc.r = 0; acc.ownShot = false; acc.oppShot = false; acc.intercept = false; acc.stealer = -1; acc.done = 0;
  }

  const options = {
    seed,
    botTags: tags.map(t => t === 'F1_opp' ? 'F1' : t),
    defenderRole: 'bot',
    controllerFactory: makeRLFactory(tags, seed, weightsCur, weightsOpp, (side, rec) => {
      pending[side][rec.i] = rec;
    })
  };
  const match = createMatch('3v3', false, seconds, undefined, options);
  const traj = saveBin ? makeTrajectory(seconds * 60) : null;
  let liveTick = 0;
  while (match.phase !== 'finished') {
    const live = match.phase === 'playing';
    match.step();
    if (!live) continue;
    liveTick++;
    const ev = match.arena.lastStepEvents;
    const players = match.arena.players;
    if (traj) traj.step(ev, players);

    const b = ev.ballAfter;
    const scoredIdx = colors.indexOf(ev.concedingTeam); // 0=blue conceded, 1=red conceded

    for (const side of logSides) {
      const sx = side === 0 ? 1 : -1;
      const bx = sx * (b.x - X), by = b.y - Y;
      const bvx = sx * b.vx, bvy = b.vy;
      const acc = winAcc[side];
      const ps = prevState[side];

      // Check kick events on this 60 Hz step
      for (const k of ev.kicks) {
        const ki = index(k.playerId);
        const kSide = ki >= 3 ? 1 : 0;
        if (kSide !== side) {
          // Opponent shot headed toward our goal?
          if (bvx < -220) {
            const tGoal = (-X - bx) / bvx;
            if (tGoal > 0 && tGoal < 1.15 && Math.abs(by + bvy * tGoal) < 162) acc.oppShot = true;
          }
        } else {
          // Our shot headed toward opponent goal?
          if (bvx > 220) {
            const tGoal = (X - bx) / bvx;
            if (tGoal > 0 && tGoal < 1.15 && Math.abs(by + bvy * tGoal) < 152) acc.ownShot = true;
          }
          // Clean defensive interception/clearance (not toward own goal)
          if (ps.theyHave && bx < 100 && bvx > -60) {
            acc.intercept = true;
            acc.stealer = ki % 3;
          }
        }
      }

      if (scoredIdx >= 0) {
        const goalR = scoredIdx === side ? -9.0 : 8.0;
        flushSide(side, goalR, 1, players);
        ps.weHave = false; ps.theyHave = false; ps.pinTicks = 0; ps.phi = null;
        continue;
      }

      // End of 20 Hz decision window (every 3rd live tick) or end of match
      const isEnd = match.phase === 'finished' || liveTick === seconds * 60;
      if (ev.tick % 3 === 0 || isEnd) {
        const ownP = players.slice(side * 3, side * 3 + 3);
        const oppP = players.slice((1 - side) * 3, (1 - side) * 3 + 3);
        let minOwn = 9999, minOpp = 9999, deep1 = 9999, deep2 = 9999;
        for (const p of ownP) {
          const px = sx * (p.x - X);
          const d = Math.hypot(px - bx, p.y - Y - by);
          if (d < minOwn) minOwn = d;
          if (px < deep1) { deep2 = deep1; deep1 = px; }
          else if (px < deep2) deep2 = px;
        }
        for (const p of oppP) {
          const d = Math.hypot(sx * (p.x - X) - bx, p.y - Y - by);
          if (d < minOpp) minOpp = d;
        }
        const weHave = minOwn < 115 && minOwn + 10 < minOpp;
        const theyHave = minOpp < 115 && minOpp + 10 < minOwn;

        // Potential-based shaping (Ng et al. 1999): gamma * Phi(s') - Phi(s).
        // Strictly unhackable by sitting back or oscillating; rewards real territory,
        // box danger resolution, ball control progress, and 1st+2nd defender goal-side cover.
        const bxNorm = bx / X;
        const boxCurve = bxNorm < 0 ? -0.32 * bxNorm * bxNorm : 0.24 * bxNorm * bxNorm;
        const ctrlAdv = Math.max(-1, Math.min(1, (minOpp - minOwn) / 200));
        const cover1 = Math.max(0, Math.min(1, (bx - deep1 + 30) / 200));
        const cover2 = Math.max(0, Math.min(1, (bx - deep2 + 20) / 220));
        const ownThreat = Math.max(0, Math.min(1, (100 - bx) / 500));
        const phi = 0.60 * bxNorm + boxCurve + 0.18 * ctrlAdv + 0.16 * cover1 + 0.12 * ownThreat * cover2;
        let stepR = ps.phi === null ? 0 : (0.992 * phi - ps.phi);
        ps.phi = phi;

        // Symmetric possession flip events (zero-sum over flip-flops)
        if (!ps.weHave && weHave) stepR += 0.12;
        if (!ps.theyHave && theyHave && bx < 120) stepR -= 0.12;

        // Only penalize genuine dead-ball stall pins (>0.7s)
        const bSpd = Math.hypot(bvx, bvy);
        if (bSpd < 40 && minOwn < 92 && minOpp < 92) ps.pinTicks++;
        else ps.pinTicks = 0;
        if (ps.pinTicks > 14) stepR -= 0.008;

        ps.weHave = weHave;
        ps.theyHave = theyHave;
        flushSide(side, stepR, isEnd ? 1 : 0, players);
      }
    }
  }

  // Concatenate contiguous per-player trajectories into one float32 shard
  let totalSteps = 0;
  for (const side of logSides) for (let i = 0; i < 3; i++) totalSteps += playerRows[side][i].length;
  const flat = new Float32Array(totalSteps * RL_W);
  let off = 0;
  for (const side of logSides) {
    for (let i = 0; i < 3; i++) {
      const list = playerRows[side][i];
      if (!list.length) continue;
      // Ensure final row of each player trajectory has done=1
      list[list.length - 1][144] = 1;
      for (const r of list) {
        flat.set(r, off);
        off += RL_W;
      }
    }
  }
  const rlPath = join(out, 'rl', `${String(id).padStart(4, '0')}.f32`);
  writeFileSync(rlPath, Buffer.from(flat.buffer));

  if (traj) {
    const cleanTags = tags.map(t => t === 'F1_opp' ? 'F1' : t);
    const binPath = join(out, 'matches', `${cleanTags.join('-')}-${seed}-${id}.bin`);
    traj.save(binPath, {
      tags: cleanTags, seed, formation: 'defender', sources: match.botSources(),
      score: match.score, variant: sha(curBytes),
      base: botAssets.manifest.modelSha, gameplay: botAssets.versions['./js/gameplay.js']
    });
  }
  return { id, seed, tags, score: match.score, steps: totalSteps };
}

async function run() {
  const { values: opts } = parseArgs({
    options: {
      weights: { type: 'string', default: 'prototype/js/freestyle/weights.json' },
      pool: { type: 'string', default: '' },
      out: { type: 'string', required: true },
      seed: { type: 'string', default: '9100001' },
      hard: { type: 'string', default: '24' },
      self: { type: 'string', default: '14' },
      h1: { type: 'string', default: '6' },
      seconds: { type: 'string', default: '120' },
      workers: { type: 'string', default: '8' },
      noBins: { type: 'boolean', default: false }
    }
  });
  const out = resolve(opts.out);
  const saveBin = !opts.noBins;
  mkdirSync(join(out, 'rl'), { recursive: true });
  if (saveBin) mkdirSync(join(out, 'matches'), { recursive: true });

  const weightsPath = resolve(opts.weights);
  const pool = opts.pool ? opts.pool.split(',').filter(Boolean).map(p => resolve(p)) : [];
  const baseSeed = Number(opts.seed);
  const seconds = Number(opts.seconds);
  const rng = seeded(baseSeed * 17 + 31);
  const jobs = [];
  let s = baseSeed;

  // 1. Pairs vs hard (both sides!)
  const nHard = Number(opts.hard);
  for (let i = 0; i < nHard; i++) {
    jobs.push({ id: jobs.length, seed: s++, tags: ['F1', 'hard'], seconds, out, weightsPath, oppWeightsPath: null, saveBin });
    jobs.push({ id: jobs.length, seed: s++, tags: ['hard', 'F1'], seconds, out, weightsPath, oppWeightsPath: null, saveBin });
  }
  // 2. Self-play (mirror F1-F1 + vs pool champions)
  const nSelf = Number(opts.self);
  for (let i = 0; i < nSelf; i++) {
    if (pool.length && i % 2 === 1) {
      const opp = pool[Math.floor(rng() * pool.length)];
      const flip = i % 4 === 3;
      jobs.push({
        id: jobs.length, seed: s++, tags: flip ? ['F1_opp', 'F1'] : ['F1', 'F1_opp'],
        seconds, out, weightsPath, oppWeightsPath: opp, saveBin
      });
    } else {
      jobs.push({ id: jobs.length, seed: s++, tags: ['F1', 'F1'], seconds, out, weightsPath, oppWeightsPath: null, saveBin });
    }
  }
  // 3. Pairs vs H1 (both sides!)
  const nH1 = Number(opts.h1);
  for (let i = 0; i < nH1; i++) {
    jobs.push({ id: jobs.length, seed: s++, tags: ['F1', 'H1'], seconds, out, weightsPath, oppWeightsPath: null, saveBin });
    jobs.push({ id: jobs.length, seed: s++, tags: ['H1', 'F1'], seconds, out, weightsPath, oppWeightsPath: null, saveBin });
  }

  const results = await parallel(jobs, import.meta.url, Number(opts.workers));
  writeFileSync(join(out, 'rl', 'manifest.json'), JSON.stringify(results));

  // Quick training-match scoreboard summary
  let hardGF = 0, hardGA = 0, hardN = 0, h1GF = 0, h1GA = 0, h1N = 0, totalSteps = 0;
  for (const r of results) {
    totalSteps += r.steps;
    if (r.tags.includes('hard')) {
      const f1Blue = r.tags[0] === 'F1';
      hardGF += f1Blue ? r.score.blue : r.score.red;
      hardGA += f1Blue ? r.score.red : r.score.blue;
      hardN++;
    } else if (r.tags.includes('H1')) {
      const f1Blue = r.tags[0] === 'F1';
      h1GF += f1Blue ? r.score.blue : r.score.red;
      h1GA += f1Blue ? r.score.red : r.score.blue;
      h1N++;
    }
  }
  console.log(`rollout_rl: ${results.length} matches, ${totalSteps} steps | train vs hard ${hardGF}:${hardGA} (${hardN}g) | train vs H1 ${h1GF}:${h1GA} (${h1N}g)`);
}

if (!isMainThread) worker(simulate);
else await run();
