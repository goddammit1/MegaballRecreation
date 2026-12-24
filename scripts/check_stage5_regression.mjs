import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { physics as P, DT, createArena } from '../prototype/js/arena.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM } from '../prototype/js/config.js';
import {
  CONTACT_PRESETS,
  DEFAULT_CONTACT_PRESET,
  DEDUP_KICK_NET_GAIN,
} from '../prototype/js/gameplay.js';
import { replay as prodReplay } from '../prototype/js/reference.js';
import samples from '../prototype/reference.json' with { type: 'json' };
import snapshot from '../data/contact_2860.json' with { type: 'json' };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const ppHold = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage5/pp_corpus_holdout.json'), 'utf8')
);
const refHold = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage4/referee_kicks_holdout.json'), 'utf8')
);
const baseline = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage5/stage5_baseline_metrics.json'), 'utf8')
);

const preset = CONTACT_PRESETS[DEFAULT_CONTACT_PRESET];
const sep = P.PLAYER_RADIUS + preset.ballRadiusPx / P.REFERENCE;
const W = 1629.5;
const H_Y = 810 * W / 1630;
const HALF_W = W / 2;
const HALF_H = H_Y / 2;
const rmse = (arr) => Math.sqrt(arr.reduce((s, x) => s + x * x, 0) / arr.length);

// 1. Default opt-in toggle state check (M0 baseline remains default)
assert.equal(DEDUP_KICK_NET_GAIN, false);

// 2. Player-player collision invariants (Section 5.3)
{
  const posErrs = [];
  for (const ev of ppHold) {
    const tr = ev.traj;
    const idxM2 = tr.findIndex((r) => r.k === -2);
    const idxM4 = tr.findIndex((r) => r.k === -4);
    if (idxM2 < 0 || idxM4 < 0) continue;
    const r0 = tr[idxM2], rPre = tr[idxM4];
    const dtPre = (r0.k - rPre.k) * DT;
    const u1 = [(r0.p1x - rPre.p1x) / (dtPre * W), (r0.p1y - rPre.p1y) / (dtPre * W)];
    const u2 = [(r0.p2x - rPre.p2x) / (dtPre * W), (r0.p2y - rPre.p2y) / (dtPre * W)];
    const p1 = { id: 'p1', inset: 0, position: [(r0.p1x + HALF_W) / W, (r0.p1y + HALF_H) / W], velocity: [...u1] };
    const p2 = { id: 'p2', inset: 0, position: [(r0.p2x + HALF_W) / W, (r0.p2y + HALF_H) / W], velocity: [...u2] };
    const st = {
      ball: { position: [0.05, 0.05], velocity: [0, 0], goal: null },
      contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep },
      extents: [1, H_Y / W], range: P.RANGE, rebounds: 0,
    };
    for (let i = idxM2 + 1; i < tr.length && tr[i].k <= 6; i++) {
      const r = tr[i], rp = tr[i - 1], dtk = Math.max(1, r.k - rp.k);
      for (let sub = 0; sub < dtk; sub++) {
        const rate = 16.0, blend = -Math.expm1(-rate * DT), rTime = blend / rate;
        for (const [b, tv] of [[p1, u1], [p2, u2]]) {
          b.position[0] += tv[0] * DT + (b.velocity[0] - tv[0]) * rTime;
          b.position[1] += tv[1] * DT + (b.velocity[1] - tv[1]) * rTime;
          b.velocity[0] += (tv[0] - b.velocity[0]) * blend;
          b.velocity[1] += (tv[1] - b.velocity[1]) * blend;
        }
        P.solveContacts(st, [p1, p2], false);
      }
      if (r.k >= 0 && r.k <= 5) {
        posErrs.push(Math.hypot((p1.position[0] * W - HALF_W) - r.p1x, (p1.position[1] * W - HALF_H) - r.p1y));
        posErrs.push(Math.hypot((p2.position[0] * W - HALF_W) - r.p2x, (p2.position[1] * W - HALF_H) - r.p2y));
      }
    }
  }
  const ppRmse = rmse(posErrs);
  console.log(`PP holdout (N=${ppHold.length}): RMSE 0..5=${ppRmse.toFixed(3)} px`);
  assert.ok(ppRmse < 5.0, `PP holdout RMSE too high: ${ppRmse}`);
  assert.ok(Math.abs(ppRmse - baseline.M0_AI0_baseline_100m.pp_holdout_rmse_0_5_px) < 0.05);

  // Synthetic equal-mass, e_pp=0, full tangential retention check
  const sepPP = 2 * P.PLAYER_RADIUS;
  const pA = { id: 'a', inset: 0, position: [0.5 - sepPP + 0.0005, 0.25], velocity: [0.108, 0.04] };
  const pB = { id: 'b', inset: 0, position: [0.5, 0.25], velocity: [0, 0] };
  const st = { ball: { position: [0.1, 0.1], velocity: [0, 0], goal: null }, contact: { restitution: 0.15, playerInverseMass: 0.125 }, extents: [1, 0.5], range: 62, rebounds: 0 };
  P.solveContacts(st, [pA, pB], false);
  assert.ok(Math.abs(pA.velocity[0] - 0.054) < 1e-10);
  assert.ok(Math.abs(pB.velocity[0] - 0.054) < 1e-10);
  assert.ok(Math.abs(pA.velocity[1] - 0.04) < 1e-10);

  const s3288 = samples.find((s) => s.start === 3288);
  const r3288 = prodReplay(s3288, false, { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, ballRadiusPx: preset.ballRadiusPx });
  const rms3288 = Math.sqrt(r3288.reduce((s, r) => s + r.error ** 2, 0) / r3288.length);
  assert.ok(rms3288 < 1.0);
}

// 3. Expanded wall & corner squeeze invariants (Section 5.6) under BOTH dedupKickNetGain=false and true
function checkWallAndOrder(dedupFlag) {
  const tol = 0.01 / P.REFERENCE;
  const gap = (a, b) => Math.hypot(a.position[0] - b.position[0], a.position[1] - b.position[1]);

  // 8/8 wall squeeze
  let sq = 0;
  for (const axis of [0, 1]) for (const sign of [-1, 1]) for (const radial of [true, false]) {
    const s = {
      ball: { position: [0.5, 0.25], velocity: [0, 0] },
      contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep, dedupKickNetGain: dedupFlag },
      extents: [1, 0.5], rebounds: 0,
    };
    const wall = sign < 0 ? (axis === 0 ? P.END_INSET : P.INSET) : s.extents[axis] - (axis === 0 ? P.END_INSET : P.INSET);
    s.ball.position[axis] = wall;
    const pls = [-1, 1].map((side) => {
      const p = { id: String(side), position: [...s.ball.position], velocity: [0, 0], inset: 0 };
      p.position[axis] -= sign * 0.6 * sep;
      p.position[1 - axis] += side * 0.8 * sep;
      return p;
    });
    let ok = true;
    for (let t = 0; t < 120; t++) {
      for (const p of pls) {
        const d = gap(p, s.ball);
        if (radial) p.velocity = p.position.map((x, a) => 0.108 * (s.ball.position[a] - x) / d);
        else { p.velocity[axis] = sign * 0.108; p.velocity[1 - axis] = -Number(p.id) * 0.09; }
        for (let a = 0; a < 2; a++) p.position[a] += p.velocity[a] * DT;
      }
      P.stepArena(s, pls, 0);
      if (pls.some((p) => gap(s.ball, p) < sep - tol) || gap(pls[0], pls[1]) < 2 * P.PLAYER_RADIUS - tol || s.rebounds !== 0) { ok = false; break; }
      if (radial && Math.abs(s.ball.position[axis] - wall) >= tol) { ok = false; break; }
      if (!radial && Math.abs(s.ball.position[axis] - wall) > sep) break;
    }
    if (!radial && Math.abs(s.ball.position[axis] - wall) <= sep) ok = false;
    if (ok) sq++;
  }
  assert.equal(sq, 8, `Wall squeeze failed for dedup=${dedupFlag}: ${sq}/8`);

  // Corner 3-player battle & post pinch & kick-on-pinned-ball energy check
  const H = FIELD.height / FIELD.width;
  const cornerState = {
    ball: { position: [P.END_INSET, P.INSET], velocity: [0, 0] },
    contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep, dedupKickNetGain: dedupFlag },
    extents: [1, H], range: P.RANGE, rebounds: 0,
  };
  const cPlayers = [
    { id: 'c0', position: [P.END_INSET + sep * 0.95, P.INSET + sep * 0.3], velocity: [0, 0], inset: 0 },
    { id: 'c1', position: [P.END_INSET + sep * 0.3, P.INSET + sep * 0.95], velocity: [0, 0], inset: 0 },
    { id: 'c2', position: [P.END_INSET + sep * 1.1, P.INSET + sep * 1.1], velocity: [0, 0], inset: 0 },
  ];
  for (let t = 0; t < 60; t++) {
    for (const p of cPlayers) {
      const d = Math.max(1e-9, gap(p, cornerState.ball));
      p.velocity = [0.108 * (cornerState.ball.position[0] - p.position[0]) / d, 0.108 * (cornerState.ball.position[1] - p.position[1]) / d];
      p.position[0] += p.velocity[0] * DT; p.position[1] += p.velocity[1] * DT;
    }
    P.stepArena(cornerState, cPlayers, 0);
    for (const p of cPlayers) assert.ok(gap(cornerState.ball, p) >= sep - tol);
    assert.ok(Math.hypot(...cornerState.ball.velocity) < 0.25);
  }

  // Player-order invariance
  const [, saved, input] = snapshot;
  const st0 = structuredClone(saved);
  st0.contact = { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep, dedupKickNetGain: dedupFlag };
  P.stepArena(st0, structuredClone(input), 0);
  const st1 = structuredClone(saved);
  st1.contact = { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep, dedupKickNetGain: dedupFlag };
  P.stepArena(st1, structuredClone([...input].reverse()), 0);
  const orderDiff = Math.hypot(st0.ball.position[0] - st1.ball.position[0], st0.ball.position[1] - st1.ball.position[1]) * P.REFERENCE;
  assert.equal(orderDiff, 0, `Order diff non-zero for dedup=${dedupFlag}: ${orderDiff}`);
}

checkWallAndOrder(false);
checkWallAndOrder(true);

// 4. Verify opt-in G1c_net_dv toggle (`dedupKickNetGain: true`) on close opposing kicks (N=14), 3rd-player continuity, & dual-kick order invariance
{
  const cleanHold = refHold.filter((e) => e.is_clean_kick && e.kicker_pid > 0);
  const closeHold = cleanHold.filter((e) => e.d_min_win_px != null && e.d_min_win_px <= 49.0 && e.v_close > 0.02);
  const err1_3 = [];
  for (const ev of closeHold) {
    const tr = ev.traj;
    const idx0 = tr.findIndex((r) => r.k === 0);
    const rStart = tr[idx0 - 2];
    const scalePre = Math.exp(P.DAMPING * (ev.tau_ticks + 2) * DT);
    const state = {
      ball: { position: [(rStart.bx + HALF_W) / W, (rStart.by + HALF_H) / W], velocity: [ev.vin_x * scalePre, ev.vin_y * scalePre], goal: null },
      contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep, dedupKickNetGain: true },
      extents: [1, H_Y / W], range: P.RANGE, rebounds: 0,
    };
    const kickTickK = Math.max(-1, Math.min(1, Math.round(ev.tau_ticks)));
    const strength = ev.verified_gold ? P.KICK * 1.3 : P.KICK;
    for (let i = idx0 - 1; i < Math.min(tr.length, idx0 + 4); i++) {
      const r = tr[i], rp = tr[i - 1];
      const bodies = [{ id: 'kicker', inset: 0, position: [(r.px + HALF_W) / W, (r.py + HALF_H) / W], velocity: [(r.px - rp.px) / (DT * W), (r.py - rp.py) / (DT * W)] }];
      for (let oi = 0; oi < (r.other_players?.length ?? 0); oi++) {
        const op = r.other_players[oi], prevOp = rp.other_players?.[oi];
        bodies.push({ id: `o${oi}`, inset: 0, position: [(op[0] + HALF_W) / W, (op[1] + HALF_H) / W], velocity: prevOp ? [(op[0] - prevOp[0]) / (DT * W), (op[1] - prevOp[1]) / (DT * W)] : [0, 0] });
      }
      P.stepArena(state, bodies, r.k === kickTickK ? strength : 0);
      if (r.k >= 1 && r.k <= 3) err1_3.push(Math.hypot(state.ball.position[0] * W - HALF_W - r.bx, state.ball.position[1] * W - HALF_H - r.by));
    }
  }
  const closeRmse = rmse(err1_3);
  console.log(`G1c_net_dv toggle close opposing kicks (N=${closeHold.length}): RMSE 1..3=${closeRmse.toFixed(2)} px (limit <= 12.0 px)`);
  assert.ok(closeRmse <= 12.0, `Close kick RMSE exceeded 12 px: ${closeRmse}`);

  // 3rd-player continuity sweep
  let prevSpd = null, maxJump = 0;
  for (let d3 = 48; d3 <= 200; d3 += 2) {
    const st = {
      ball: { position: [0.5, 0.25], velocity: [-0.14, 0], goal: null },
      contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep, dedupKickNetGain: true },
      extents: [1, 0.5], range: P.RANGE, rebounds: 0,
    };
    const kicker = { id: 'k', inset: 0, position: [0.5 - 46 / P.REFERENCE, 0.25], velocity: [0.108, 0] };
    const p3 = { id: 'p3', inset: 0, position: [0.5 + d3 / P.REFERENCE, 0.25], velocity: [-0.108, 0] };
    P.stepArena(st, [kicker, p3], P.KICK);
    const spd = Math.hypot(st.ball.velocity[0], st.ball.velocity[1]);
    if (prevSpd !== null) maxJump = Math.max(maxJump, Math.abs(spd - prevSpd));
    prevSpd = spd;
  }
  console.log(`G1c_net_dv 3rd-player continuity max jump: ${maxJump.toFixed(6)} W/s`);
  assert.ok(maxJump < 0.005, `3rd-player discontinuity detected: ${maxJump}`);

  // Dual simultaneous kick order invariance in createArena with dedupKickNetGain=true
  const runDual = (swap) => {
    const mk = (team, id, x, vx) => ({
      team, name: id, presetId: 'dida',
      x: FIELD.width * x, y: FIELD.height * 0.5,
      r: 35.5, runSpeed: 0.108, sprintSpeed: 0.1404,
      vx, vy: 0, sprintTrail: [], facingX: 1, facingY: 0,
    });
    const pls = swap
      ? [mk('red', 'r1', 0.525, -0.108), mk('blue', 'b0', 0.475, 0.108)]
      : [mk('blue', 'b0', 0.475, 0.108), mk('red', 'r1', 0.525, -0.108)];
    const arena = createArena(pls, { dedupKickNetGain: true });
    arena.step([{ x: 1, y: 0, action: 'quick' }, { x: -1, y: 0, action: 'quick' }]);
    return [arena.ball.vx, arena.ball.vy];
  };
  const v0 = runDual(false);
  const v1 = runDual(true);
  const dualDiff = Math.hypot(v0[0] - v1[0], v0[1] - v1[1]);
  console.log(`G1c_net_dv dual kick order diff: ${dualDiff.toFixed(6)} px/s`);
  assert.equal(dualDiff, 0, `Dual kick order diff non-zero under dedupKickNetGain: ${dualDiff}`);
}

console.log('Stage 5 regression checks passed.');
