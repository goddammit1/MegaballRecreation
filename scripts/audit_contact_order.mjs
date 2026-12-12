// Feed both solvers the same pre-contact states without changing the recorded match.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { physics } from '../prototype/js/arena.js';

if (!process.argv[2]) throw Error('Pass the path to a checkout of ff47b0e');
const base = pathToFileURL(resolve(process.argv[2], 'prototype/js') + '/');
const { createMatch } = await import(new URL('match.js', base));
const { physics: original } = await import(new URL('arena.js', base));
assert.notEqual(original, physics);
const step = original.stepArena;
const stats = [step, physics.stepArena].map(run => ({ run, changed: 0, large: 0, max: 0, min: Infinity }));
const distance = (a, b) => 1630 * Math.hypot(a[0] - b[0], a[1] - b[1]);
let count = 0;
original.stepArena = (state, players, strength) => {
  count++;
  for (const result of stats) {
    const a = structuredClone(state), b = structuredClone(state);
    const p = structuredClone(players), q = structuredClone(players);
    result.run(a, p, 0);
    result.run(b, [...q.slice(3), ...q.slice(0, 3)], 0);
    const diff = distance(a.ball.velocity, b.ball.velocity);
    if (diff > 0.1) result.changed++;
    if (diff > 100) result.large++;
    result.max = Math.max(result.max, diff);
    result.min = Math.min(result.min, ...p.map(body => distance(body.position, a.ball.position)));
    if (result === stats[1]) {
      assert.deepEqual(a, b);
      assert.deepEqual(p, q);
    }
  }
  step(state, players, strength);
};
let seed = 8;
const match = createMatch('3v3', false, 120, () => (seed = seed * 16807 % 2147483647) / 2147483647);
while (match.phase !== 'finished') match.step();
assert.equal(count, 7200);
console.table(stats.map(({run, ...values}) => ({ version: run === step ? 'ff47b0e' : 'current', ...values })));
