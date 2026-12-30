import { FIELD, PLAYER_MOVEMENT, PLAYER_RADIUS } from './config.js';
import { createArena, DT } from './arena.js';
import { SPRINT_MULTIPLIER } from './gameplay.js';
import { DEFAULT_TIER } from './bot_tiers.js';
import { make3v3Factory } from './bots_3v3.mjs';
import { createMatchStats } from './match_stats.js';

// Node simulations can start a match without the menu's preloaded models.
const localAssets = typeof window === 'undefined' ? (await import('./node_bots.mjs')).botAssets : null;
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
  const recorder = options.recorder ?? null;
  const tags = options.botTags ?? [DEFAULT_TIER, DEFAULT_TIER];
  const factory = format === 'solo' ? null : options.controllerFactory ?? make3v3Factory(
    tags, human, options.seed ?? Math.floor(random() * 2 ** 32), options.botAssets ?? localAssets, options.botStats
  );
  const getSources = () => arena.players.map((p, i) =>
    format === 'solo' || (human && i === 0) ? 'human' : tags[p.team === 'blue' ? 0 : 1]);
  const preventDoubleKick = options.preventDoubleKick ?? true;
  const ranked = Boolean(options.ranked);
  const goldenGoal = Boolean(options.goldenGoal ?? ranked);
  const defenderRole = options.defenderRole ?? null;
  const arenaOptions = { ...options, preventDoubleKick };
  const stats = createMatchStats([], options.rating);
  let liveTicks = 0;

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
    recorder,
    botSources: getSources,
    getSummary() {
      return stats.getSummary(this.score, arena ? arena.players : [], {
        playedSeconds: liveTicks * DT,
        durationSeconds: seconds,
        format
      });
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
    for (const [i, p] of players.entries()) p.rosterIndex = i;
    arena = createArena(players, arenaOptions);
    stats.onKickoff(arena.players);
    control = factory?.(format, human);
    match.phase = 'countdown';
    match.delay = ticks(3);
    recorder?.kickoff(match, arena);
  }

  function advance(kind, input) {
    const inputs = format === 'solo' ? [input] : control(arena, input);
    if (!recorder) return arena[kind](inputs);
    return recorder.boundary(kind, match, arena, inputs, input, getSources(), () => arena[kind](inputs));
  }

  function step(input = {}) {
    if (match.phase === 'finished') return;
    if (match.phase !== 'playing') {
      if (match.phase === 'goal') advance('stepGoal', input);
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
    const conceded = advance('step', input);
    liveTicks++;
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
      recorder?.mark('goal', match, { scorer: match.scorer });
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
