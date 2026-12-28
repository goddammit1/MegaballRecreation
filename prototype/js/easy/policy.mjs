// Novice V3 (Easy) residual policy over the frozen H1 anchor.
// Preserves the exact inference math from scratch/teamplay_h1_easy_novice/novice_runtime_v3.mjs.
import { createPredictor, encode, decodeMovement } from '../h1/runtime_actor.mjs';

export const EASY_V3_SHA = '63d44a38f0f597d3289a96df15933a58f7c745333c4ddb090fbc287bee51c037';

const clip = (x, l = 4) => Math.max(-l, Math.min(l, x));
const sig = x => x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));

function checkLayers(layers, expected, name) {
  if (!Array.isArray(layers) || layers.length !== expected.length) {
    throw Error(`Invalid Easy V3 ${name} layers`);
  }
  for (let l = 0; l < expected.length; l++) {
    const [rows, cols] = expected[l];
    const layer = layers[l];
    if (!Array.isArray(layer?.w) || !Array.isArray(layer?.b) ||
        layer.w.length !== rows || layer.b.length !== rows ||
        !layer.b.every(Number.isFinite) ||
        !layer.w.every(row => Array.isArray(row) && row.length === cols && row.every(Number.isFinite))) {
      throw Error(`Invalid Easy V3 ${name} tensor`);
    }
  }
}

export function validateEasyWeights(net) {
  if (!net || net.stage !== 'final') throw Error('Easy V3 architecture mismatch');
  checkLayers(net.gate, [[32, 26], [1, 32]], 'gate');
  checkLayers(net.direction, [[64, 35], [9, 64]], 'direction');
  return net;
}

export function feat(x, i) {
  const b = 6 * 23, o = i * 23;
  const dist = j => Math.hypot((x[j * 23] - x[b]) * 815, (x[j * 23 + 1] - x[b + 1]) * 405);
  const d = dist(i);
  const ds = [0, 1, 2].filter(j => j !== i).map(dist).sort((a, b) => a - b);
  const od = [3, 4, 5].map(dist).sort((a, b) => a - b);
  return [
    x[o], x[o + 1], x[b], x[b + 1], x[o + 2], x[o + 3], x[b + 2], x[b + 3],
    x[o + 19], x[o + 20], x[o + 21],
    clip(d / 320), clip((ds[0] - d) / 200), clip((ds[1] - d) / 200),
    clip((x[b] - x[o]) * 815 / 150), clip((x[b + 1] - x[o + 1]) * 405 / 150),
    clip(od[0] / 100), clip(od[1] / 200), clip(Math.hypot(x[b + 2], x[b + 3])),
    x[b + 15], x[o + 15], Math.abs(x[b + 1]),
    1 / (1 + Math.exp(-(ds[0] - d) / 40)),
    1 / (1 + Math.exp(-(65 - od[0]) / 15)),
    1 / (1 + Math.exp(-(120 - Math.hypot(x[b + 2], x[b + 3]) * 300) / 30)),
    1 / (1 + Math.exp(-(x[b] + 0.36) / 0.10))
  ];
}

const affine = (f, m) => m.w.map((w, i) => w.reduce((a, v, j) => a + v * f[j], m.b[i]));

export function delta(x, i, model, logits) {
  const f = feat(x, i);
  const g = 1 / (1 + Math.exp(-affine(affine(f, model.gate[0]).map(Math.tanh), model.gate[1])[0]));
  const m = Array.from(logits).reduce((a, b) => a + b, 0) / 9;
  const z = affine(affine(f.concat(Array.from(logits, v => clip(v - m, 8) / 4)), model.direction[0]).map(Math.tanh), model.direction[1]);
  return z.map(v => Math.tanh(v) * 8 * g);
}

function select(values, t, random) {
  let best = 0;
  for (let j = 1; j < values.length; j++) if (values[j] > values[best]) best = j;
  if (t === 0) return best;
  if (!(t > 0 && Number.isFinite(t))) throw Error('invalid temperature');
  const max = values[best], z = Array.from(values, v => Math.exp((v - max) / t));
  let u = random() * z.reduce((a, b) => a + b, 0);
  for (let j = 0; j < z.length; j++) {
    u -= z[j];
    if (u < 0) return j;
  }
  return z.length - 1;
}

export function createNoviceV3(w, dec, net, enabled = true) {
  validateEasyWeights(net);
  if (w?.experiment !== 'H1') throw Error('Incompatible H1 assets');
  const p = createPredictor(w);
  const { temperature, modeTemperature, thawTemperature, thawUntouchedKickoff, moveThreshold, sprintThreshold, quickThreshold } = dec;
  return (past, side, random, { validCount = 21, extra = null, stationaryStart = false } = {}) => {
    const x = encode(past, side, validCount, extra);
    const { modeLogits, effective, order } = p.raw(x);
    const stationary = thawUntouchedKickoff && stationaryStart;
    const T = stationary ? Math.max(temperature, thawTemperature) : temperature;
    const mode = select(modeLogits, stationary ? Math.max(modeTemperature, thawTemperature) : modeTemperature, random);
    const a = new Uint8Array(9);
    for (const i of order) {
      const b = (mode * 3 + i) * 11, j = i * 3;
      const r = enabled ? delta(x, i, net, effective.subarray(b, b + 9)) : Array(9).fill(0);
      const d = Array.from(effective.subarray(b, b + 9), (v, k) => v + r[k]);
      a[j] = decodeMovement(d, T, moveThreshold, stationary && thawTemperature > 0, random);
      a[j + 1] = Number(sig(effective[b + 9]) >= sprintThreshold);
      a[j + 2] = Number(!!extra?.[side * 3 + i][2] && sig(effective[b + 10]) >= quickThreshold);
    }
    return a;
  };
}
