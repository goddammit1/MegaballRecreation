import test from 'node:test';
import assert from 'node:assert/strict';
import { FIELD } from '../prototype/js/config.js';
import { createArena } from '../prototype/js/arena.js';
import { createMatch } from '../prototype/js/match.js';
import { createMatchStats } from '../prototype/js/match_stats.js';
import { seeded } from '../prototype/js/h1_controller.js';
import {
  createStaticValueProvider,
  evaluateStaticState,
  initRatingValueProvider,
  getDefaultValueProvider,
  setDefaultValueProvider,
  scoreToRating
} from '../prototype/js/rating/index.js';

const W = FIELD.width;
const H = FIELD.height;
const MID_Y = H / 2;

function makePlayer(team, name, x, y) {
  return {
    team,
    name,
    presetId: 'buffon',
    x,
    y,
    r: 35.5,
    runSpeed: 0.108,
    sprintSpeed: 0.1404,
    vx: 0,
    vy: 0,
    sprintTrail: [],
    facingX: team === 'blue' ? 1 : -1,
    facingY: 0
  };
}

function mirrorY(snap) {
  return {
    ...snap,
    ball: { x: snap.ball.x, y: H - snap.ball.y, vx: snap.ball.vx, vy: -snap.ball.vy },
    players: snap.players.map(p => ({ ...p, y: H - p.y, vy: -p.vy }))
  };
}

test('static_value: exact blue/red symmetry, Y-invariance, and football monotonicity', () => {
  const provider = createStaticValueProvider();
  const samples = [
    {
      tick: 1,
      episodeId: 1,
      ball: { x: 1180, y: 290, vx: 320, vy: 55 },
      players: [
        { id: 'blue0', team: 'blue', x: 1130, y: 300, vx: 120, vy: -20, stamina: 0.8, kickLock: false },
        { id: 'red0', team: 'red', x: 1460, y: 390, vx: -80, vy: 30, stamina: 0.6, kickLock: false }
      ]
    },
    {
      tick: 2,
      episodeId: 1,
      ball: { x: 410, y: 610, vx: -420, vy: -90 },
      players: [
        { id: 'blue0', team: 'blue', x: 240, y: 450, vx: -60, vy: 90, stamina: 0.5, kickLock: false },
        { id: 'blue1', team: 'blue', x: 700, y: 320, vx: -110, vy: 10, stamina: 0.9, kickLock: false },
        { id: 'red0', team: 'red', x: 470, y: 590, vx: -140, vy: -30, stamina: 0.7, kickLock: true },
        { id: 'red1', team: 'red', x: 920, y: 400, vx: -50, vy: 0, stamina: 1.0, kickLock: false }
      ]
    },
    {
      tick: 3,
      episodeId: 1,
      ball: { x: W / 2, y: MID_Y, vx: 0, vy: 0 },
      players: [
        { id: 'blue0', team: 'blue', x: 500, y: 300, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'blue1', team: 'blue', x: 500, y: 510, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'blue2', team: 'blue', x: 300, y: MID_Y, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'red0', team: 'red', x: W - 500, y: 300, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'red1', team: 'red', x: W - 500, y: 510, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'red2', team: 'red', x: W - 300, y: MID_Y, vx: 0, vy: 0, stamina: 1, kickLock: false }
      ]
    }
  ];

  for (const snap of samples) {
    const b = provider.evaluateState(snap, 'blue');
    const r = provider.evaluateState(snap, 'red');
    assert.ok(b.pScore >= 0 && b.pScore <= 1 && b.pConcede >= 0 && b.pConcede <= 1);
    assert.ok(Math.abs(b.pScore - r.pConcede) < 1e-12, 'pScore(blue) === pConcede(red)');
    assert.ok(Math.abs(b.pConcede - r.pScore) < 1e-12, 'pConcede(blue) === pScore(red)');

    const my = provider.evaluateState(mirrorY(snap), 'blue');
    assert.ok(Math.abs(b.pScore - my.pScore) < 1e-12, 'Y-mirror invariance for pScore');
    assert.ok(Math.abs(b.pConcede - my.pConcede) < 1e-12, 'Y-mirror invariance for pConcede');
  }

  // Kickoff symmetric position -> V === 0
  const kickOffVal = provider.evaluateState(samples[2], 'blue');
  assert.ok(Math.abs(kickOffVal.pScore - kickOffVal.pConcede) < 1e-12);

  // Monotonicity: box with open goal > midfield > own box
  const mkSnap = (bx, px, defX, bvx = 0) => ({
    tick: 1,
    episodeId: 1,
    ball: { x: bx, y: MID_Y, vx: bvx, vy: 0 },
    players: [
      { id: 'blue0', team: 'blue', x: px, y: MID_Y, vx: 0, vy: 0, stamina: 1, kickLock: false },
      { id: 'red0', team: 'red', x: defX, y: 120, vx: 0, vy: 0, stamina: 1, kickLock: false }
    ]
  });
  const ownBox = evaluateStaticState(mkSnap(220, 175, 900), 'blue');
  const midfield = evaluateStaticState(mkSnap(815, 770, 1200), 'blue');
  const oppBox = evaluateStaticState(mkSnap(1380, 1335, 1100), 'blue');
  const oppShot = evaluateStaticState(mkSnap(1380, 1335, 1100, 620), 'blue');
  assert.ok(oppBox.pScore > midfield.pScore && midfield.pScore > ownBox.pScore);
  assert.ok(oppShot.pScore > oppBox.pScore + 0.15, 'Fast shot on target boosts pScore');

  // Defender blocking corridor lowers pScore
  const blocked = evaluateStaticState({
    tick: 1,
    episodeId: 1,
    ball: { x: 1320, y: MID_Y, vx: 550, vy: 0 },
    players: [
      { id: 'blue0', team: 'blue', x: 1270, y: MID_Y, vx: 0, vy: 0, stamina: 1, kickLock: false },
      { id: 'red0', team: 'red', x: 1520, y: MID_Y, vx: 0, vy: 0, stamina: 1, kickLock: false }
    ]
  }, 'blue');
  assert.ok(blocked.pScore < oppShot.pScore - 0.1, 'Keeper in corridor reduces pScore');

  // Solo (0 opponents) does not return NaN
  const soloVal = evaluateStaticState({
    tick: 1,
    episodeId: 1,
    ball: { x: 1200, y: MID_Y, vx: 0, vy: 0 },
    players: [{ id: 'blue0', team: 'blue', x: 1150, y: MID_Y, vx: 0, vy: 0, stamina: 1, kickLock: false }]
  }, 'blue');
  assert.ok(Number.isFinite(soloVal.pScore) && Number.isFinite(soloVal.pConcede));
  assert.ok(soloVal.pConcede < 0.02);
});

test('scorer: smooth [1.0, 10.0] saturation bounds', () => {
  assert.equal(scoreToRating(0), 6.0);
  assert.equal(scoreToRating(100), 10.0);
  assert.equal(scoreToRating(-100), 1.0);
  let prev = 0;
  for (const s of [-20, -5, -2, -0.5, 0, 0.5, 2, 5, 20]) {
    const r = scoreToRating(s);
    assert.ok(r >= 1.0 && r <= 10.0);
    assert.ok(r >= prev, 'Monotonic rating curve');
    prev = r;
  }
});

test('scenario: dangerous pass outscores meaningless back-passing (anti-farm)', () => {
  // Case A: Meaningless back-and-forth passing in own half (12 touches)
  const arenaFarm = createArena([
    makePlayer('blue', 'FarmerA', 420, 320),
    makePlayer('blue', 'FarmerB', 420, 500),
    makePlayer('red', 'Opp1', 1200, 320),
    makePlayer('red', 'Opp2', 1200, 500)
  ]);
  const stFarm = createMatchStats(arenaFarm.players);
  stFarm.onKickoff(arenaFarm.players);
  const [fA, fB] = arenaFarm.players;
  for (let k = 0; k < 10; k++) {
    const tick = 10 + k * 30;
    const fromA = k % 2 === 0;
    const kicker = fromA ? fA : fB;
    const by = fromA ? 330 : 490;
    const postVy = fromA ? 180 : -180;
    stFarm.onStep({
      tick,
      ballBefore: { x: 430, y: by, vx: 0, vy: 0 },
      ballAfter: { x: 430, y: by + (fromA ? 10 : -10), vx: 0, vy: postVy },
      rebounded: false,
      contactPlayerId: null,
      kicks: [{ playerId: kicker.id, team: 'blue', kind: 'quick', preVx: 0, preVy: 0, postVx: 0, postVy, playerX: kicker.x, playerY: kicker.y, ballX: 430, ballY: by }],
      concedingTeam: null
    }, { ...arenaFarm, tick, ball: { x: 430, y: by, vx: 0, vy: postVy, speed: 180 } });
  }
  const sumFarm = stFarm.getSummary({ blue: 0, red: 0 }, arenaFarm.players, { playedSeconds: 15 });
  const farmRating = sumFarm.blue.find(p => p.id === fA.id).rating;
  assert.ok(farmRating <= 6.2, `Back-passing must not farm rating, got ${farmRating}`);

  // Case B: Progressive through-ball into open attacking box
  const arenaProg = createArena([
    makePlayer('blue', 'Creator', 760, MID_Y),
    makePlayer('blue', 'Striker', 1350, MID_Y - 20),
    makePlayer('red', 'Opp1', 900, 120),
    makePlayer('red', 'Opp2', 1100, 700)
  ]);
  const stProg = createMatchStats(arenaProg.players);
  stProg.onKickoff(arenaProg.players);
  const [creator, striker] = arenaProg.players;
  stProg.onStep({
    tick: 10,
    ballBefore: { x: 800, y: MID_Y, vx: 0, vy: 0 },
    ballAfter: { x: 820, y: MID_Y, vx: 580, vy: -15 },
    rebounded: false,
    contactPlayerId: null,
    kicks: [{ playerId: creator.id, team: 'blue', kind: 'quick', preVx: 0, preVy: 0, postVx: 580, postVy: -15, playerX: creator.x, playerY: creator.y, ballX: 800, ballY: MID_Y }],
    concedingTeam: null
  }, { ...arenaProg, tick: 10, ball: { x: 820, y: MID_Y, vx: 580, vy: -15, speed: 580 } });
  // Striker receives in box 30 ticks later
  stProg.onStep({
    tick: 40,
    ballBefore: { x: 1380, y: MID_Y - 20, vx: 120, vy: 0 },
    ballAfter: { x: 1390, y: MID_Y - 20, vx: 110, vy: 0 },
    rebounded: false,
    contactPlayerId: striker.id,
    kicks: [],
    concedingTeam: null
  }, { ...arenaProg, tick: 40, ball: { x: 1390, y: MID_Y - 20, vx: 110, vy: 0, speed: 110 } });
  const sumProg = stProg.getSummary({ blue: 0, red: 0 }, arenaProg.players, { playedSeconds: 15 });
  const creatorRow = sumProg.blue.find(p => p.id === creator.id);
  assert.ok(creatorRow.rating > farmRating + 0.4, `Progressive pass (${creatorRow.rating}) should beat farm (${farmRating})`);
  assert.ok(creatorRow.breakdown.chances > 0.1 || creatorRow.breakdown.progression > 0.1);
});

test('scenario: missed big chance and defensive blunder penalize rating', () => {
  // Missed big chance: striker alone in front of open goal kicks wide into corner
  const arenaMiss = createArena([
    makePlayer('blue', 'Striker', 1360, MID_Y),
    makePlayer('red', 'Defender', 950, 120)
  ]);
  const stMiss = createMatchStats(arenaMiss.players);
  stMiss.onKickoff(arenaMiss.players);
  const [striker] = arenaMiss.players;
  stMiss.onStep({
    tick: 10,
    ballBefore: { x: 1410, y: MID_Y, vx: 20, vy: 0 },
    ballAfter: { x: 1415, y: MID_Y + 30, vx: -180, vy: 520 },
    rebounded: false,
    contactPlayerId: null,
    kicks: [{ playerId: striker.id, team: 'blue', kind: 'quick', preVx: 20, preVy: 0, postVx: -180, postVy: 520, playerX: striker.x, playerY: striker.y, ballX: 1410, ballY: MID_Y }],
    concedingTeam: null
  }, { ...arenaMiss, tick: 10, ball: { x: 1415, y: MID_Y + 30, vx: -180, vy: 520, speed: 550 } });
  // 0.8s later ball is harmless in far sideline
  stMiss.onStep({
    tick: 58,
    ballBefore: { x: 1180, y: 760, vx: -50, vy: 0 },
    ballAfter: { x: 1178, y: 760, vx: -45, vy: 0 },
    rebounded: true,
    contactPlayerId: null,
    kicks: [],
    concedingTeam: null
  }, { ...arenaMiss, tick: 58, ball: { x: 1178, y: 760, vx: -45, vy: 0, speed: 45 } });
  const sumMiss = stMiss.getSummary({ blue: 0, red: 0 }, arenaMiss.players, { playedSeconds: 15 });
  const strikerRow = sumMiss.blue[0];
  assert.ok(strikerRow.rating < 6.0, `Missed big chance should lower rating below 6.0, got ${strikerRow.rating}`);
  assert.ok(strikerRow.breakdown.mistakes < -0.1, 'Missed chance should record negative mistakes');

  // Defensive blunder: defender kicks ball straight to attacker in own penalty box
  const arenaErr = createArena([
    makePlayer('blue', 'Defender', 260, 220),
    makePlayer('red', 'Striker', 260, MID_Y)
  ]);
  const stErr = createMatchStats(arenaErr.players);
  stErr.onKickoff(arenaErr.players);
  const [def, oppStriker] = arenaErr.players;
  stErr.onStep({
    tick: 10,
    ballBefore: { x: 290, y: 240, vx: 0, vy: 0 },
    ballAfter: { x: 285, y: 260, vx: -30, vy: 340 },
    rebounded: false,
    contactPlayerId: null,
    kicks: [{ playerId: def.id, team: 'blue', kind: 'quick', preVx: 0, preVy: 0, postVx: -30, postVy: 340, playerX: def.x, playerY: def.y, ballX: 290, ballY: 240 }],
    concedingTeam: null
  }, { ...arenaErr, tick: 10, ball: { x: 285, y: 260, vx: -30, vy: 340, speed: 341 } });
  stErr.onStep({
    tick: 34,
    ballBefore: { x: 240, y: MID_Y, vx: -40, vy: 120 },
    ballAfter: { x: 225, y: MID_Y, vx: -580, vy: 0 },
    rebounded: false,
    contactPlayerId: null,
    kicks: [{ playerId: oppStriker.id, team: 'red', kind: 'quick', preVx: -40, preVy: 120, postVx: -580, postVy: 0, playerX: oppStriker.x, playerY: oppStriker.y, ballX: 240, ballY: MID_Y }],
    concedingTeam: null
  }, { ...arenaErr, tick: 34, ball: { x: 225, y: MID_Y, vx: -580, vy: 0, speed: 580 } });
  const sumErr = stErr.getSummary({ blue: 0, red: 0 }, arenaErr.players, { playedSeconds: 15 });
  const defRow = sumErr.blue[0];
  assert.ok(defRow.rating < 5.6, `Blunder giving away point-blank shot must penalize defender, got ${defRow.rating}`);
  assert.ok(defRow.breakdown.mistakes < -0.2);
});

test('scenario: big save outscores weak deflection & AFK player is penalized', () => {
  function runSave(shotVx, ballX) {
    const arena = createArena([
      makePlayer('blue', 'Shooter', ballX - 240, MID_Y),
      makePlayer('red', 'Keeper', 1560, MID_Y)
    ]);
    const st = createMatchStats(arena.players);
    st.onKickoff(arena.players);
    const [shooter, keeper] = arena.players;
    st.onStep({
      tick: 10,
      ballBefore: { x: ballX - 180, y: MID_Y, vx: 0, vy: 0 },
      ballAfter: { x: ballX - 160, y: MID_Y, vx: shotVx, vy: 0 },
      rebounded: false,
      contactPlayerId: null,
      kicks: [{ playerId: shooter.id, team: 'blue', kind: 'quick', preVx: 0, preVy: 0, postVx: shotVx, postVy: 0, playerX: shooter.x, playerY: shooter.y, ballX: ballX - 180, ballY: MID_Y }],
      concedingTeam: null
    }, { ...arena, tick: 10, ball: { x: ballX - 160, y: MID_Y, vx: shotVx, vy: 0, speed: shotVx } });
    st.onStep({
      tick: 24,
      ballBefore: { x: ballX, y: MID_Y, vx: shotVx, vy: 0 },
      ballAfter: { x: ballX - 20, y: MID_Y + 30, vx: -360, vy: 180 },
      rebounded: false,
      contactPlayerId: keeper.id,
      kicks: [],
      concedingTeam: null
    }, { ...arena, tick: 24, ball: { x: ballX - 20, y: MID_Y + 30, vx: -360, vy: 180, speed: 402 } });
    st.onStep({
      tick: 72,
      ballBefore: { x: 1120, y: 650, vx: -120, vy: 50 },
      ballAfter: { x: 1118, y: 651, vx: -118, vy: 49 },
      rebounded: false,
      contactPlayerId: null,
      kicks: [],
      concedingTeam: null
    }, { ...arena, tick: 72, ball: { x: 1118, y: 651, vx: -118, vy: 49, speed: 128 } });
    return st.getSummary({ blue: 0, red: 0 }, arena.players, { playedSeconds: 15 }).red[0];
  }

  const bigSave = runSave(650, 1520);
  const weakSave = runSave(210, 1280);
  assert.equal(bigSave.saves, 1);
  assert.ok(bigSave.rating > 6.5, `Big save should reward keeper, got ${bigSave.rating}`);
  assert.ok(bigSave.breakdown.defense > weakSave.breakdown.defense, 'Close fast shot save > weak distant save');

  // AFK player over 120s
  const arenaAfk = createArena([
    makePlayer('blue', 'AFK', 300, MID_Y),
    makePlayer('red', 'Opp', 1300, MID_Y)
  ]);
  const stAfk = createMatchStats(arenaAfk.players);
  stAfk.onKickoff(arenaAfk.players);
  const sumAfk = stAfk.getSummary({ blue: 0, red: 0 }, arenaAfk.players, { playedSeconds: 120 });
  assert.ok(sumAfk.blue[0].rating <= 5.5, `AFK player must be penalized below 5.5, got ${sumAfk.blue[0].rating}`);
});

test('end-to-end bot matches across 1v1, 2v2, 3v3 (NN default, static override, fallback)', async () => {
  // Default provider initialized by node_bots.mjs must be the verified NN Value network
  assert.equal(getDefaultValueProvider().source, 'nn');

  for (const format of ['1v1', '2v2', '3v3']) {
    const m = createMatch(format, false, 30, seeded(101), {
      seed: 101,
      botTags: ['H1', 'H1']
    });
    while (m.phase !== 'finished') m.step();
    const sum = m.getSummary();
    assert.equal(sum.ratingSource, 'nn');
    const all = [...sum.blue, ...sum.red];
    assert.ok(all.length === (format === '1v1' ? 2 : format === '2v2' ? 4 : 6));
    assert.ok(all.some(r => r.id === sum.mvpId), 'mvpId must match a player');
    for (const r of all) {
      assert.ok(Number.isFinite(r.rating) && r.rating >= 1.0 && r.rating <= 10.0, `${format} rating out of bounds: ${r.rating}`);
      assert.ok(r.breakdown && Number.isFinite(r.breakdown.progression) && Number.isFinite(r.breakdown.defense));
    }
  }

  // Explicit static provider override works identically
  const mStatic = createMatch('2v2', false, 15, seeded(42), {
    seed: 42,
    botTags: ['H1', 'easy'],
    rating: { valueProvider: createStaticValueProvider() }
  });
  while (mStatic.phase !== 'finished') mStatic.step();
  const sumStatic = mStatic.getSummary();
  assert.equal(sumStatic.ratingSource, 'static');
  for (const r of [...sumStatic.blue, ...sumStatic.red]) {
    assert.ok(r.rating >= 1.0 && r.rating <= 10.0);
  }

  // Custom StateValueProvider plug-in
  let calls = 0;
  const customProvider = {
    source: 'custom-test',
    evaluateState() {
      calls++;
      return { pScore: 0.15, pConcede: 0.10 };
    }
  };
  const mCustom = createMatch('1v1', false, 15, seeded(7), {
    seed: 7,
    botTags: ['easy', 'easy'],
    rating: { valueProvider: customProvider }
  });
  while (mCustom.phase !== 'finished') mCustom.step();
  const sumCustom = mCustom.getSummary();
  assert.equal(sumCustom.ratingSource, 'custom-test');
  assert.ok(calls > 0, 'Custom StateValueProvider must be invoked during getSummary()');

  // Transparent fallback to static if weights fail SHA-256 or cannot be read
  const prevProvider = getDefaultValueProvider();
  try {
    const fb = await initRatingValueProvider(async () => new TextEncoder().encode('{"corrupted":true}'));
    assert.equal(fb.source, 'static');
    assert.ok(fb.error instanceof Error);
    assert.equal(getDefaultValueProvider().source, 'static');
  } finally {
    setDefaultValueProvider(prevProvider);
  }
  assert.equal(getDefaultValueProvider().source, 'nn');

  // Solo mode smoke
  const mSolo = createMatch('solo', true, 10, seeded(1));
  for (let i = 0; i < 120; i++) mSolo.step({ x: 1, y: 0 });
  const sumSolo = mSolo.getSummary();
  assert.equal(sumSolo.blue.length, 1);
  assert.ok(sumSolo.blue[0].rating >= 1.0 && sumSolo.blue[0].rating <= 10.0);
});
