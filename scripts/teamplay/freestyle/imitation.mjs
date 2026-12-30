// H1 remains frozen. Learn a residual on its three shared movement hypotheses,
// with a low-weight release cue inferred from the human impulse windows.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { botAssets } from '../../../prototype/js/node_bots.mjs';
import { createPredictor, encode } from '../../../prototype/js/h1/runtime_actor.mjs';
import { seeded } from '../../../prototype/js/h1_controller.js';
import { localLogits, readScene, styleInput, supportInput } from '../../../prototype/js/freestyle/style.mjs';
import { referenceExamples, work } from './traces.mjs';

const net = createPredictor(botAssets.model);
const rng = seeded(213004);
const rows = [];
const runs = [[],[],[]];
const matches = new Map();
for (const {e, slot, side, t, validCount, weight, extraTag, history, extra, target, support} of referenceExamples()) {
  const idx = slot%3;
  const sx = side ? -1 : 1;
  if (!matches.has(e.match)) matches.set(e.match, matches.size);
  // Marginalize an unobserved gauge by resampling independently of the
  // future movement. It is not a label for sprint or exhaustion.
  for (const z of extra) { z[0] = rng(); z[1] = 1; }
  const scene = readScene(history, side, extra, validCount);
  const x = encode(history, side, validCount, extra);
  const {effective,modeLogits} = net.raw(x);
  const p = scene.own[idx];
  const mx = Math.max(...modeLogits);
  const mass = modeLogits.map(v => Math.exp(v-mx));
  const sum = mass.reduce((a,b) => a+b, 0);
  for (let mode=0; mode<3; mode++) {
    const off = (mode*3+idx)*11;
    const logits = localLogits(effective.subarray(off,off+11), scene.flip);
    const input = styleInput(scene, idx, logits);
    const epoch = e.action === 'release' ? 20-t : 100;
    const row = [matches.get(e.match), e.id, weight, mass[mode]/sum, epoch, p.d,
      p.ux, p.uy, sx*target[0], scene.flip ? -target[1] : target[1], ...logits, ...input];
    if (row.length !== 132 || !row.every(Number.isFinite)) throw Error('Input error');
    rows.push(...row);
    for (let j=0; j<3; j++) {
      const q = scene.own[j];
      if (j === idx || q.d<=p.d || q.d>660 || p.d>108 || Math.hypot(...support[j])>272) continue;
      const k = (mode*3+j)*11;
      const prior = localLogits(effective.subarray(k,k+11),scene.flip);
      const y = support[j];
      const sw = e.lead ? 3.2 : extraTag === 'switchPass' ? 2.8 :
        extraTag === 'backPass' || extraTag === 'cornerEnd' ? 2.4 :
        extraTag === 'steepLift' ? 2.0 : e.space ? 1.65 : 1;
      const run = [matches.get(e.match), e.id, sw,
        mass[mode]/sum, epoch, q.d, q.ux, q.uy, sx*y[0], scene.flip ? -y[1] : y[1],
        ...prior, ...supportInput(scene,j,idx,prior)];
      if (run.length !== 165 || !run.every(Number.isFinite)) throw Error('Support example');
      runs[j].push(...run);
    }
  }
}
writeFileSync(join(work,'imitation.f32'), Buffer.from(Float32Array.from(rows).buffer));
writeFileSync(join(work,'support.f32'), Buffer.from(Float32Array.from(runs.flat()).buffer));
writeFileSync(join(work,'imitation.json'), JSON.stringify([...matches.keys()]));
console.log(rows.length/132/3, 'human observations from', matches.size, 'matches');
