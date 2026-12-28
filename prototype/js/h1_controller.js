// H1 uses 21 observations at 20 Hz. Physics and human input remain at 60 Hz.
import { FIELD } from './config.js';
import { physics } from './arena.js';
import { BOT_TIERS } from './bot_tiers.js';
import { createPolicy } from './h1/runtime_actor.mjs';

const { width, height } = FIELD;
const KICK_RANGE = (physics.RANGE + 1e-9) * width / physics.REFERENCE;
// In 1v1 the policies lack teammate positioning cues. Delay only bot
// movement by this many 50 ms decisions to keep the three levels distinct.
const DUEL_DELAY = { easy: 3, H1: 1, hard: 0 };
const DIRS = Array.from({ length: 9 }, (_, i) => {
  const angle = (i - 1) * Math.PI / 4;
  return i ? [Math.round(Math.cos(angle)), Math.round(Math.sin(angle))] : [0, 0];
});

export function seeded(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function canKick(arena, player) {
  return !arena.lastStepEvents?.concedingTeam && !player.kickLock &&
    Math.hypot(player.x - arena.ball.x, player.y - arena.ball.y) <= KICK_RANGE;
}

// The networks always see three slots per team. Repeat the last observation
// on short rosters. Only real players receive commands or enter the arena.
function observationRoster(players) {
  const size = players.length / 2;
  if (![1, 2, 3].includes(size) ||
      players.some((p, i) => p.team !== (i < size ? 'blue' : 'red'))) {
    throw Error('Expected two ordered teams of 1–3 players');
  }
  if (size === 3) return players;
  return [0, size].flatMap(start =>
    [0, 1, 2].map(slot => players[start + Math.min(slot, size - 1)]));
}

function point({ x, y }) {
  return [x - width / 2, y - height / 2];
}

// In a duel there is no second player to take over a stationary ball.
// Close the distance, then move in at 45 degrees to break a pin.
function duelDirection(player, ball, side) {
  let dx = ball.x - player.x;
  let dy = ball.y - player.y;
  if (Math.hypot(dx, dy) <= KICK_RANGE) [dx, dy] = [dx + dy, dy - dx];
  const angle = Math.atan2(dy, side ? -dx : dx);
  return 1 + (Math.round(angle * 4 / Math.PI) + 8) % 8;
}

export function makeH1Controller({ tags, human = false, seed, policy, stats = {} }) {
  if (tags.length !== 2 || tags.some(tag => !BOT_TIERS.includes(tag))) {
    throw Error('Invalid bot composition');
  }
  const random = seeded(seed);
  const plans = [];
  let previousArena, roster, history, validCount, origin, previousTick, untouched, duelMoves, stillDecisions;
  Object.assign(stats, { ticks: 0, learnedCommands: 0, humanPass: 0, decisions: 0 });

  return (arena, input) => {
    const { players, ball, tick } = arena;
    const size = players.length / 2;
    if (arena !== previousArena || tick < previousTick) {
      previousArena = arena;
      roster = observationRoster(players);
      history = Array(21).fill([...roster.map(point), point(ball)]);
      validCount = 1;
      stillDecisions = 0;
      if (size === 1) duelMoves = [[], []];
      origin = tick;
      previousTick = null;
      untouched = true;
    }
    const event = arena.lastStepEvents;
    if (untouched && (event?.contactPlayerId != null || event?.kicks?.length ||
        Math.hypot(ball.x - width / 2, ball.y - height / 2) > 1)) {
      untouched = false;
    }

    const phase = (tick - origin) % 3;
    if (phase === 0 && tick !== previousTick) {
      if (previousTick !== null) {
        if (tick - previousTick !== 3) throw Error('Skipped H1 decision tick');
        history.shift();
        history.push([...roster.map(point), point(ball)]);
        validCount = Math.min(history.length, validCount + 1);
      }
      const extra = roster.map(p => [p.stamina, 1, +canKick(arena, p), 1]);
      // Check the full one-second window, so a rebound cannot look like a stall.
      const [bx, by] = history[20][6];
      const still = !event?.concedingTeam && validCount === history.length &&
        history.every(frame => Math.hypot(frame[6][0] - bx, frame[6][1] - by) <= 6);
      stillDecisions = still ? stillDecisions + 1 : 0;
      // If both teams have left a stationary ball for two more seconds,
      // reevaluate the current positions without stale movement cues.
      // Keep the real history ready for the first decision after play resumes.
      const refresh = size > 1 && stillDecisions >= 40;
      const past = refresh ? Array(history.length).fill(history[20]) : history;
      for (let side = 0; side < 2; side++) {
        if (human && size === 1 && side === 0) continue;
        const stationaryStart = untouched && roster.slice(3 * side, 3 * side + 3)
          .every(p => Math.hypot(p.vx, p.vy) * width < 25);
        const plan = policy(past, side, random, { validCount: refresh ? 1 : validCount, extra, stationaryStart });
        if (plan.length !== 9) throw Error('Bad H1 output');
        if (size === 1) {
          const moves = duelMoves[side];
          const approach = still && (!untouched || tick - origin >= 2 / physics.DT);
          const direction = approach ? duelDirection(players[side], ball, side) : plan[0];
          moves.push([direction, plan[0] && plan[1]]);
          if (moves.length > DUEL_DELAY[tags[side]] + 1) moves.shift();
          // A quick kick always uses the current decision and eligibility.
          plans[side] = [moves[0][0], moves[0][1], plan[2]];
        } else {
          plans[side] = plan;
        }
        stats.decisions++;
      }
      previousTick = tick;
    }

    stats.ticks++;
    return players.map((player, i) => {
      if (human && i === 0) {
        stats.humanPass++;
        return input;
      }
      const side = i < size ? 0 : 1;
      const slot = 3 * (i % size);
      const plan = plans[side];
      const dir = plan[slot];
      const [x, y] = DIRS[dir];
      const quick = phase === 0 && plan[slot + 2] && canKick(arena, player);
      stats.learnedCommands++;
      return { x: side ? -x : x, y, shift: !!(dir && plan[slot + 1]), action: quick ? 'quick' : undefined };
    });
  };
}

export function makeH1Factory(tags, human, seed, model, decoder, stats) {
  if (tags.some(tag => tag !== 'H1')) throw Error('Expected Medium bots');
  const policy = createPolicy(model, decoder);
  let kickoff = 0;
  return () => {
    const bucket = {};
    stats?.push(bucket);
    return makeH1Controller({ tags, human, seed: seed + 101 * (++kickoff), policy, stats: bucket });
  };
}
