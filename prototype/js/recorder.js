import { DT, physics } from './arena.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';

export const HZ = Math.round(1 / DT);
export const SECONDS = 12;
const capacity = HZ * SECONDS;
const radius = 50;
const threshold = Math.round(0.5 * HZ);
const grace = 2;
const W = FIELD.width;
const edge = physics.INSET * W + 2.5;
const goalMargin = physics.BALL_RADIUS * W;

// Geometric candidates only. No changes to the solver, contact events or controller.
function nearbyPairs({ players, ball: b }) {
  const close = players.filter(p => Math.hypot(p.x - b.x, p.y - b.y) <= radius);
  const pairs = [];
  for (const [i, p] of close.entries()) {
    for (const q of close.slice(i + 1)) {
      if ((p.x-b.x)*(q.x-b.x) + (p.y-b.y)*(q.y-b.y) <= 0)
        pairs.push([p.id, q.id].sort());
    }
    const outsideGoal = b.y <= GOAL_TOP + goalMargin || b.y >= GOAL_BOTTOM - goalMargin;
    if (b.y <= edge && p.y > b.y) pairs.push([p.id, 'top']);
    if (FIELD.height-b.y <= edge && p.y < b.y) pairs.push([p.id, 'bottom']);
    if (outsideGoal && b.x <= edge && p.x > b.x) pairs.push([p.id, 'left']);
    if (outsideGoal && W-b.x <= edge && p.x < b.x) pairs.push([p.id, 'right']);
  }
  return pairs;
}

export function createRecorder(format, log = event => console.info('[arena]', event)) {
  const frames = new Array(capacity);
  const active = new Map(), events = [];
  let tick = 0;
  function observe(arena, playing) {
    const seen = new Set();
    if (playing) for (const pair of nearbyPairs(arena)) {
      const key = pair.join('/');
      seen.add(key);
      const e = active.get(key) ?? { pair, start: tick, samples: 0 };
      active.set(key, e);
      e.end = tick;
      if (++e.samples === threshold) {
        events.push(e);
        log({ type: 'squeeze-start', ...e });
      }
    }
    for (const [key, e] of active) {
      if (playing && (seen.has(key) || tick - e.end <= grace)) continue;
      active.delete(key);
      e.closed = true;
      if (e.samples >= threshold) log({ type: 'squeeze-end', ...e });
    }
  }
  function record(match, commands) {
    const {arena, phase, score, remaining, delay, ownGoal, scorer} = match;
    const {players, ball: b} = arena;
    tick++;
    observe(arena, phase === 'playing');
    frames[(tick-1) % capacity] = {
      tick, arenaTick: arena.tick, phase, score: {...score}, remaining, delay, ownGoal, scorer,
      ball: {x:b.x, y:b.y, vx:b.vx, vy:b.vy, wall: !!commands && b.lastWallBounceTick === arena.tick},
      players: players.map((p,i) => ({
        id:p.id, x:p.x, y:p.y, vx:p.vx*W, vy:p.vy*W, facingX:p.facingX, facingY:p.facingY,
        stamina:p.stamina, charge:p.charge, kickRing:p.kickRing,
        strikeFlash:p.strikeFlash && {...p.strikeFlash}, input:commands?.[i] && {...commands[i]}
      }))
    };
  }
  function snapshot(human, theme) {
    const length = Math.min(tick, capacity);
    return {
      schema:'arena-clip/1', physics:'v1', format, human, theme, hz:HZ,
      units:'field px, px/s', width:W, height:FIELD.height,
      rule:{radius, wallMargin:2.5, threshold, grace},
      events:events.filter(e => e.end > tick-length).map(e => ({...e, type:'squeeze'})),
      frames:Array.from({length}, (_,i) => frames[(tick-length+i)%capacity])
    };
  }
  return {record, snapshot};
}
