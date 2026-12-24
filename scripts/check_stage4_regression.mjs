import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { physics as P, DT, createArena } from '../prototype/js/arena.js';
import { FIELD } from '../prototype/js/config.js';
import {
  QUICK_KICK,
  MATCH_CONTACT,
  createDisplayBall,
} from '../prototype/js/gameplay.js';
import { createMatch } from '../prototype/js/match.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const refHold = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage4/referee_kicks_holdout.json'), 'utf8')
);
const povHold = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage4/pov_kicks_holdout.json'), 'utf8')
);
const baseline = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'data/stage4/stage4_baseline_metrics.json'), 'utf8')
);

// 1. Parameter lock against Stage 4 baseline
assert.equal(P.KICK, 0.334);
assert.equal(QUICK_KICK, 0.334);
assert.equal(P.RANGE, 62);

const preset = MATCH_CONTACT;
assert.equal(preset.restitution, 0.15);
assert.equal(preset.playerInverseMass, 0.125);
assert.equal(preset.ballRadiusPx, 12.0);
const sep = P.PLAYER_RADIUS + preset.ballRadiusPx / P.REFERENCE;

const rmse = (arr) => Math.sqrt(arr.reduce((s, x) => s + x * x, 0) / arr.length);
const med = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// 2. Referee holdout (N=29) + close-contact subset (N=14) against production M0 physics
const W = 1629.5;
const H_Y = 810 * W / 1630;
const HALF_W = W / 2;
const HALF_H = H_Y / 2;
const SCALE_TO_FIELD = FIELD.width / W;

function evalRefereeHoldout(events) {
  const err1_3 = [], err1_5 = [], err1_10 = [], disp1_3 = [], timingErrs = [];
  let hitCnt = 0;

  for (const ev of events) {
    const tr = ev.traj;
    const idx0 = tr.findIndex((r) => r.k === 0);
    if (idx0 < 2) continue;
    const rStart = tr[idx0 - 2];
    const dtToStart = (ev.tau_ticks - (-2)) * DT;
    const scalePre = Math.exp(P.DAMPING * dtToStart);
    const state = {
      ball: {
        position: [(rStart.bx + HALF_W) / W, (rStart.by + HALF_H) / W],
        velocity: [ev.vin_x * scalePre, ev.vin_y * scalePre],
        goal: null,
      },
      contact: {
        restitution: preset.restitution,
        playerInverseMass: preset.playerInverseMass,
        separation: sep,
      },
      extents: [1, H_Y / W],
      range: P.RANGE,
      rebounds: 0,
    };
    const dispFn = createDisplayBall();
    let tickCounter = 0;
    const kickTickK = Math.max(-1, Math.min(1, Math.round(ev.tau_ticks)));
    timingErrs.push(Math.abs(kickTickK - ev.tau_ticks));
    const strength = ev.verified_gold ? P.KICK * 1.3 : P.KICK;
    let prevBallObj = {
      x: state.ball.position[0] * FIELD.width,
      y: state.ball.position[1] * FIELD.width,
      tick: 0,
    };

    for (let i = idx0 - 1; i < Math.min(tr.length, idx0 + 11); i++) {
      const r = tr[i];
      const rp = tr[i - 1];
      tickCounter++;
      const bodies = [{
        id: 'kicker',
        inset: 0,
        position: [(r.px + HALF_W) / W, (r.py + HALF_H) / W],
        velocity: [(r.px - rp.px) / (DT * W), (r.py - rp.py) / (DT * W)],
      }];
      for (let oi = 0; oi < (r.other_players?.length ?? 0); oi++) {
        const op = r.other_players[oi];
        const prevOp = rp.other_players?.[oi];
        bodies.push({
          id: `o${oi}`,
          inset: 0,
          position: [(op[0] + HALF_W) / W, (op[1] + HALF_H) / W],
          velocity: prevOp ? [(op[0] - prevOp[0]) / (DT * W), (op[1] - prevOp[1]) / (DT * W)] : [0, 0],
        });
      }
      const rebBefore = state.rebounds;
      const kStr = r.k === kickTickK ? strength : 0;
      P.stepArena(state, bodies, kStr);
      if (r.k === kickTickK && state.kick?.hit) hitCnt++;

      const nextBall = {
        x: state.ball.position[0] * FIELD.width,
        y: state.ball.position[1] * FIELD.width,
        vx: state.ball.velocity[0] * FIELD.width,
        vy: state.ball.velocity[1] * FIELD.width,
        lastKickTick: (r.k === kickTickK && state.kick?.hit) ? tickCounter : -Infinity,
        lastWallBounceTick: state.rebounds > rebBefore ? tickCounter : -Infinity,
      };
      const shown = dispFn(prevBallObj, {
        phase: 'playing',
        arena: {
          tick: tickCounter,
          ball: nextBall,
          players: bodies.map((b) => ({ x: b.position[0] * FIELD.width, y: b.position[1] * FIELD.width })),
        },
      }, DT, P.DAMPING);
      prevBallObj = { x: nextBall.x, y: nextBall.y, tick: tickCounter };

      const physPx = [state.ball.position[0] * W - HALF_W, state.ball.position[1] * W - HALF_H];
      const dispPx = [shown.x / SCALE_TO_FIELD - HALF_W, shown.y / SCALE_TO_FIELD - HALF_H];
      if (r.k >= 1 && r.k <= 10) {
        const ep = Math.hypot(physPx[0] - r.bx, physPx[1] - r.by);
        const ed = Math.hypot(dispPx[0] - r.bx, dispPx[1] - r.by);
        if (r.k <= 3) { err1_3.push(ep); disp1_3.push(ed); }
        if (r.k <= 5) err1_5.push(ep);
        err1_10.push(ep);
      }
    }
  }
  return {
    n: events.length,
    hitCnt,
    medTiming: med(timingErrs),
    rmse1_3: rmse(err1_3),
    dispRmse1_3: rmse(disp1_3),
    rmse1_5: rmse(err1_5),
    rmse1_10: rmse(err1_10),
  };
}

const cleanHold = refHold.filter((e) => e.is_clean_kick && e.kicker_pid > 0);
const closeHold = cleanHold.filter((e) => e.d_min_win_px != null && e.d_min_win_px <= 49.0 && e.v_close > 0.02);

const allRes = evalRefereeHoldout(cleanHold);
const closeRes = evalRefereeHoldout(closeHold);

console.log(
  `Referee holdout (N=${allRes.n}): hits=${allRes.hitCnt}/${allRes.n}, ` +
  `RMSE 1..3=${allRes.rmse1_3.toFixed(3)} px, 1..5=${allRes.rmse1_5.toFixed(3)} px, 1..10=${allRes.rmse1_10.toFixed(3)} px`
);
console.log(
  `Referee holdout close (N=${closeRes.n}): hits=${closeRes.hitCnt}/${closeRes.n}, ` +
  `RMSE 1..3=${closeRes.rmse1_3.toFixed(3)} px, 1..5=${closeRes.rmse1_5.toFixed(3)} px`
);

assert.equal(allRes.n, baseline.referee_holdout_all_M0.n);
assert.equal(allRes.hitCnt, baseline.referee_holdout_all_M0.hit_cnt);
assert.ok(Math.abs(allRes.rmse1_3 - baseline.referee_holdout_all_M0.rmse_1_3_px) < 0.05);
assert.ok(Math.abs(allRes.rmse1_5 - baseline.referee_holdout_all_M0.rmse_1_5_px) < 0.05);
assert.ok(Math.abs(allRes.rmse1_10 - baseline.referee_holdout_all_M0.rmse_1_10_px) < 0.05);

assert.equal(closeRes.n, baseline.referee_holdout_close_contact_M0.n);
assert.equal(closeRes.hitCnt, baseline.referee_holdout_close_contact_M0.hit_cnt);
assert.ok(Math.abs(closeRes.rmse1_3 - baseline.referee_holdout_close_contact_M0.rmse_1_3_px) < 0.05);

// 3. POV holdout (N=21) step_v1 RMSE
const cleanPovHold = povHold.filter((e) => e.is_clean_kick);
const errStepV1 = cleanPovHold.map((ev) => 0.334 * (ev.kind === 'gold' ? 1.3 : 1.0) - ev.J_mag);
const povRmse = rmse(errStepV1);
console.log(`POV holdout (N=${cleanPovHold.length}): step_v1 RMSE=${povRmse.toFixed(4)} W/s`);
assert.equal(cleanPovHold.length, baseline.pov_holdout.n_pov_holdout);
assert.ok(Math.abs(povRmse - baseline.pov_holdout.step_v1_rmse) < 0.002);

// 4. Kick range boundary (62 px) and additive velocity law (100% retention, 0 player transfer, 1.3x super)
{
  const mkState = (distPx, vx = 0.08, vy = -0.04) => ({
    ball: { position: [0.5 + distPx / P.REFERENCE, 0.25], velocity: [vx, vy], goal: null },
    contact: { restitution: preset.restitution, playerInverseMass: preset.playerInverseMass, separation: sep },
    extents: [1, FIELD.height / FIELD.width],
    range: P.RANGE,
    rebounds: 0,
  });
  const kicker = { id: 'k', position: [0.5, 0.25], velocity: [0.10, 0.09], inset: 0 };

  const sHit = mkState(62.0);
  P.kickBall(sHit, kicker, P.KICK);
  assert.equal(sHit.kick.hit, true);
  assert.ok(Math.abs(sHit.ball.velocity[0] - (0.08 + 0.334)) < 1e-12);
  assert.ok(Math.abs(sHit.ball.velocity[1] - (-0.04)) < 1e-12);

  const sMiss = mkState(62.5);
  P.kickBall(sMiss, kicker, P.KICK);
  assert.equal(sMiss.kick.hit, false);
  assert.deepEqual(sMiss.ball.velocity, [0.08, -0.04]);

  // Verify 1.3x super kick in createArena via full charge (>= 1.0s)
  const pls = [{ team: 'blue', name: 'k', presetId: 'dida', x: FIELD.width * 0.5 - 55, y: FIELD.height * 0.5, r: 35.5, runSpeed: 0.108, sprintSpeed: 0.1404, vx: 0, vy: 0, sprintTrail: [] }];
  const arena = createArena(pls);
  for (let t = 0; t < 60; t++) arena.step([{ x: 0, y: 0, charging: true }]);
  assert.ok(pls[0].charge >= 1.0);
  arena.step([{ x: 0, y: 0, action: 'release' }]);
  assert.ok(Math.abs(arena.ball.vx / FIELD.width - 0.334 * 1.3) < 1e-9);
}

// 5. Simultaneous dual kick order invariance (0.000 px/s)
{
  const runDual = (swap) => {
    const mk = (team, id, x) => ({
      team, name: id, presetId: 'dida',
      x: FIELD.width * x, y: FIELD.height * 0.5,
      r: 35.5, runSpeed: 0.108, sprintSpeed: 0.1404,
      vx: 0, vy: 0, sprintTrail: [], facingX: 1, facingY: 0,
    });
    const pls = swap
      ? [mk('red', 'r1', 0.525), mk('blue', 'b0', 0.475)]
      : [mk('blue', 'b0', 0.475), mk('red', 'r1', 0.525)];
    const arena = createArena(pls);
    arena.step([{ x: 1, y: 0, action: 'quick' }, { x: -1, y: 0, action: 'quick' }]);
    return [arena.ball.vx, arena.ball.vy];
  };
  const v0 = runDual(false);
  const v1 = runDual(true);
  const diff = Math.hypot(v0[0] - v1[0], v0[1] - v1[1]);
  assert.equal(diff, 0, `Dual kick order diff non-zero: ${diff}`);
  console.log(`Dual simultaneous kick order diff: ${diff.toFixed(6)} px/s`);
}

// Sanity check createMatch runs cleanly
{
  const m = createMatch('3v3', false, 120, () => 0.5);
  for (let i = 0; i < 60; i++) m.step();
  assert.ok(Number.isFinite(m.arena.ball.x));
}

console.log('Stage 4 regression checks passed.');
