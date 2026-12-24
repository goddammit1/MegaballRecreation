import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import {
  physics,
  applyTuning,
  PRESETS,
  createMatch,
  displayBall,
  FIELD,
  DT,
} from './bundled_engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REF_W = physics.REFERENCE; // 1629.5
const SCALE = REF_W / FIELD.width;
const HALF_W = FIELD.width / 2;
const HALF_H = FIELD.height / 2;

const round3 = v => Math.round(v * 1000) / 1000;
const round5 = v => Math.round(v * 100000) / 100000;
const toCenteredX = x => round3((x - HALF_W) * SCALE);
const toCenteredY = y => round3((y - HALF_H) * SCALE);

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smokeTest() {
  for (const preset of PRESETS) {
    applyTuning(preset);
    const wt = physics.getWeightTuning();
    assert.equal(wt.M, preset.M);
    assert.equal(wt.e, preset.e);
    assert.equal(physics.WALL_BOUNCE[0], preset.wallEnd);
    assert.equal(physics.WALL_BOUNCE[1], preset.wallSide);

    for (const fmt of ['solo', '1v1', '3v3']) {
      const m = createMatch(fmt, fmt === 'solo', 120, makeRng(1001));
      for (let t = 0; t < 240; t++) {
        m.step(fmt === 'solo' ? { x: 1, y: 0, shift: false } : {});
        const b = m.arena.ball;
        assert.ok(Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.vx) && Number.isFinite(b.vy));
        for (const p of m.arena.players) {
          assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vx) && Number.isFinite(p.vy));
        }
      }
    }
    // Check drill setups
    for (const scen of ['pickup', 'endwall', 'receive']) {
      const m = createMatch('solo', true, 120, makeRng(642));
      while (m.phase !== 'playing') m.step({});
      const p = m.arena.players[0];
      p.vx = 0; p.vy = 0;
      if (scen === 'pickup') { p.x = FIELD.width * 0.25; p.y = FIELD.height * 0.50; m.arena.setBall(p.x + 90, p.y, 0, 0); }
      if (scen === 'endwall') { p.x = FIELD.width * 0.72; p.y = FIELD.height * 0.22; m.arena.setBall(p.x + 50, p.y, 0, 0); }
      if (scen === 'receive') { p.x = FIELD.width * 0.35; p.y = FIELD.height * 0.50; m.arena.setBall(FIELD.width * 0.65, p.y, -0.26 * FIELD.width, 0); }
      for (let t = 0; t < 60; t++) {
        m.step({ x: 1, y: 0 });
        assert.ok(Number.isFinite(m.arena.ball.x) && Number.isFinite(m.arena.ball.y));
      }
    }
  }
  console.log('Smoke tests passed for all 5 presets across solo/1v1/3v3 and all 3 drills.');
}

function runControlledProbes(preset) {
  applyTuning(preset);

  // 1. Dribble pickup: player already running right at runSpeed onto stationary ball at 90 px
  const pickupRes = (() => {
    const m = createMatch('solo', true, 120, makeRng(642));
    while (m.phase !== 'playing') m.step({});
    const p = m.arena.players[0];
    p.x = FIELD.width * 0.25;
    p.y = FIELD.height * 0.50;
    p.vx = p.runSpeed; p.vy = 0;
    p.lastInputX = 1; p.lastInputY = 0; p.lastSprint = false; p.turnRate = null;
    m.arena.setBall(p.x + 90 / SCALE, p.y, 0, 0);
    let prePv = p.vx, hitPv = null, p50Pv = null, hitTick = -1;
    for (let t = 0; t < 90; t++) {
      const beforePv = Math.hypot(p.vx, p.vy);
      m.step({ x: 1, y: 0 });
      const curBv = Math.hypot(m.arena.ball.vx, m.arena.ball.vy) / FIELD.width;
      const curPv = Math.hypot(p.vx, p.vy);
      if (hitTick < 0 && curBv > 0.005) {
        hitTick = t;
        prePv = beforePv;
        hitPv = curPv;
      }
      if (hitTick >= 0 && t === hitTick + 3) p50Pv = curPv;
    }
    return {
      pre_pv: round5(prePv),
      hit_pv: round5(hitPv),
      drop_pct: round3(100 * (hitPv - prePv) / prePv),
      p50ms_pv: round5(p50Pv),
      end_pv: round5(Math.hypot(p.vx, p.vy)),
      end_bv: round5(Math.hypot(m.arena.ball.vx, m.arena.ball.vy) / FIELD.width),
      end_d: round3(Math.hypot(m.arena.ball.x - p.x, m.arena.ball.y - p.y) * SCALE),
    };
  })();

  // 2. Passive reception: stationary player at center-left, ball moving left at -0.26 W/s
  const receiveRes = (() => {
    const m = createMatch('solo', true, 120, makeRng(642));
    while (m.phase !== 'playing') m.step({});
    const p = m.arena.players[0];
    p.x = FIELD.width * 0.35;
    p.y = FIELD.height * 0.50;
    p.vx = 0; p.vy = 0;
    m.arena.setBall(p.x + 120 / SCALE, p.y, -0.26 * FIELD.width, 0);
    let preVin = 0, postVb = 0, postVp = 0;
    for (let t = 0; t < 45; t++) {
      const bvxBefore = m.arena.ball.vx / FIELD.width;
      m.step({});
      const bvxAfter = m.arena.ball.vx / FIELD.width;
      if (bvxAfter > bvxBefore + 0.02) {
        preVin = -bvxBefore;
        postVb = bvxAfter;
        postVp = p.vx;
        break;
      }
    }
    return {
      vin: round5(preVin),
      vb_out: round5(postVb),
      vp_out: round5(postVp),
      alpha_ball_single: round5((postVb - (-preVin)) / preVin),
      recoil_ratio: round5(-postVp / preVin),
      e_eff: round5((postVb - postVp) / preVin),
    };
  })();

  // 3. End-wall and side-wall bounces at v_in = 0.25 W/s
  const wallProbe = (axis) => {
    const m = createMatch('solo', true, 120, makeRng(642));
    while (m.phase !== 'playing') m.step({});
    const p = m.arena.players[0];
    p.x = FIELD.width * 0.50; p.y = FIELD.height * 0.50;
    if (axis === 0) m.arena.setBall(FIELD.width - 30 / SCALE, FIELD.height * 0.20, 0.25 * FIELD.width, 0);
    else m.arena.setBall(FIELD.width * 0.50, 32 / SCALE, 0, -0.25 * FIELD.width);
    const prevTick = m.arena.ball.lastWallBounceTick;
    for (let t = 0; t < 20; t++) {
      const preV = axis === 0 ? Math.abs(m.arena.ball.vx / FIELD.width) : Math.abs(m.arena.ball.vy / FIELD.width);
      m.step({});
      if (m.arena.ball.lastWallBounceTick !== prevTick) {
        const postV = axis === 0 ? Math.abs(m.arena.ball.vx / FIELD.width) : Math.abs(m.arena.ball.vy / FIELD.width);
        return round5(postV / (preV * Math.exp(-physics.DAMPING * DT * 0.5))); // approximate ratio (exact check via ratio below)
      }
    }
    return null;
  };

  return {
    id: preset.id,
    pickup: pickupRes,
    receive: receiveRes,
    wallEndConfig: preset.wallEnd,
    wallSideConfig: preset.wallSide,
    wallProbeEnd: wallProbe(0),
    wallProbeSide: wallProbe(1),
  };
}

function generateMatchesForPreset(preset, nMatches = 20, targetTicks = 1800) {
  applyTuning(preset);
  const carryRange = preset.carryRangePx;
  const matches = [];

  for (let mIdx = 0; mIdx < nMatches; mIdx++) {
    const seed = 50001 + mIdx;
    const match = createMatch('3v3', false, 120, makeRng(seed));
    let shownBall = match.arena.ball;
    const ticks = [];
    let prevPhase = match.phase;

    while (ticks.length < targetTicks) {
      const arena = match.arena;
      const previous = { x: arena.ball.x, y: arena.ball.y, tick: arena.tick };
      const prePhase = match.phase;
      const preBvx = arena.ball.vx / FIELD.width;
      const preBvy = arena.ball.vy / FIELD.width;

      match.step();
      shownBall = displayBall(previous, match, DT, physics.DAMPING);

      if (prePhase === 'playing' && match.phase === 'playing') {
        const b = match.arena.ball;
        const tickNum = match.arena.tick;
        const bx = toCenteredX(b.x);
        const by = toCenteredY(b.y);
        const bvx = round5(b.vx / FIELD.width);
        const bvy = round5(b.vy / FIELD.width);
        const sbx = toCenteredX(shownBall.x);
        const sby = toCenteredY(shownBall.y);
        const kick = b.lastKickTick === tickNum ? 1 : 0;
        const wall = b.lastWallBounceTick === tickNum ? 1 : 0;

        const gx = REF_W / 2 - Math.abs(bx);
        const gy = (FIELD.height * SCALE) / 2 - Math.abs(by);
        let wallPin = 0;
        if (!wall && prevPhase === 'playing') {
          if (gx <= 20.5 && Math.abs(by) > 163 &&
              ((bx > 0 && preBvx > 0.005 && Math.abs(bvx) <= 0.001) ||
               (bx < 0 && preBvx < -0.005 && Math.abs(bvx) <= 0.001))) {
            wallPin = 1;
          }
          if (gy <= 24.1 &&
              ((by > 0 && preBvy > 0.005 && Math.abs(bvy) <= 0.001) ||
               (by < 0 && preBvy < -0.005 && Math.abs(bvy) <= 0.001))) {
            wallPin = 1;
          }
        }

        const players = [];
        let contactIdx = -1;
        let minD = 999;
        const sepPx = physics.SEPARATION * REF_W;
        for (let pi = 0; pi < match.arena.players.length; pi++) {
          const p = match.arena.players[pi];
          const px = toCenteredX(p.x);
          const py = toCenteredY(p.y);
          const d = Math.hypot(bx - px, by - py);
          const sprinting = p.sprintTrail.length > 0 && p.sprintTrail[0].life > 0.99 ? 1 : 0;
          const carryingApprox = (d <= carryRange + 0.2 && (p.vx * (bx - px) + p.vy * (by - py)) > 0) ? 1 : 0;
          players.push([px, py, round5(p.vx), round5(p.vy), carryingApprox, sprinting]);
          if (d < minD) { minD = d; contactIdx = pi; }
        }
        if (minD > sepPx + 1.2) contactIdx = -1;

        ticks.push([bx, by, bvx, bvy, sbx, sby, kick, wall, wallPin, contactIdx, players]);
      }
      prevPhase = match.phase;
    }
    matches.push({ seed, ticks });
  }
  return matches;
}

smokeTest();

const probeResults = [];
const allSimData = { refW: REF_W, halfH: (FIELD.height * SCALE) / 2, presets: {} };

for (const preset of PRESETS) {
  console.log(`Evaluating preset ${preset.id} (${preset.short})...`);
  probeResults.push(runControlledProbes(preset));
  allSimData.presets[preset.id] = generateMatchesForPreset(preset, 20, 1800);
}

fs.writeFileSync(path.join(__dirname, 'preset_probes.json'), JSON.stringify(probeResults, null, 2));
const gz = zlib.gzipSync(JSON.stringify(allSimData));
fs.writeFileSync(path.join(__dirname, 'preset_sims.json.gz'), gz);
console.log(`Saved preset_probes.json and preset_sims.json.gz (${(gz.length / 1024 / 1024).toFixed(2)} MB)`);
