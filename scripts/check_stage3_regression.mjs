import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { physics as P, DT } from '../prototype/js/arena.js';
import { replay, names as REF_NAMES } from '../prototype/js/reference.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM } from '../prototype/js/config.js';
import { CONTACT_PRESETS, DEFAULT_CONTACT_PRESET } from '../prototype/js/gameplay.js';
import samples from '../prototype/reference.json' with { type: 'json' };
import snapshot from '../data/contact_2860.json' with { type: 'json' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const holdoutCorpus = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage3/passive_corpus_holdout.json'), 'utf8')
);
const baseline = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage3/stage3_baseline_metrics.json'), 'utf8')
);

const preset = CONTACT_PRESETS[DEFAULT_CONTACT_PRESET];
assert.equal(DEFAULT_CONTACT_PRESET, 'm8_e15_r120');

// 1. Unbiased passive holdout evaluation (N = 16) matching Stage 3 eval_holdout.mjs
const W_Y = 1629.5;
const H_Y = 810 * W_Y / 1630;
const HALF_W = W_Y / 2;
const HALF_H = H_Y / 2;

let holdBallSum = 0;
let holdPlayerSum = 0;
for (const ev of holdoutCorpus) {
  const tr = ev.traj;
  const x0 = [tr[2].bx, tr[2].by];
  const v0 = [(tr[2].bx - tr[0].bx) / (2 * DT), (tr[2].by - tr[0].by) / (2 * DT)];
  const y0 = [tr[2].px, tr[2].py];
  const u0 = [(tr[2].px - tr[0].px) / (2 * DT), (tr[2].py - tr[0].py) / (2 * DT)];
  const state = {
    ball: { position: [(x0[0] + HALF_W) / W_Y, (x0[1] + HALF_H) / W_Y], velocity: [v0[0] / W_Y, v0[1] / W_Y], goal: null },
    contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: P.PLAYER_RADIUS + preset.ballRadiusPx / P.REFERENCE },
    extents: [1, H_Y / W_Y],
    range: P.RANGE,
    rebounds: 0,
  };
  const body = { id: 'p0', inset: 0, position: [(y0[0] + HALF_W) / W_Y, (y0[1] + HALF_H) / W_Y], velocity: [u0[0] / W_Y, u0[1] / W_Y] };
  const targetVel = [u0[0] / W_Y, u0[1] / W_Y];
  const bTargets = tr.slice(3, 11).map(r => [r.bx, r.by]);
  const pTargets = tr.slice(3, 11).map(r => [r.px, r.py]);
  let bSum = 0, pSum = 0, cnt = 0;
  for (let i = 0; i < 8; i++) {
    const rate = 16.0;
    const blend = -Math.expm1(-rate * DT);
    const rTime = blend / rate;
    body.position[0] += targetVel[0] * DT + (body.velocity[0] - targetVel[0]) * rTime;
    body.position[1] += targetVel[1] * DT + (body.velocity[1] - targetVel[1]) * rTime;
    body.velocity[0] += (targetVel[0] - body.velocity[0]) * blend;
    body.velocity[1] += (targetVel[1] - body.velocity[1]) * blend;
    P.stepArena(state, [body], 0);
    if (i >= 2) {
      const bx = state.ball.position[0] * W_Y - HALF_W;
      const by = state.ball.position[1] * W_Y - HALF_H;
      const px = body.position[0] * W_Y - HALF_W;
      const py = body.position[1] * W_Y - HALF_H;
      bSum += Math.hypot(bx - bTargets[i][0], by - bTargets[i][1]);
      pSum += Math.hypot(px - pTargets[i][0], py - pTargets[i][1]);
      cnt++;
    }
  }
  holdBallSum += bSum / cnt;
  holdPlayerSum += pSum / cnt;
}
const holdBall = holdBallSum / holdoutCorpus.length;
const holdPlayer = holdPlayerSum / holdoutCorpus.length;
const holdComb = 0.5 * (holdBall + holdPlayer);
console.log(`Holdout passive (N=${holdoutCorpus.length}): ball=${holdBall.toFixed(3)} px, player=${holdPlayer.toFixed(3)} px, comb=${holdComb.toFixed(3)} px`);
assert.ok(holdComb <= 4.95, `Holdout comb RMSE too high: ${holdComb.toFixed(3)}`);
assert.ok(Math.abs(holdComb - baseline.holdout_unbiased_passive.comb_px) < 0.02, 'Holdout baseline drift detected');

// 2. Player-order permutation invariance & 8/8 wall squeeze tests
const sep = P.PLAYER_RADIUS + preset.ballRadiusPx / P.REFERENCE;
const tol = 0.01 / P.REFERENCE;
const gap = (a, b) => Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]);

const [, saved, input] = snapshot;
const baseState = structuredClone(saved);
baseState.contact = { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep };
P.stepArena(baseState, structuredClone(input), 0);
for (let i = 0; i < input.length; i++) {
  const st = structuredClone(saved);
  st.contact = { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep };
  const pls = structuredClone([...input.slice(i), ...input.slice(0, i)].reverse());
  P.stepArena(st, pls, 0);
  const diff = Math.hypot(st.ball.position[0] - baseState.ball.position[0], st.ball.position[1] - baseState.ball.position[1]) * P.REFERENCE;
  assert.equal(diff, 0, `Order diff non-zero at permutation ${i}: ${diff}`);
}

let sqPass = 0;
for (const axis of [0, 1]) for (const sign of [-1, 1]) for (const radial of [true, false]) {
  const s = { ball: { position: [0.5, 0.25], velocity: [0, 0] }, extents: [1, 0.5], rebounds: 0 };
  const wall = sign < 0 ? (axis === 0 ? P.END_INSET : P.INSET) : s.extents[axis] - (axis === 0 ? P.END_INSET : P.INSET);
  s.ball.position[axis] = wall;
  const players = [-1, 1].map(side => {
    const p = { id: String(side), position: [...s.ball.position], velocity: [0, 0], inset: 0 };
    p.position[axis] -= sign * 0.6 * sep;
    p.position[1 - axis] += side * 0.8 * sep;
    return p;
  });
  let ok = true;
  for (let t = 0; t < 120; t++) {
    for (const p of players) {
      const d = gap(p, s.ball);
      if (radial) p.velocity = p.position.map((x, a) => 0.108 * (s.ball.position[a] - x) / d);
      else { p.velocity[axis] = sign * 0.108; p.velocity[1 - axis] = -Number(p.id) * 0.09; }
      for (let a = 0; a < 2; a++) p.position[a] += p.velocity[a] * DT;
    }
    P.stepArena(s, players, 0);
    if (players.some(p => gap(s.ball, p) < sep - tol) || gap(players[0], players[1]) < 2 * P.PLAYER_RADIUS - tol || s.rebounds !== 0) {
      ok = false;
      break;
    }
    if (radial && Math.abs(s.ball.position[axis] - wall) >= tol) { ok = false; break; }
    if (!radial && Math.abs(s.ball.position[axis] - wall) > sep) break;
  }
  if (!radial && Math.abs(s.ball.position[axis] - wall) <= sep) ok = false;
  if (ok) sqPass++;
}
console.log(`Invariants: order_diff=0.000 px, wall_squeeze=${sqPass}/8`);
assert.equal(sqPass, 8, `Wall squeeze failed: ${sqPass}/8`);

// 3. Regression clips + shifted 11914 diagnostic + 7-segment 11914 diagnostic
const regContact = { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, ballRadiusPx: preset.ballRadiusPx };
const regLimits = { 9148: 6.5, 11874: 5.0, 11914: 55.0, 3288: 1.0 };
for (const s of samples) {
  const rows = replay(s, false, regContact);
  const test = s.pair ? rows : rows.slice(1);
  const rms = Math.sqrt(test.reduce((sum, r) => sum + r.error ** 2, 0) / test.length);
  console.log(`Clip ${s.start}: RMSE=${rms.toFixed(3)} px (limit < ${regLimits[s.start]})`);
  assert.ok(rms < regLimits[s.start]);
}

const s11914 = samples.find(s => s.start === 11914);
const s11914Shifted = structuredClone(s11914);
// Shift ingannamorte (index 4 -> columns 4+2*4=12, 13) by (-4, +4) px
for (const row of s11914Shifted.frames) {
  row[12] -= 4;
  row[13] += 4;
}
const shiftedRows = replay(s11914Shifted, false, regContact).slice(1);
const shiftedRms = Math.sqrt(shiftedRows.reduce((sum, r) => sum + r.error ** 2, 0) / shiftedRows.length);
console.log(`Diagnostic 11914 (ingannamorte shifted -4,+4 px): RMSE=${shiftedRms.toFixed(3)} px (baseline 3.531)`);
assert.ok(shiftedRms < 4.5, `Shifted 11914 RMSE unexpected: ${shiftedRms.toFixed(3)}`);

// 7-segment 11914 fresh-restart diagnostic
const W = P.REFERENCE;
const size = [1, FIELD.height / FIELD.width];
const ticksMap = new Map(s11914.frames.map(r => [r[1], r]));
const tl = [];
for (const row of ticksMap.values()) {
  const prev = tl.at(-1);
  if (prev) {
    for (let t = prev[1] + 1; t < row[1]; t++) {
      const f = (t - prev[1]) / (row[1] - prev[1]);
      tl.push(row.map((v, i) => prev[i] + (v - prev[i]) * f));
    }
  }
  tl.push(row);
}
const posOf = (row, id) => size.map((ext, ax) => ext / 2 + row[2 + 2 * id + ax] / W);
function fitSegVel(iStart) {
  if (iStart >= 2) {
    const i0 = Math.max(0, iStart - 4);
    return [0, 1].map(ax => {
      let cross = 0, sq = 0;
      for (let k = i0; k < iStart; k++) {
        const t = (k - iStart) * DT;
        const h = -Math.expm1(-P.DAMPING * t) / P.DAMPING;
        cross += h * (tl[k][ax + 2] - tl[iStart][ax + 2]);
        sq += h * h;
      }
      return cross / (sq * W);
    });
  }
  const r0 = tl[iStart], r1 = tl[iStart + 2];
  const dt = (r1[1] - r0[1]) * DT;
  return [(r1[2] - r0[2]) / (dt * W), (r1[3] - r0[3]) / (dt * W)];
}
const startIdx = tl.findIndex(r => r[0] === 11914);
const segDefs = [
  { name: '1_init_pre_kick', i0: 0, i1: startIdx, limit: 5.0 },
  { name: '2_active_kick', i0: startIdx, i1: tl.findIndex(r => r[1] === 63), limit: 5.0 },
  { name: '3_pre_wall_flight', i0: tl.findIndex(r => r[1] === 63), i1: tl.findIndex(r => r[1] === 71), limit: 25.0 },
  { name: '4_top_wall_bounce', i0: tl.findIndex(r => r[1] === 70), i1: tl.findIndex(r => r[1] === 75), limit: 5.0 },
  { name: '5_post_wall_flight', i0: tl.findIndex(r => r[1] === 75), i1: tl.findIndex(r => r[1] === 88), limit: 5.0 },
  { name: '6_player_contact', i0: tl.findIndex(r => r[1] === 87), i1: tl.findIndex(r => r[1] === 95), limit: 2.0 },
  { name: '7_post_contact', i0: tl.findIndex(r => r[1] === 95), i1: tl.length - 1, limit: 1.5 },
];
for (const seg of segDefs) {
  const ballR = preset.ballRadiusPx / W;
  const st = {
    ball: { position: posOf(tl[seg.i0], 0), velocity: fitSegVel(seg.i0), goal: { top: GOAL_TOP / FIELD.width + ballR, bottom: GOAL_BOTTOM / FIELD.width - ballR } },
    contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: P.PLAYER_RADIUS + ballR },
    extents: size, rebounds: 0, range: P.RANGE,
  };
  const errs = [];
  for (let i = seg.i0; i <= seg.i1; i++) {
    const row = tl[i];
    if (i > seg.i0) {
      const bodies = REF_NAMES.map((id, j) => {
        const cur = posOf(row, j + 1);
        const prv = posOf(tl[i - 1], j + 1);
        return { id, inset: 0, position: cur, velocity: cur.map((x, a) => (x - prv[a]) / DT) };
      });
      P.stepArena(st, bodies, 0);
    }
    if (seg.name === '2_active_kick' && Math.round(row[1]) === 59) {
      P.kickBall(st, { id: 'Akashi', inset: 0, position: posOf(row, 1), velocity: [0, 0] });
    }
    if (i > seg.i0) {
      const tgt = posOf(row, 0);
      errs.push(W * Math.hypot(st.ball.position[0] - tgt[0], st.ball.position[1] - tgt[1]));
    }
  }
  const segRms = Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length);
  console.log(`11914 ${seg.name}: RMSE=${segRms.toFixed(3)} px (limit < ${seg.limit})`);
  assert.ok(segRms < seg.limit, `Segment ${seg.name} exceeded limit: ${segRms.toFixed(3)}`);
}
console.log('Stage 3 regression checks passed.');
