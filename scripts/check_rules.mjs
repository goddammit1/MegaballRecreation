import assert from 'node:assert/strict';
import spec from '../data/megaball_physics_v1.json' with { type: 'json' };
import { createArena, DT, physics } from '../prototype/js/arena.js';
import { FIELD, PLAYER_MOVEMENT, PLAYER_RADIUS } from '../prototype/js/config.js';
import { QUICK_KICK } from '../prototype/js/gameplay.js';
import { createMatch } from '../prototype/js/match.js';
import { createMatchStats } from '../prototype/js/match_stats.js';

function randomFrom(seed) {
  return () => (seed = seed * 16807 % 2147483647) / 2147483647;
}

const center = FIELD.width / 2;
const midY = FIELD.height / 2;
const scale = FIELD.width / spec.reference_field_width_px;
const damping = spec.ball_damping_s_inverse;
const travel = velocity => FIELD.width * velocity * -Math.expm1(-damping * DT) / damping;
const near = (a, b, tol = 1e-7) => assert.ok(Math.abs(a - b) < tol, `${a} vs ${b}`);
const makePlayer = (team, name, x, y = midY) => ({
  team,
  name,
  presetId: 'kerzhakov',
  x,
  y,
  r: PLAYER_RADIUS,
  vx: 0,
  vy: 0,
  sprintTrail: [],
  facingX: team === 'blue' ? 1 : -1,
  facingY: 0,
  runSpeed: PLAYER_MOVEMENT.runSpeed,
  sprintSpeed: PLAYER_MOVEMENT.sprintSpeed
});

// 1. 2v2 format test
{
  let botGoals = 0;
  for (const [human, seed] of [[true, 8], [false, 8], [false, 42], [false, 123]]) {
    const m = createMatch('2v2', human, 120, randomFrom(seed));
    assert.equal(m.arena.players.length, 4);
    assert.equal(m.arena.players.filter(p => p.team === 'blue').length, 2);
    assert.equal(m.arena.players.filter(p => p.team === 'red').length, 2);
    let active = 0;
    let goals = 0;
    let ticks = 0;
    const moved = new Set();
    while (m.phase !== 'finished') {
      assert.ok(++ticks < 30000);
      const { phase, arena } = m;
      const before = arena.players.map(p => [p.x, p.y]);
      m.step({ x: 0, y: -1, shift: true, quick: true });
      if (phase === 'playing') {
        active++;
        for (const [i, p] of arena.players.entries()) {
          assert.ok(Number.isFinite(p.x + p.y + p.vx + p.vy));
          if (p.x !== before[i][0] || p.y !== before[i][1]) moved.add(p.id);
        }
        if (m.phase === 'goal') goals++;
      }
    }
    assert.equal(m.seconds, 0);
    assert.equal(active, 120 / DT);
    assert.equal(moved.size, 4);
    if (!human) botGoals += goals;
    const snapshot = JSON.stringify(m);
    m.step({ x: 1 });
    assert.equal(JSON.stringify(m), snapshot);
  }
  assert.ok(botGoals > 0, '2v2 bots should score goals across seeds');
  console.log('2v2: passed');
}

// 2. Golden Goal test in ranked 3v3
{
  // Draw at 0:00 enters overtime
  const mDraw = createMatch('3v3', false, 1, randomFrom(11), { ranked: true, goldenGoal: true });
  while (mDraw.phase === 'countdown') mDraw.step();
  assert.equal(mDraw.phase, 'playing');
  // Keep ball stationary at center during the 1s regulation so score stays 0:0
  for (let i = 0; i < 60; i++) {
    mDraw.arena.ball.x = center;
    mDraw.arena.ball.y = midY;
    mDraw.arena.ball.vx = 0;
    mDraw.arena.ball.vy = 0;
    mDraw.step();
    if (mDraw.overtime) break;
  }
  assert.equal(mDraw.overtime, true);
  assert.equal(mDraw.phase, 'playing');
  assert.deepEqual(mDraw.score, { red: 0, blue: 0 });

  // Score in overtime inside ranked match
  const mOt = createMatch('1v1', true, 1, randomFrom(5), { ranked: true, goldenGoal: true });
  while (mOt.phase === 'countdown') mOt.step();
  while (!mOt.overtime) {
    mOt.arena.players[0].x = 200;
    mOt.arena.players[1].x = 1430;
    mOt.arena.players[1].y = 80;
    mOt.step();
  }
  assert.equal(mOt.overtime, true);
  assert.equal(mOt.phase, 'playing');
  for (let k = 0; k < 5 && mOt.phase === 'playing'; k++) {
    const { ball, players: [p0, p1] } = mOt.arena;
    p0.x = ball.x - 50;
    p0.y = ball.y;
    p1.x = 1430;
    p1.y = 80;
    mOt.step({ quick: true });
    for (let t = 0; t < 30 && mOt.phase === 'playing'; t++) {
      p1.x = 1430;
      p1.y = 80;
      mOt.step();
    }
  }
  assert.equal(mOt.phase, 'goal');
  assert.equal(mOt.decidedInOvertime, true);
  assert.equal(mOt.score.blue, 1);
  let goalTicks = 0;
  while (mOt.phase === 'goal') {
    goalTicks++;
    mOt.step();
    assert.ok(goalTicks <= 200);
  }
  assert.equal(mOt.phase, 'finished');
  assert.equal(goalTicks, 3 / DT);

  // Non-draw at 0:00 finishes immediately without overtime
  const mWin = createMatch('1v1', true, 1, randomFrom(7), { ranked: true, goldenGoal: true });
  while (mWin.phase === 'countdown') mWin.step();
  mWin.score.blue = 1;
  while (mWin.phase !== 'finished') {
    assert.equal(mWin.overtime, false);
    mWin.step();
  }
  assert.equal(mWin.overtime, false);
  console.log('golden_goal: passed');
}

// 3. Double-kick prevention test
{
  const chargedVel = spec.kick_velocity_increment_field_per_s * 1.3;

  // 3a. Same-tick quick + release after full charge -> 1 charged impulse
  const aSame = createArena([makePlayer('blue', 'p0', center - 50 * scale)], { preventDoubleKick: true });
  for (let i = 0; i < 60; i++) aSame.step({ x: 0, y: 0, charging: true });
  aSame.step({ x: 0, y: 0, quick: true, release: true });
  aSame.step({});
  near(aSame.ball.x, center + travel(chargedVel));

  // 3b. Release (full charge) on T -> quick on T+1 -> 1 charged impulse (second blocked)
  const aRelThenQuick = createArena([makePlayer('blue', 'p0', center - 50 * scale)], { preventDoubleKick: true });
  for (let i = 0; i < 60; i++) aRelThenQuick.step({ x: 0, y: 0, charging: true });
  aRelThenQuick.step({ x: 0, y: 0, release: true });
  assert.equal(aRelThenQuick.lastStepEvents.kicks.length, 1);
  aRelThenQuick.step({ x: 0, y: 0, quick: true });
  assert.equal(aRelThenQuick.lastStepEvents.kicks.length, 0);
  aRelThenQuick.step({});
  near(aRelThenQuick.ball.x, center + travel(chargedVel) * (1 + Math.exp(-damping * DT)), 1e-5);

  // 3c. Quick on T while charging at full charge -> release on T+1 -> 1 charged impulse
  const aQuickThenRel = createArena([makePlayer('blue', 'p0', center - 50 * scale)], { preventDoubleKick: true });
  for (let i = 0; i < 60; i++) aQuickThenRel.step({ x: 0, y: 0, charging: true });
  aQuickThenRel.step({ x: 0, y: 0, charging: true, quick: true });
  assert.equal(aQuickThenRel.lastStepEvents.kicks.length, 1);
  aQuickThenRel.step({ x: 0, y: 0, release: true });
  assert.equal(aQuickThenRel.lastStepEvents.kicks.length, 0);
  aQuickThenRel.step({});
  near(aQuickThenRel.ball.x, center + travel(chargedVel) * (1 + Math.exp(-damping * DT)), 1e-5);

  // 3d. Adjacent quick -> quick without separation/bounce/other touch -> second impulse blocked
  const aDoubleQuick = createArena([makePlayer('blue', 'p0', center - 48 * scale)], { preventDoubleKick: true });
  aDoubleQuick.step({ x: 0, y: 0, quick: true });
  assert.equal(aDoubleQuick.lastStepEvents.kicks.length, 1);
  aDoubleQuick.step({ x: 0, y: 0, quick: true });
  assert.equal(aDoubleQuick.lastStepEvents.kicks.length, 0);
  aDoubleQuick.step({});
  near(aDoubleQuick.ball.x, center + travel(QUICK_KICK) * (1 + Math.exp(-damping * DT)), 1e-5);

  // 3e. Unlock after wall bounce (добивание от борта) even while staying within kick range
  const pTop = makePlayer('blue', 'p0', center, midY + 50);
  const aBoard = createArena([pTop], { preventDoubleKick: true });
  for (let i = 0; i < 60; i++) aBoard.step({ charging: true });
  aBoard.step({ release: true });
  assert.equal(aBoard.lastStepEvents.kicks.length, 1);
  let bounced = false;
  for (let t = 0; t < 160; t++) {
    pTop.x = aBoard.ball.x;
    pTop.y = Math.min(FIELD.height - 40, aBoard.ball.y + 52);
    aBoard.step({});
    if (aBoard.lastStepEvents.rebounded) {
      bounced = true;
      break;
    }
  }
  assert.ok(bounced, 'Ball should reach top wall and rebound');
  pTop.x = aBoard.ball.x;
  pTop.y = aBoard.ball.y + 46;
  aBoard.step({ quick: true });
  assert.equal(aBoard.lastStepEvents.kicks.length, 1, 'Should allow follow-up kick after wall rebound');

  // 3f. Unlock after another player touches/kicks ball
  const pA = makePlayer('blue', 'a', center - 48, midY);
  const pB = makePlayer('red', 'b', center + 85, midY);
  const aOther = createArena([pA, pB], { preventDoubleKick: true });
  aOther.step([{ quick: true }, {}]);
  assert.equal(aOther.lastStepEvents.kicks.length, 1);
  // Second kick immediately by pA is blocked while pB hasn't touched
  aOther.step([{ quick: true }, {}]);
  assert.equal(aOther.lastStepEvents.kicks.length, 0);
  // pB steps in and kicks, unlocking pA
  pB.x = aOther.ball.x + 48;
  aOther.step([{}, { quick: true }]);
  assert.equal(aOther.lastStepEvents.kicks[0]?.playerId, 'red1');
  pA.x = aOther.ball.x - 48;
  pA.y = aOther.ball.y;
  aOther.step([{ quick: true }, {}]);
  assert.equal(aOther.lastStepEvents.kicks[0]?.playerId, 'blue0');

  // 3g. Unlock after separating beyond kick range (> 62 px) and re-approaching
  const pSep = makePlayer('blue', 'a', center - 48, midY);
  const aSep = createArena([pSep], { preventDoubleKick: true });
  aSep.step([{ quick: true }]);
  assert.equal(aSep.lastStepEvents.kicks.length, 1);
  pSep.x = aSep.ball.x - 90; // > 62 px
  aSep.step([{}]);
  pSep.x = aSep.ball.x - 48;
  aSep.step([{ quick: true }]);
  assert.equal(aSep.lastStepEvents.kicks.length, 1);

  // 3h. Whiffing Space out of range while charging does NOT waste charge
  const pWhiff = makePlayer('blue', 'a', center - 200, midY);
  const aWhiff = createArena([pWhiff], { preventDoubleKick: true });
  for (let i = 0; i < 60; i++) aWhiff.step([{ charging: true, quick: i === 59 }]);
  assert.ok(pWhiff.charge >= 1, 'Out-of-range quick must not consume held charge');

  console.log('double_kick: passed');
}

// 4. Fair goal authorship, own goals, assists & saves test
{
  // 4a. Shot -> passive defender deflection -> goal credited to shooter, NOT own goal
  {
    const m = createMatch('1v1', true, 120, randomFrom(3));
    while (m.phase === 'countdown') m.step();
    const { ball, players: [att, def] } = m.arena;
    for (let k = 0; k < 5 && m.phase === 'playing'; k++) {
      att.x = ball.x - 50;
      att.y = ball.y;
      def.x = 1200;
      def.y = 80;
      m.step({ quick: true });
      for (let t = 0; t < 24 && m.phase === 'playing'; t++) {
        if (ball.x > 1420) {
          def.x = ball.x + 65;
          def.y = ball.y + 42;
          def.vx = 0;
          def.vy = 0;
          for (let g = 0; g < 35 && m.phase === 'playing'; g++) m.step({});
          break;
        }
        def.x = 1200;
        def.y = 80;
        m.step({});
      }
    }
    assert.equal(m.phase, 'goal');
    assert.equal(m.lastGoal.kind, 'goal');
    assert.equal(m.lastGoal.scorerId, att.id);
    assert.equal(m.ownGoal, false);
    const sum = m.getSummary();
    assert.equal(sum.red[0].ownGoals, 0);
    assert.equal(sum.blue[0].goals, 1);
  }

  // 4b. Multi-ricochet between players without new control -> credited to initial shooter
  {
    const blueAtt = makePlayer('blue', 'Attacker', 1250, midY);
    const redDef1 = makePlayer('red', 'Def1', 1420, midY + 12);
    const redDef2 = makePlayer('red', 'Def2', 1520, midY - 10);
    const stats = createMatchStats([blueAtt, redDef1, redDef2]);
    // Simulate arena events directly via stats module for deterministic multi-ricochet sequence
    const fakeArena = { players: [blueAtt, redDef1, redDef2], ball: { x: 1295, y: midY, vx: 600, vy: 0, speed: 600 }, tick: 10 };
    stats.onStep({
      tick: 10,
      ballBefore: { x: 1295, y: midY, vx: 0, vy: 0 },
      ballAfter: { x: 1305, y: midY, vx: 600, vy: 0 },
      rebounded: false,
      contactPlayerId: null,
      kicks: [{
        playerId: blueAtt.id ?? 'blue0',
        team: 'blue',
        kind: 'quick',
        preVx: 0,
        preVy: 0,
        postVx: 600,
        postVy: 0,
        playerX: 1250,
        playerY: midY,
        ballX: 1295,
        ballY: midY
      }],
      concedingTeam: null
    }, fakeArena);
    // Ensure ids are set cleanly via createArena
    const arena = createArena([blueAtt, redDef1, redDef2], { preventDoubleKick: true });
    const st = createMatchStats(arena.players);
    const [bA, r1, r2] = arena.players;
    st.onStep({
      tick: 10,
      ballBefore: { x: 1295, y: midY, vx: 0, vy: 0 },
      ballAfter: { x: 1305, y: midY, vx: 600, vy: 0 },
      rebounded: false,
      contactPlayerId: null,
      kicks: [{ playerId: bA.id, team: 'blue', kind: 'quick', preVx: 0, preVy: 0, postVx: 600, postVy: 0, playerX: 1250, playerY: midY, ballX: 1295, ballY: midY }],
      concedingTeam: null
    }, { ...arena, tick: 10, ball: { x: 1305, y: midY, vx: 600, vy: 0, speed: 600 } });
    // Ricochet 1 off r1
    st.onStep({
      tick: 14,
      ballBefore: { x: 1380, y: midY, vx: 580, vy: 0 },
      ballAfter: { x: 1390, y: midY, vx: 420, vy: -90 },
      rebounded: false,
      contactPlayerId: r1.id,
      kicks: [],
      concedingTeam: null
    }, { ...arena, tick: 14, ball: { x: 1390, y: midY, vx: 420, vy: -90, speed: 430 } });
    // Ricochet 2 off r2
    st.onStep({
      tick: 18,
      ballBefore: { x: 1500, y: midY - 12, vx: 400, vy: -80 },
      ballAfter: { x: 1520, y: midY - 10, vx: 380, vy: 10 },
      rebounded: false,
      contactPlayerId: r2.id,
      kicks: [],
      concedingTeam: 'red'
    }, { ...arena, tick: 18, ball: { x: 1630, y: midY, vx: 380, vy: 10, speed: 380 } });
    const gRec = st.onGoal('red', { ...arena, tick: 18 }, { seconds: 100 });
    assert.equal(gRec.kind, 'goal');
    assert.equal(gRec.scorerId, bA.id);
  }

  // 4c. Defender controls ball (>= 10 ticks calm carry) + actively kicks toward own goal -> own_goal
  {
    const arena = createArena([
      makePlayer('blue', 'Defender', center + 48, midY),
      makePlayer('red', 'Opp', 200, midY)
    ], { preventDoubleKick: true });
    const st = createMatchStats(arena.players);
    const [def] = arena.players;
    for (let t = 1; t <= 12; t++) {
      arena.step([{ x: 0, y: 0 }]);
      st.onStep(arena.lastStepEvents, arena);
    }
    // Kick toward own left goal (blue's own goal is at x=0)
    arena.step([{ x: 0, y: 0, quick: true }]);
    st.onStep(arena.lastStepEvents, arena);
    assert.ok(arena.ball.vx < -200, 'Ball should head toward blue own goal');
    const rec = st.onGoal('blue', arena, { seconds: 90 });
    assert.equal(rec.kind, 'own_goal');
    assert.equal(rec.ownGoalPlayerId, def.id);
    const sum = st.getSummary({ red: 1, blue: 0 }, arena.players);
    assert.equal(sum.blue[0].ownGoals, 1);
  }

  // 4d. Ambiguous passive own-goal bounce without attacker episode or controlled kick -> team_goal
  {
    const arena = createArena([
      makePlayer('blue', 'Defender', 120, midY),
      makePlayer('red', 'Opp', 1200, midY)
    ], { preventDoubleKick: true });
    const st = createMatchStats(arena.players);
    const [def] = arena.players;
    st.onStep({
      tick: 5,
      ballBefore: { x: 180, y: midY, vx: -150, vy: 0 },
      ballAfter: { x: 120, y: midY, vx: -120, vy: 0 },
      rebounded: false,
      contactPlayerId: def.id,
      kicks: [],
      concedingTeam: 'blue'
    }, { ...arena, tick: 5, ball: { x: 0, y: midY, vx: -120, vy: 0, speed: 120 } });
    const rec = st.onGoal('blue', { ...arena, tick: 5 }, { seconds: 80 });
    assert.equal(rec.kind, 'team_goal');
    assert.equal(rec.ownGoalPlayerId, null);
    const sum = st.getSummary({ red: 1, blue: 0 }, arena.players);
    assert.equal(sum.blue[0].ownGoals, 0);
  }

  // 4e. Assist from teammate A -> B finishes -> A gets assist, B gets goal; plus Save detection
  {
    const arena = createArena([
      makePlayer('blue', 'Passer', 900, midY + 80),
      makePlayer('blue', 'Finisher', 1300, midY),
      makePlayer('red', 'Keeper', 1580, midY)
    ], { preventDoubleKick: true });
    const st = createMatchStats(arena.players);
    const [passer, finisher, keeper] = arena.players;

    // Passer kicks to finisher
    st.onStep({
      tick: 10,
      ballBefore: { x: 940, y: midY + 80, vx: 0, vy: 0 },
      ballAfter: { x: 955, y: midY + 75, vx: 450, vy: -90 },
      rebounded: false,
      contactPlayerId: null,
      kicks: [{ playerId: passer.id, team: 'blue', kind: 'quick', preVx: 0, preVy: 0, postVx: 450, postVy: -90, playerX: passer.x, playerY: passer.y, ballX: 940, ballY: midY + 80 }],
      concedingTeam: null
    }, { ...arena, tick: 10, ball: { x: 955, y: midY + 75, vx: 450, vy: -90, speed: 459 } });

    // Finisher shoots on target
    st.onStep({
      tick: 30,
      ballBefore: { x: 1340, y: midY, vx: 200, vy: -20 },
      ballAfter: { x: 1355, y: midY, vx: 650, vy: 0 },
      rebounded: false,
      contactPlayerId: null,
      kicks: [{ playerId: finisher.id, team: 'blue', kind: 'quick', preVx: 200, preVy: -20, postVx: 650, postVy: 0, playerX: finisher.x, playerY: finisher.y, ballX: 1340, ballY: midY }],
      concedingTeam: null
    }, { ...arena, tick: 30, ball: { x: 1355, y: midY, vx: 650, vy: 0, speed: 650 } });

    // Keeper saves first shot by deflecting away from goal
    st.onStep({
      tick: 42,
      ballBefore: { x: 1550, y: midY, vx: 580, vy: 0 },
      ballAfter: { x: 1540, y: midY + 15, vx: -250, vy: 180 },
      rebounded: false,
      contactPlayerId: keeper.id,
      kicks: [],
      concedingTeam: null
    }, { ...arena, tick: 42, ball: { x: 1540, y: midY + 15, vx: -250, vy: 180, speed: 308 } });

    // Finisher scores rebound
    st.onStep({
      tick: 60,
      ballBefore: { x: 1460, y: midY + 40, vx: -120, vy: 40 },
      ballAfter: { x: 1475, y: midY + 38, vx: 620, vy: -50 },
      rebounded: false,
      contactPlayerId: null,
      kicks: [{ playerId: finisher.id, team: 'blue', kind: 'quick', preVx: -120, preVy: 40, postVx: 620, postVy: -50, playerX: 1420, playerY: midY + 40, ballX: 1460, ballY: midY + 40 }],
      concedingTeam: 'red'
    }, { ...arena, tick: 60, ball: { x: 1630, y: midY, vx: 620, vy: -50, speed: 622 } });

    const rec = st.onGoal('red', { ...arena, tick: 60 }, { seconds: 70 });
    assert.equal(rec.kind, 'goal');
    assert.equal(rec.scorerId, finisher.id);
    assert.equal(rec.assistId, passer.id);
    const sum = st.getSummary({ blue: 1, red: 0 }, arena.players);
    assert.equal(sum.blue.find(p => p.id === finisher.id).goals, 1);
    assert.equal(sum.blue.find(p => p.id === passer.id).assists, 1);
    assert.equal(sum.red.find(p => p.id === keeper.id).saves, 1);
  }
  console.log('goal_authorship_and_stats: passed');
}

// 5. Defender role in 3v3
{
  const mHumanDef = createMatch('3v3', true, 120, randomFrom(9), { defenderRole: 'human' });
  const blueA = mHumanDef.arena.players.filter(p => p.team === 'blue');
  assert.equal(blueA[0].role, 'defender');
  assert.equal(blueA[1].role, 'field');
  assert.equal(blueA[2].role, 'field');
  assert.ok(blueA[0].x < blueA[1].x && blueA[0].x < blueA[2].x);
  assert.equal(blueA[0].runSpeed, blueA[1].runSpeed);
  assert.equal(blueA[0].sprintSpeed, blueA[1].sprintSpeed);
  assert.equal(blueA[0].r, blueA[1].r);

  const mBotDef = createMatch('3v3', true, 120, randomFrom(9), { defenderRole: 'bot' });
  const blueB = mBotDef.arena.players.filter(p => p.team === 'blue');
  assert.equal(blueB[0].role, 'field');
  const botDef = blueB.find(p => p.role === 'defender');
  assert.ok(botDef && botDef !== blueB[0]);
  assert.ok(botDef.x < blueB[0].x);
  console.log('defender_role: passed');
}
