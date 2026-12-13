import { FIELD, PLAYER_MOVEMENT, PLAYER_RADIUS } from './config.js';
import { createArena, DT } from './arena.js';
import { SPRINT_MULTIPLIER } from './gameplay.js';
import { createController } from './controller.js';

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
  '3v3': () => [
    player('blue', 'Offender', 'kerzhakov', 0.415, 0.50),
    player('blue', 'deepexsense', 'buffon', 0.365, 0.625),
    player('blue', 'ingannamorte', 'dida', 0.365, 0.375, { runSpeed: 0.102 }),
    player('red', 'Akashi', 'kerzhakov', 0.585, 0.50),
    player('red', 'Хенаро', 'buffon', 0.635, 0.375),
    player('red', 'Strдж', 'buffon', 0.635, 0.625)
  ]
};

const ticks = seconds => Math.round(seconds / DT);

export function createMatch(format, human, seconds = 120, random = Math.random) {
  let control, arena;
  const match = {
    human, score: { red: 0, blue: 0 }, remaining: ticks(seconds),
    get seconds() { return Math.ceil(this.remaining * DT); },
    get arena() { return arena; },
    step
  };

  function kickoff() {
    const players = format === 'solo' ? formations['1v1']().slice(0, 1) : formations[format]();
    if (format === 'solo') players[0].x = width / 2 - 55;
    if (human) players[0].name = 'Вы';
    else if (format === '1v1') players[0].name = 'Offender';
    // Vary the approach angle without changing ball placement or shot strength.
    for (const p of players) p.approach = (random() - 0.5) * 0.36;
    arena = createArena(players);
    control = createController(format, human);
    match.phase = 'countdown';
    match.delay = ticks(3);
  }

  function step(input = {}) {
    if (match.phase === 'finished') return;
    if (match.phase !== 'playing') {
      if (match.phase === 'goal') arena.afterGoal();
      if (--match.delay > 0) return;
      if (match.phase === 'goal') kickoff();
      else match.phase = 'playing';
      return;
    }
    const inputs = format === 'solo' ? [input] : control(arena, input);
    if (arena.tick < ticks(0.35)) {
      inputs.forEach((cmd, i) => {
        if ((!human || i) && cmd.x) cmd.y += arena.players[i].approach;
      });
    }
    const conceded = arena.step(inputs);
    if (conceded) {
      match.ownGoal = arena.ball.lastTouchedBy === conceded;
      match.scorer = conceded === 'blue' ? 'red' : 'blue';
      match.score[match.scorer]++;
      match.phase = 'goal';
      match.delay = ticks(3);
    }
    if (--match.remaining === 0) match.phase = 'finished';
  }
  kickoff();
  return match;
}
