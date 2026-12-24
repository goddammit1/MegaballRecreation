import { physics, DT } from './arena.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';

const W = physics.REFERENCE;
const size = [1, FIELD.height / FIELD.width];
export const names = ['Akashi', 'Хенаро', 'Strдж', 'Offender', 'ingannamorte', 'deepexsense'];

// Source frame, corrected clock tick, then the ball and six player centers.
// Use one observation per tick and interpolate only missing ticks.
function timeline(frames) {
  const ticks = new Map(frames.map(row => [row[1], row]));
  const rows = [];
  for (const row of ticks.values()) {
    const prev = rows.at(-1);
    if (prev) {
      for (let t = prev[1] + 1; t < row[1]; t++) {
        const f = (t - prev[1]) / (row[1] - prev[1]);
        rows.push(row.map((v, i) => prev[i] + (v - prev[i]) * f));
      }
    }
    rows.push(row);
  }
  return rows;
}

function position(row, id) {
  return size.map((extent, axis) => extent / 2 + row[2 + 2 * id + axis] / W);
}

// Fit incoming velocity only from observations up to and including the start.
function incoming(rows, start, axis) {
  let cross = 0, square = 0;
  for (let i = 0; i < start; i++) {
    const t = (i - start) * DT;
    const h = -Math.expm1(-physics.DAMPING * t) / physics.DAMPING;
    cross += h * (rows[i][axis + 2] - rows[start][axis + 2]);
    square += h * h;
  }
  return cross / (square * W);
}

export function replay(sample, reverse = false, contact = null) {
  const rows = timeline(sample.frames);
  const tickOf = frame => sample.frames.find(r => r[0] === frame)[1];
  const start = tickOf(sample.start) - rows[0][1];
  const kicks = new Map(sample.kicks.map(([frame, id]) => [tickOf(frame) - 1, id]));
  const ballRadius = contact?.ballRadiusPx != null ? contact.ballRadiusPx / W : physics.BALL_RADIUS;
  const state = {
    ball: {
      position: position(rows[start], 0),
      velocity: [0, 1].map(axis => incoming(rows, start, axis)),
      goal: { top: GOAL_TOP / FIELD.width + ballRadius, bottom: GOAL_BOTTOM / FIELD.width - ballRadius }
    },
    ...(contact ? { contact: {
      restitution: contact.restitution,
      playerInverseMass: contact.playerInverseMass,
      separation: physics.PLAYER_RADIUS + ballRadius
    } } : {}),
    extents: size, rebounds: 0, range: physics.RANGE
  };
  return rows.slice(start).map((row, i) => {
    const bodies = names.map((id, j) => {
      const current = position(row, j + 1);
      const prev = position(rows[start + i - 1], j + 1);
      return { id, inset: 0, position: current, velocity: current.map((x, a) => (x - prev[a]) / DT) };
    });
    const target = position(row, 0);
    const distance = (a, b) => W * Math.hypot(a[0] - b[0], a[1] - b[1]);
    const measured = distance(bodies[2].position, bodies[5].position);
    const before = state.rebounds;
    state.kick = null;
    const ordered = reverse ? [...bodies].reverse() : bodies;
    if (sample.pair) {
      // The observed ball is a marker only in the player contact experiment.
      physics.solveContacts(state, ordered, false);
      const separation = distance(bodies[2].position, bodies[5].position);
      return { frame: row[0], tick: row[1], players: bodies.map(p => p.position), target,
        measured, separation, error: Math.abs(separation - measured) };
    }
    if (i) {
      physics.stepArena(state, ordered, 0);
    }
    // The first outbound frame follows the end-of-tick kick.
    if (kicks.has(row[1])) physics.kickBall(state, bodies[kicks.get(row[1])]);
    const ball = [...state.ball.position];
    const error = W * Math.hypot(ball[0] - target[0], ball[1] - target[1]);
    return { frame: row[0], tick: row[1], ball, target, error, players: bodies.map(p => p.position),
      contact: state.lastContact, rebound: state.rebounds > before, hit: state.kick?.hit };
  });
}
