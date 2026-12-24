import { FIELD, PLAYER_MOVEMENT, PLAYER_RADIUS } from './config.js';
import { createArena, DT } from './arena.js';
import { SPRINT_MULTIPLIER } from './gameplay.js';
import { createController } from './controller.js';
import { createMatchStats } from './match_stats.js';

const { width, height } = FIELD;

function player(team, name, presetId, x, y, {
  runSpeed = PLAYER_MOVEMENT.runSpeed,
  sprintSpeed = runSpeed * SPRINT_MULTIPLIER
} = {}) {
  return {
    team,
    name,
    presetId,
    x: width * x,
    y: height * y,
    r: PLAYER_RADIUS,
    runSpeed,
    sprintSpeed,
    vx: 0,
    vy: 0,
    sprintTrail: [],
    facingX: team === 'blue' ? 1 : -1,
    facingY: 0
  };
}

const formations = {
  '1v1': () => [
    player('blue', 'Игрок 1', 'buffon', 0.30, 0.5),
    player('red', 'Akashi', 'dida', 0.70, 0.5)
  ],
  '2v2': () => [
    player('blue', 'Offender', 'kerzhakov', 0.40, 0.40),
    player('blue', 'deepexsense', 'buffon', 0.34, 0.62),
    player('red', 'Akashi', 'kerzhakov', 0.60, 0.40),
    player('red', 'Хенаро', 'buffon', 0.66, 0.62)
  ],
  '3v3': () => [
    player('blue', 'Offender', 'kerzhakov', 0.415, 0.50),
    player('blue', 'deepexsense', 'buffon', 0.365, 0.625),
    player('blue', 'ingannamorte', 'dida', 0.365, 0.375),
    player('red', 'Akashi', 'kerzhakov', 0.585, 0.50),
    player('red', 'Хенаро', 'buffon', 0.635, 0.375),
    player('red', 'Strдж', 'buffon', 0.635, 0.625)
  ]
};

const ticks = seconds => Math.round(seconds / DT);

function applyDefenderFormation(players, human, defenderRole) {
  const blueDefIdx = defenderRole === 'human' && human ? 0 : 1;
  const redDefIdx = 4;
  const blueFieldSlots = [
    [0.415, 0.43],
    [0.375, 0.61]
  ];
  const redFieldSlots = [
    [0.585, 0.57],
    [0.625, 0.39]
  ];

  let bSlot = 0;
  let rSlot = 0;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.team === 'blue') {
      if (i === blueDefIdx) {
        p.role = 'defender';
        p.x = width * 0.24;
        p.y = height * 0.50;
      } else {
        p.role = 'field';
        const [fx, fy] = blueFieldSlots[bSlot++];
        p.x = width * fx;
        p.y = height * fy;
      }
    } else {
      if (i === redDefIdx) {
        p.role = 'defender';
        p.x = width * 0.76;
        p.y = height * 0.50;
      } else {
        p.role = 'field';
        const [fx, fy] = redFieldSlots[rSlot++];
        p.x = width * fx;
        p.y = height * fy;
      }
    }
  }
}

export function createMatch(format, human, seconds = 120, random = Math.random, options = {}) {
  let control, arena;
  const preventDoubleKick = options.preventDoubleKick ?? (format !== 'solo');
  const ranked = Boolean(options.ranked);
  const goldenGoal = Boolean(options.goldenGoal ?? ranked);
  const defenderRole = options.defenderRole ?? null;
  const arenaOptions = { ...options, preventDoubleKick };
  const stats = createMatchStats();

  const match = {
    format,
    human,
    ranked,
    goldenGoal,
    defenderRole,
    overtime: false,
    overtimeTicks: 0,
    overtimeBannerTicks: 0,
    decidedInOvertime: false,
    lastGoal: null,
    goalsLog: [],
    score: { red: 0, blue: 0 },
    remaining: ticks(seconds),
    get seconds() {
      return this.overtime ? Math.floor(this.overtimeTicks * DT) : Math.ceil(this.remaining * DT);
    },
    get arena() { return arena; },
    getSummary() {
      return stats.getSummary(this.score, arena ? arena.players : []);
    },
    step
  };

  function kickoff() {
    const players = format === 'solo' ? formations['1v1']().slice(0, 1) : formations[format]();
    if (format === 'solo') players[0].x = width / 2 - 55;
    if (human) {
      players[0].name = options.humanName || 'Вы';
      if (options.humanPresetId) players[0].presetId = options.humanPresetId;
      if (options.humanClubTag) players[0].clubTag = options.humanClubTag;
    } else if (format === '1v1') {
      players[0].name = 'Offender';
    }
    if (format === '3v3' && defenderRole) {
      applyDefenderFormation(players, human, defenderRole);
    }
    for (const [i, p] of players.entries()) {
      p.rosterIndex = i;
      // Vary the approach angle without changing ball placement or shot strength.
      p.approach = (random() - 0.5) * 0.36;
    }
    arena = createArena(players, arenaOptions);
    stats.onKickoff(arena.players);
    control = createController(format, human);
    match.phase = 'countdown';
    match.delay = ticks(3);
  }

  function step(input = {}) {
    if (match.phase === 'finished') return;
    if (match.phase !== 'playing') {
      if (match.phase === 'goal') {
        const inputs = format === 'solo' ? [input] : control(arena, input);
        arena.stepGoal(inputs);
      }
      if (--match.delay > 0) return;
      if (match.phase === 'goal') {
        if (match.decidedInOvertime) {
          match.phase = 'finished';
        } else {
          kickoff();
        }
      } else {
        match.phase = 'playing';
      }
      return;
    }
    const inputs = format === 'solo' ? [input] : control(arena, input);
    if (arena.tick < ticks(0.35)) {
      inputs.forEach((cmd, i) => {
        if ((!human || i) && cmd.x) cmd.y += arena.players[i].approach;
      });
    }
    const conceded = arena.step(inputs);
    stats.onStep(arena.lastStepEvents, arena);
    if (conceded) {
      const goalRecord = stats.onGoal(conceded, arena, {
        seconds: match.seconds,
        overtime: match.overtime
      });
      match.lastGoal = goalRecord;
      match.goalsLog.push(goalRecord);
      match.ownGoal = goalRecord.kind === 'own_goal';
      match.scorer = goalRecord.scoringTeam;
      match.score[match.scorer]++;
      match.phase = 'goal';
      match.delay = ticks(3);
      if (match.overtime) {
        match.decidedInOvertime = true;
      }
    }
    if (!match.overtime) {
      if (--match.remaining === 0) {
        if (match.goldenGoal && match.score.blue === match.score.red) {
          match.overtime = true;
          match.overtimeBannerTicks = ticks(2.2);
        } else {
          match.phase = 'finished';
        }
      }
    } else {
      match.overtimeTicks++;
      if (match.overtimeBannerTicks > 0) match.overtimeBannerTicks--;
    }
  }
  kickoff();
  return match;
}
