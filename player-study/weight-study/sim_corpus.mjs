import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { createMatch } from '../../prototype/js/match.js';
import { createArena, DT, physics } from '../../prototype/js/arena.js';
import { displayBall, CARRY, SPRINT_MULTIPLIER, QUICK_KICK } from '../../prototype/js/gameplay.js';
import { FIELD, PLAYER_MOVEMENT } from '../../prototype/js/config.js';
import { stepPlayerMovement } from '../../prototype/js/player_movement.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REF_W = physics.REFERENCE; // 1629.5
const SCALE = REF_W / FIELD.width; // 1629.5 / 1630
const HALF_W = FIELD.width / 2;
const HALF_H = FIELD.height / 2;

const round3 = v => Math.round(v * 1000) / 1000;
const round5 = v => Math.round(v * 100000) / 100000;

function toCenteredX(x) { return round3((x - HALF_W) * SCALE); }
function toCenteredY(y) { return round3((y - HALF_H) * SCALE); }

function makeRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSimMatches() {
  const N_MATCHES = 60;
  const TARGET_TICKS = 1800;
  const matches = [];

  for (let mIdx = 0; mIdx < N_MATCHES; mIdx++) {
    const seed = 50001 + mIdx;
    const match = createMatch('3v3', false, 120, makeRng(seed));
    let shownBall = match.arena.ball;

    const ticks = [];
    let prevBall = null;
    let prevPhase = match.phase;

    while (ticks.length < TARGET_TICKS) {
      const arena = match.arena;
      const previous = { x: arena.ball.x, y: arena.ball.y, tick: arena.tick };
      const prePhase = match.phase;
      const preBvx = arena.ball.vx / FIELD.width;
      const preBvy = arena.ball.vy / FIELD.width;
      const preBx = arena.ball.x;
      const preBy = arena.ball.y;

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

        // Detect wall_pin: near wall (gap <= 24 px), not a wall bounce tick, approaching wall before, normal vel ~ 0 now
        const endInset = 19;
        const sideInset = 22.6;
        const gx = REF_W / 2 - Math.abs(bx);
        const gy = (FIELD.height * SCALE) / 2 - Math.abs(by);
        let wallPin = 0;
        if (!wall && prevPhase === 'playing') {
          if (gx <= endInset + 1.5 && Math.abs(by) > 163 &&
              ((bx > 0 && preBvx > 0.005 && Math.abs(bvx) <= 0.001) ||
               (bx < 0 && preBvx < -0.005 && Math.abs(bvx) <= 0.001))) {
            wallPin = 1;
          }
          if (gy <= sideInset + 1.5 &&
              ((by > 0 && preBvy > 0.005 && Math.abs(bvy) <= 0.001) ||
               (by < 0 && preBvy < -0.005 && Math.abs(bvy) <= 0.001))) {
            wallPin = 1;
          }
        }

        // Player info & contact inference
        const players = [];
        let contactIdx = -1;
        let minD = 999;
        for (let pi = 0; pi < match.arena.players.length; pi++) {
          const p = match.arena.players[pi];
          const px = toCenteredX(p.x);
          const py = toCenteredY(p.y);
          const d = Math.hypot(bx - px, by - py);
          const sprinting = p.sprintTrail.length > 0 && p.sprintTrail[0].life > 0.99 ? 1 : 0;
          const carryingApprox = (d <= physics.RANGE + 0.2 && (p.vx * (bx - px) + p.vy * (by - py)) > 0) ? 1 : 0;
          players.push([px, py, round5(p.vx), round5(p.vy), carryingApprox, sprinting]);
          if (d < minD) { minD = d; contactIdx = pi; }
        }
        if (minD > 46.8) contactIdx = -1;

        ticks.push([bx, by, bvx, bvy, sbx, sby, kick, wall, wallPin, contactIdx, players]);
      }
      prevPhase = match.phase;
    }
    matches.push({ seed, ticks });
  }
  return matches;
}

// Standalone 1-pair step mirroring lab/physics.js for counterfactual testing in Probe 1d
function runCounterfactualCarry({ M = 2, e = 0, useCarryCap = true, damping = 1.33, runSpeed = 0.108, sprint = false, initialRun = false, ticks = 90, turnAt = -1, turnAngleDeg = 0 }) {
  const playerInvMass = 1 / M; // ballInvMass = 1
  const ballInvMass = 1;
  const sep = physics.PLAYER_RADIUS + physics.BALL_RADIUS;
  const p = {
    x: 0.25 * FIELD.width,
    y: 0.50 * FIELD.height,
    r: 35.5,
    runSpeed,
    sprintSpeed: runSpeed * SPRINT_MULTIPLIER,
    vx: initialRun ? (sprint ? runSpeed * SPRINT_MULTIPLIER : runSpeed) : 0,
    vy: 0,
    sprintTrail: [],
    lastInputX: initialRun ? 1 : 0,
    lastInputY: 0,
    lastSprint: initialRun && sprint,
    turnRate: null,
  };
  let bx = p.x / FIELD.width + (initialRun ? 90 / REF_W : sep);
  let by = p.y / FIELD.height;
  let bvx = 0, bvy = 0;

  const out = [];
  for (let t = 0; t < ticks; t++) {
    let ix = 1, iy = 0;
    if (turnAt >= 0 && t >= turnAt) {
      const rad = (turnAngleDeg * Math.PI) / 180;
      ix = Math.cos(rad);
      iy = Math.sin(rad);
    }
    const pxNorm = p.x / FIELD.width;
    const pyNorm = p.y / FIELD.height;
    const distBefore = Math.hypot(bx - pxNorm, by - pyNorm) * REF_W;
    const carrying = useCarryCap && distBefore <= physics.RANGE && (ix * (bx - pxNorm) + iy * (by - pyNorm)) > 0;
    stepPlayerMovement(p, ix, iy, sprint, DT, 0, carrying, false);

    // Ball free travel
    const prog = -Math.expm1(-damping * DT);
    bx += bvx * prog / damping;
    by += bvy * prog / damping;
    bvx *= 1 - prog;
    bvy *= 1 - prog;

    // Resolve contact
    const pxAfter = p.x / FIELD.width;
    const pyAfter = p.y / FIELD.height;
    const dx = bx - pxAfter;
    const dy = by - pyAfter;
    const d = Math.hypot(dx, dy);
    if (d < sep) {
      const nx = d > 1e-10 ? dx / d : 1;
      const ny = d > 1e-10 ? dy / d : 0;
      const overlap = sep - d;
      const totalInv = ballInvMass + playerInvMass;
      const approach = (bvx - p.vx) * nx + (bvy - p.vy) * ny;
      const imp = -Math.min(approach, 0) * (1 + e) / totalInv;
      const corr = overlap / totalInv;
      bx += nx * corr * ballInvMass;
      by += ny * corr * ballInvMass;
      p.x += (-nx * corr * playerInvMass) * FIELD.width;
      p.y += (-ny * corr * playerInvMass) * FIELD.width;
      bvx += nx * imp * ballInvMass;
      bvy += ny * imp * ballInvMass;
      p.vx -= nx * imp * playerInvMass;
      p.vy -= ny * imp * playerInvMass;
    }

    const distAfter = Math.hypot(bx - p.x / FIELD.width, by - p.y / FIELD.height) * REF_W;
    out.push({
      t,
      pv: Math.hypot(p.vx, p.vy),
      pvx: p.vx,
      pvy: p.vy,
      bv: Math.hypot(bvx, bvy),
      bvx,
      bvy,
      d: distAfter,
      carrying,
    });
  }
  return out;
}

function generateProbe1() {
  // Using real createArena/createMatch for 1a, 1b, 1c, and runCounterfactualCarry for 1d
  function runRealArena({ startDistPx, initialRun, sprint, ticks = 90, turnAt = -1, turnAngleDeg = 0 }) {
    const m = createMatch('solo', true);
    while (m.phase !== 'playing') m.step();
    const arena = m.arena;
    const p = arena.players[0];
    const b = arena.ball;
    p.x = 0.20 * FIELD.width;
    p.y = 0.50 * FIELD.height;
    p.vx = initialRun ? (sprint ? p.sprintSpeed : p.runSpeed) : 0;
    p.vy = 0;
    if (initialRun) {
      p.lastInputX = 1; p.lastInputY = 0; p.lastSprint = sprint; p.turnRate = null;
    }
    b.x = p.x + startDistPx / SCALE;
    b.y = p.y;
    // Also place internal state.ball via step or createArena directly
    const soloArena = createArena([{
      team: 'blue', name: 'P', presetId: 'buffon',
      x: p.x, y: p.y, r: p.r, runSpeed: p.runSpeed, sprintSpeed: p.sprintSpeed,
      vx: p.vx, vy: 0, sprintTrail: [], facingX: 1, facingY: 0,
      lastInputX: initialRun ? 1 : 0, lastInputY: 0, lastSprint: initialRun && sprint, turnRate: null
    }]);
    // Set ball position inside soloArena using a tiny hack? No, createArena places ball at center!
    // Position player relative to center (W/2, H/2):
    const p2 = soloArena.players[0];
    p2.x = FIELD.width / 2 - startDistPx / SCALE;
    p2.y = FIELD.height / 2;
    p2.vx = initialRun ? (sprint ? p2.sprintSpeed : p2.runSpeed) : 0;
    p2.vy = 0;

    let prevBall = { x: soloArena.ball.x, y: soloArena.ball.y, tick: 0 };
    const rows = [];
    for (let t = 0; t < ticks; t++) {
      let ix = 1, iy = 0;
      if (turnAt >= 0 && t >= turnAt) {
        const rad = (turnAngleDeg * Math.PI) / 180;
        ix = Math.cos(rad);
        iy = Math.sin(rad);
      }
      const dPre = Math.hypot(soloArena.ball.x - p2.x, soloArena.ball.y - p2.y) * SCALE;
      const carrying = dPre <= physics.RANGE && (ix * (soloArena.ball.x - p2.x) + iy * (soloArena.ball.y - p2.y)) > 0;
      const prev = { x: soloArena.ball.x, y: soloArena.ball.y, tick: soloArena.tick };
      soloArena.step([{ x: ix, y: iy, shift: sprint, charging: false }]);
      const shown = displayBall(prev, { phase: 'playing', arena: soloArena }, DT, physics.DAMPING);
      const pv = Math.hypot(p2.vx, p2.vy);
      const bv = Math.hypot(soloArena.ball.vx, soloArena.ball.vy) / FIELD.width;
      const dPost = Math.hypot(soloArena.ball.x - p2.x, soloArena.ball.y - p2.y) * SCALE;
      rows.push({
        t,
        pv: round5(pv),
        pvx: round5(p2.vx),
        pvy: round5(p2.vy),
        bv: round5(bv),
        bvx: round5(soloArena.ball.vx / FIELD.width),
        bvy: round5(soloArena.ball.vy / FIELD.width),
        d: round3(dPost),
        carrying: carrying ? 1 : 0,
        shownShift: round3(Math.hypot(shown.x - soloArena.ball.x, shown.y - soloArena.ball.y) * SCALE),
      });
    }
    return rows;
  }

  const probe1 = {
    '1a_start_run': runRealArena({ startDistPx: 60, initialRun: false, sprint: false, ticks: 90 }),
    '1a_start_sprint': runRealArena({ startDistPx: 60, initialRun: false, sprint: true, ticks: 90 }),
    '1b_approach_run': runRealArena({ startDistPx: 90, initialRun: true, sprint: false, ticks: 90 }),
    '1b_approach_sprint': runRealArena({ startDistPx: 90, initialRun: true, sprint: true, ticks: 90 }),
    '1c_turn45_run': runRealArena({ startDistPx: 45.5, initialRun: true, sprint: false, ticks: 90, turnAt: 30, turnAngleDeg: 45 }),
    '1c_turn90_run': runRealArena({ startDistPx: 45.5, initialRun: true, sprint: false, ticks: 90, turnAt: 30, turnAngleDeg: 90 }),
    '1c_free_turn45': runRealArena({ startDistPx: 400, initialRun: true, sprint: false, ticks: 90, turnAt: 30, turnAngleDeg: 45 }),
    '1c_free_turn90': runRealArena({ startDistPx: 400, initialRun: true, sprint: false, ticks: 90, turnAt: 30, turnAngleDeg: 90 }),
    '1d_counterfactual': {}
  };

  for (const M of [2, 3, 4, 6, 10, 20]) {
    for (const e of [0, 0.15, 0.30, 0.45]) {
      for (const useCarryCap of [true, false]) {
        const key = `M${M}_e${Math.round(e * 100)}_cap${useCarryCap ? 1 : 0}`;
        probe1['1d_counterfactual'][key] = {
          approach_run: runCounterfactualCarry({ M, e, useCarryCap, damping: 1.33, sprint: false, initialRun: true, ticks: 60 }),
          turn90_run: runCounterfactualCarry({ M, e, useCarryCap, damping: 1.33, sprint: false, initialRun: true, ticks: 70, turnAt: 25, turnAngleDeg: 90 }),
        };
      }
    }
  }
  for (const damping of [1.0, 1.2, 1.33]) {
    probe1['1d_counterfactual'][`M2_e0_cap1_k${Math.round(damping * 100)}`] = {
      approach_run: runCounterfactualCarry({ M: 2, e: 0, useCarryCap: true, damping, sprint: false, initialRun: true, ticks: 60 }),
    };
  }
  return probe1;
}

function generateProbe2() {
  const rng = makeRng(70001);
  const cases = [
    [0.68, 1.33],
    [0.77, 1.33],
    [0.85, 1.33],
    [0.77, 1.10],
    [0.77, 1.00],
  ];
  const wallInset = 22.6 / REF_W;
  const extents = [1, FIELD.height / FIELD.width];
  const out = {};

  for (const [eWall, kDrag] of cases) {
    const label = `e${Math.round(eWall * 100)}_k${Math.round(kDrag * 100)}`;
    const events = [];
    for (let idx = 0; idx < 200; idx++) {
      const vn = 0.06 + rng() * 0.34;
      const vt = (rng() - 0.5) * 0.50;
      const phase = rng(); // fraction of tick after impact occurs at tick 30
      // Simulate backwards and forwards around tick 30
      const prePos = [], postPos = [];
      const impactTick = 30;
      // At impact moment t = impactTick + phase*DT: y = wallInset, x = 0.5
      // Pre: t < impact
      const tImp = phase * DT;
      // Forward from impact with bounce
      let bx = 0.5, by = wallInset;
      let vx = vt * 0.98, vy = vn * eWall;

      const traj = new Array(61);
      // Pre ticks 0..30: travel backwards from impact moment
      for (let t = 0; t <= impactTick; t++) {
        const dtBack = (impactTick - t) * DT + tImp;
        // x(t) = x_imp - vt * (exp(k*dtBack) - 1)/k
        const fBack = Math.expm1(kDrag * dtBack) / kDrag;
        const x = 0.5 - vt * fBack;
        const y = wallInset + vn * fBack; // moving towards wall (y decreasing towards wallInset, so earlier y > wallInset)
        traj[t] = [x * REF_W, y * REF_W, vt * Math.exp(kDrag * dtBack), -vn * Math.exp(kDrag * dtBack)];
      }
      // Post ticks 31..60: advance from impact moment
      for (let t = impactTick + 1; t <= 60; t++) {
        const dtFwd = (t - impactTick) * DT - tImp;
        const prog = -Math.expm1(-kDrag * dtFwd) / kDrag;
        const decay = Math.exp(-kDrag * dtFwd);
        const x = 0.5 + vx * prog;
        const y = wallInset + vy * prog;
        traj[t] = [x * REF_W, y * REF_W, vx * decay, vy * decay];
      }

      // Apply displayBall-style filter (0.15 weight on predicted free step)
      const disp = traj.map((pt, t) => {
        if (t === 0) return [pt[0], pt[1]];
        const prev = traj[t - 1];
        const tr = -Math.expm1(-kDrag * DT) / kDrag;
        const dx = prev[0] - pt[0] + pt[2] * REF_W * tr;
        const dy = prev[1] - pt[1] + pt[3] * REF_W * tr;
        const scale = Math.min(0.15, 4 / Math.max(1e-8, Math.hypot(dx, dy)));
        return [round3(pt[0] + scale * dx), round3(pt[1] + scale * dy)];
      });

      // Add Gaussian-like Box-Muller tracker noise sigma = 0.8 px
      const noisy = traj.map(pt => {
        const u1 = Math.max(1e-9, rng()), u2 = rng();
        const z1 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
        const z2 = Math.sqrt(-2 * Math.log(u1)) * Math.sin(2 * Math.PI * u2);
        return [round3(pt[0] + 0.8 * z1), round3(pt[1] + 0.8 * z2)];
      });

      // 1-frame temporal smoothing [0.25, 0.5, 0.25]
      const smooth = traj.map((pt, t) => {
        if (t === 0 || t === traj.length - 1) return [round3(pt[0]), round3(pt[1])];
        return [
          round3(0.25 * traj[t - 1][0] + 0.5 * pt[0] + 0.25 * traj[t + 1][0]),
          round3(0.25 * traj[t - 1][1] + 0.5 * pt[1] + 0.25 * traj[t + 1][1]),
        ];
      });

      events.push({
        vn: round5(vn),
        vt: round5(vt),
        phase: round3(phase),
        clean: traj.map(pt => [round3(pt[0]), round3(pt[1])]),
        disp,
        noisy,
        smooth,
      });
    }
    out[label] = events;
  }
  return out;
}

function generateProbe3() {
  const rng = makeRng(80001);
  const Ms = [1.5, 2, 3, 4, 6, 10, 20];
  const es = [0, 0.10, 0.20, 0.30, 0.40, 0.50];
  const sep = physics.PLAYER_RADIUS + physics.BALL_RADIUS;
  const damping = 1.33;
  const out = {};

  for (const M of Ms) {
    for (const e of es) {
      const label = `M${M}_e${Math.round(e * 100)}`;
      const events = [];
      for (let i = 0; i < 120; i++) {
        const ballOntoPlayer = i < 60;
        const driveRate = (i % 2 === 0) ? 16 : 0;
        const phase = rng(); // sub-tick timing offset
        const angle = (rng() - 0.5) * 0.8; // impact angle
        const vClose = 0.06 + rng() * 0.26;
        const vt = (rng() - 0.5) * 0.12;

        let bx, by, bvx, bvy, px, py, pvx, pvy, targetVx, targetVy;
        if (ballOntoPlayer) {
          pvx = (rng() - 0.5) * 0.08;
          pvy = (rng() - 0.5) * 0.04;
          targetVx = driveRate ? pvx : 0;
          targetVy = driveRate ? pvy : 0;
          bvx = pvx - vClose;
          bvy = pvy + vt;
        } else {
          pvx = 0.09 + rng() * 0.05;
          pvy = (rng() - 0.5) * 0.04;
          targetVx = driveRate ? pvx : 0;
          targetVy = driveRate ? pvy : 0;
          bvx = pvx - vClose;
          bvy = pvy + vt;
        }
        // Contact happens at tick 12 + phase*DT along normal (cos(0), sin(0)) rotated by small offset
        const ny = Math.sin(angle) * 0.3;
        const nx = Math.sqrt(1 - ny * ny);
        // Set relative position so they meet cleanly around tick 12 + phase*DT
        px = 0.5; py = 0.31;
        bx = px + sep * nx;
        by = py + sep * ny;
        // Backtrack 12 ticks cleanly (no contact before tick 12)
        const pre = [];
        let cpx = px, cpy = py, cpvx = pvx, cpvy = pvy;
        let cbx = bx, cby = by, cbvx = bvx, cbvy = bvy;
        // Backtrack ball & player 12 ticks
        for (let t = 0; t < 12; t++) {
          const dtB = (12 - t + phase) * DT;
          const fb = Math.expm1(damping * dtB) / damping;
          const xB = bx - bvx * fb;
          const yB = by - bvy * fb;
          const xP = px - pvx * dtB;
          const yP = py - pvy * dtB;
          pre.push([round3((xB - 0.5) * REF_W), round3((yB - 0.31) * REF_W), round3((xP - 0.5) * REF_W), round3((yP - 0.31) * REF_W)]);
        }
        // Advance forward from tick 12 (start from tick 12 position = pre[11] + 1 step)
        // Actually simulate forward from tick 11 -> 24 using exact 60Hz solver step!
        const dtInit = (1 + phase) * DT;
        const fbInit = Math.expm1(damping * dtInit) / damping;
        cbx = bx - bvx * fbInit; cby = by - bvy * fbInit;
        cbvx = bvx * Math.exp(damping * dtInit); cbvy = bvy * Math.exp(damping * dtInit);
        cpx = px - pvx * dtInit; cpy = py - pvy * dtInit;
        cpvx = pvx; cpvy = pvy;

        const traj = [...pre.slice(0, 11)];
        const wB = 1, wP = 1 / M;
        for (let t = 11; t < 25; t++) {
          // Player step
          if (driveRate > 0) {
            const progP = -Math.expm1(-driveRate * DT);
            const rt = progP / driveRate;
            cpx += targetVx * DT + (cpvx - targetVx) * rt;
            cpy += targetVy * DT + (cpvy - targetVy) * rt;
            cpvx += (targetVx - cpvx) * progP;
            cpvy += (targetVy - cpvy) * progP;
          } else {
            cpx += cpvx * DT;
            cpy += cpvy * DT;
          }
          // Ball free step
          const progB = -Math.expm1(-damping * DT);
          cbx += cbvx * progB / damping;
          cby += cbvy * progB / damping;
          cbvx *= 1 - progB;
          cbvy *= 1 - progB;

          // Contact
          const dx = cbx - cpx, dy = cby - cpy;
          const d = Math.hypot(dx, dy);
          if (d < sep) {
            const cnx = dx / d, cny = dy / d;
            const overlap = sep - d;
            const app = (cbvx - cpvx) * cnx + (cbvy - cpvy) * cny;
            const imp = -Math.min(app, 0) * (1 + e) / (wB + wP);
            const corr = overlap / (wB + wP);
            cbx += cnx * corr * wB; cby += cny * corr * wB;
            cpx -= cnx * corr * wP; cpy -= cny * corr * wP;
            cbvx += cnx * imp * wB; cbvy += cny * imp * wB;
            cpvx -= cnx * imp * wP; cpvy -= cny * imp * wP;
          }
          traj.push([round3((cbx - 0.5) * REF_W), round3((cby - 0.31) * REF_W), round3((cpx - 0.5) * REF_W), round3((cpy - 0.31) * REF_W)]);
        }
        events.push({
          ballOntoPlayer: ballOntoPlayer ? 1 : 0,
          driveRate,
          vClose: round5(vClose),
          traj, // 25 ticks, contact around tick 12
        });
      }
      out[label] = events;
    }
  }
  return out;
}

const outDir = __dirname;
fs.mkdirSync(outDir, { recursive: true });

console.log('Generating 60 prototype 3v3 matches (108,000 playing ticks)...');
const matches = generateSimMatches();
const gzBuf = zlib.gzipSync(JSON.stringify({ refW: REF_W, halfH: (FIELD.height * SCALE) / 2, matches }));
fs.writeFileSync(path.join(outDir, 'sim_matches.json.gz'), gzBuf);
console.log(`Saved sim_matches.json.gz (${(gzBuf.length / 1024 / 1024).toFixed(2)} MB)`);

console.log('Generating Probe 1, Probe 2, Probe 3...');
const probes = {
  probe1: generateProbe1(),
  probe2: generateProbe2(),
  probe3: generateProbe3(),
};
const probeStr = JSON.stringify(probes);
fs.writeFileSync(path.join(outDir, 'sim_probes.json'), probeStr);
console.log(`Saved sim_probes.json (${(probeStr.length / 1024 / 1024).toFixed(2)} MB)`);
