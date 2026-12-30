// Pure JS/Float32Array inference runtime for the VAEP/EPV Value network.
// Implements the shared StateValueProvider contract:
//   evaluateState(snapshot, team) -> { pScore, pConcede }
// Works identically in both browser and Node without Node-specific imports.
import {
  BALL_DIM,
  PLAYER_DIM,
  MAX_TEAM_PLAYERS,
  FORMAT_DIM,
  createFeatureBuffers,
  extractFeatures
} from './features.js';

export const SCHEMA = 'rating-value-v1';
export const VALUE_WEIGHTS_SHA = 'cbf2107ae60b9cdbf3459a2f4cf69e24d27a456be5f9a26169e51cf7e11ce15e';

const DEFAULT_WEIGHTS_PATH = './js/rating/value_weights.json';

function decodeBase64(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return Uint8Array.from(Buffer.from(b64, 'base64'));
}

function decodeTensor(spec, expectedLen, label) {
  if (Array.isArray(spec)) {
    if (spec.length !== expectedLen) {
      throw Error(`Bad ${label} length: ${spec.length} !== ${expectedLen}`);
    }
    const out = Float32Array.from(spec);
    if (!out.every(Number.isFinite)) throw Error(`Non-finite values in ${label}`);
    return out;
  }
  if (spec && spec.dtype === 'int16' && typeof spec.data === 'string') {
    const bytes = decodeBase64(spec.data);
    if (bytes.byteLength !== expectedLen * 2) {
      throw Error(`Bad ${label} int16 byte length: ${bytes.byteLength} !== ${expectedLen * 2}`);
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float32Array(expectedLen);
    if (Array.isArray(spec.scales) && Array.isArray(spec.shape) && spec.shape.length === 2) {
      const [rows, cols] = spec.shape;
      if (rows * cols !== expectedLen || spec.scales.length !== rows) {
        throw Error(`Bad ${label} per-row scale shape`);
      }
      for (let r = 0; r < rows; r++) {
        const scale = Math.fround(spec.scales[r]);
        if (!Number.isFinite(scale)) throw Error(`Non-finite scale in ${label}`);
        const rowOff = r * cols;
        for (let c = 0; c < cols; c++) {
          const idx = rowOff + c;
          out[idx] = Math.fround(view.getInt16(idx * 2, true) * scale);
        }
      }
    } else if (Number.isFinite(spec.scale)) {
      const scale = Math.fround(spec.scale);
      for (let i = 0; i < expectedLen; i++) {
        out[i] = Math.fround(view.getInt16(i * 2, true) * scale);
      }
    } else {
      throw Error(`Missing scale(s) in quantized ${label}`);
    }
    if (!out.every(Number.isFinite)) throw Error(`Non-finite quantized values in ${label}`);
    return out;
  }
  throw Error(`Unsupported tensor encoding for ${label}`);
}

function compileMLP(layerSpecs, shapes, label) {
  if (!Array.isArray(layerSpecs) || layerSpecs.length !== shapes.length - 1) {
    throw Error(`Invalid ${label} layer count`);
  }
  return layerSpecs.map((item, idx) => {
    const inDim = shapes[idx];
    const outDim = shapes[idx + 1];
    const w = decodeTensor(item?.weight, outDim * inDim, `${label}[${idx}].weight`);
    const b = decodeTensor(item?.bias, outDim, `${label}[${idx}].bias`);
    return { w, b, inDim, outDim, out: new Float32Array(outDim) };
  });
}

function runLinearTanh(layer, input, inputOffset, activate) {
  const { w, b, inDim, outDim, out } = layer;
  let wOff = 0;
  for (let i = 0; i < outDim; i++) {
    let acc = b[i];
    for (let j = 0; j < inDim; j++) {
      acc += w[wOff++] * input[inputOffset + j];
    }
    out[i] = activate ? Math.tanh(acc) : acc;
  }
  return out;
}

function runEncoderAndPool(layers, playerBuf, mask, count, meanOut, maxOut) {
  const embDim = layers[layers.length - 1].outDim;
  if (count <= 0) {
    meanOut.fill(0);
    maxOut.fill(0);
    return;
  }
  meanOut.fill(0);
  maxOut.fill(-Infinity);
  let seen = 0;
  for (let s = 0; s < MAX_TEAM_PLAYERS; s++) {
    if (!mask[s]) continue;
    let cur = runLinearTanh(layers[0], playerBuf, s * PLAYER_DIM, true);
    for (let l = 1; l < layers.length; l++) {
      cur = runLinearTanh(layers[l], cur, 0, true);
    }
    for (let d = 0; d < embDim; d++) {
      const v = cur[d];
      meanOut[d] += v;
      if (v > maxOut[d]) maxOut[d] = v;
    }
    seen++;
  }
  if (seen === 0) {
    meanOut.fill(0);
    maxOut.fill(0);
    return;
  }
  const inv = 1 / seen;
  for (let d = 0; d < embDim; d++) meanOut[d] *= inv;
}

function sigmoid(x) {
  if (x >= 0) return 1 / (1 + Math.exp(-x));
  const e = Math.exp(x);
  return e / (1 + e);
}

/**
 * Validates exported JSON weights and builds a synchronous StateValueProvider.
 */
export function createNNValueProvider(weights, { verifySmoke = true } = {}) {
  if (!weights || weights.schema !== SCHEMA) {
    throw Error(`Unsupported value weights schema: ${weights?.schema}`);
  }
  const dims = weights.dims || {};
  if (dims.ball !== BALL_DIM || dims.player !== PLAYER_DIM || dims.out !== 2) {
    throw Error('Incompatible value network feature dimensions');
  }
  const encH = dims.encHidden;
  const headH = dims.headHidden;
  if (!Number.isInteger(encH) || encH < 4 || !Array.isArray(headH) || headH.length !== 2) {
    throw Error('Invalid value network hidden dimensions');
  }
  const activation = weights.activation === 'softmax3' ? 'softmax3' : 'sigmoid';
  const temp = weights.temperature;
  if (!Array.isArray(temp) || temp.length !== 2 || !temp.every(t => Number.isFinite(t) && t > 0)) {
    throw Error('Invalid temperature calibration parameters');
  }
  const tScore = temp[0];
  const tConcede = temp[1];
  const horizonSec = Number.isFinite(weights.horizonSec) ? weights.horizonSec : 8;

  const ownEnc = compileMLP(weights.ownEnc, [PLAYER_DIM, encH, encH], 'ownEnc');
  const oppEnc = compileMLP(weights.oppEnc, [PLAYER_DIM, encH, encH], 'oppEnc');
  const headInDim = BALL_DIM + encH * 4 + FORMAT_DIM;
  const head = compileMLP(weights.head, [headInDim, headH[0], headH[1], 2], 'head');

  // Pre-allocated scratch buffers for zero-GC end-of-match batch evaluation
  const featBuf = createFeatureBuffers();
  const ownMean = new Float32Array(encH);
  const ownMax = new Float32Array(encH);
  const oppMean = new Float32Array(encH);
  const oppMax = new Float32Array(encH);
  const headIn = new Float32Array(headInDim);

  function evaluateState(snapshot, team) {
    extractFeatures(snapshot, team, featBuf);
    runEncoderAndPool(ownEnc, featBuf.own, featBuf.ownMask, featBuf.ownCount, ownMean, ownMax);
    runEncoderAndPool(oppEnc, featBuf.opp, featBuf.oppMask, featBuf.oppCount, oppMean, oppMax);

    let off = 0;
    headIn.set(featBuf.ball, off); off += BALL_DIM;
    headIn.set(ownMean, off); off += encH;
    headIn.set(ownMax, off); off += encH;
    headIn.set(oppMean, off); off += encH;
    headIn.set(oppMax, off); off += encH;
    headIn[off] = featBuf.format;

    let cur = runLinearTanh(head[0], headIn, 0, true);
    cur = runLinearTanh(head[1], cur, 0, true);
    const logits = runLinearTanh(head[2], cur, 0, false);

    const zs = logits[0] / tScore;
    const zc = logits[1] / tConcede;

    let pScore;
    let pConcede;
    if (activation === 'softmax3') {
      const m = Math.max(0, zs, zc);
      const es = Math.exp(zs - m);
      const ec = Math.exp(zc - m);
      const en = Math.exp(-m);
      const denom = es + ec + en;
      pScore = es / denom;
      pConcede = ec / denom;
    } else {
      pScore = sigmoid(zs);
      pConcede = sigmoid(zc);
    }
    return { pScore, pConcede };
  }

  if (verifySmoke && Array.isArray(weights.smoke) && weights.smoke.length > 0) {
    for (let i = 0; i < weights.smoke.length; i++) {
      const probe = weights.smoke[i];
      const got = evaluateState(probe.snapshot, probe.team);
      const exp = probe.expected;
      if (
        !exp ||
        Math.abs(got.pScore - exp.pScore) > 1e-4 ||
        Math.abs(got.pConcede - exp.pConcede) > 1e-4
      ) {
        throw Error(
          `Value network smoke probe #${i} failed: got (${got.pScore}, ${got.pConcede}) ` +
          `vs expected (${exp?.pScore}, ${exp?.pConcede})`
        );
      }
    }
  }

  return {
    source: 'nn',
    schema: SCHEMA,
    horizonSec,
    activation,
    temperature: [tScore, tConcede],
    metadata: weights.metrics || null,
    evaluateState
  };
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
}

async function fetchBytes(path) {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw Error(`${path} ${res.status}`);
  return res.arrayBuffer();
}

/**
 * Loads, SHA-256 verifies, and smoke-tests value_weights.json in browser or Node.
 * Pass custom `readBytes` in Node (e.g., `() => readFile(new URL('./value_weights.json', import.meta.url))`).
 */
export async function loadNNValueProvider(
  readBytes = fetchBytes,
  { path = DEFAULT_WEIGHTS_PATH, expectedSha = VALUE_WEIGHTS_SHA } = {}
) {
  const raw = await readBytes(path);
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const sha = await sha256Hex(bytes);
  if (expectedSha && sha !== expectedSha) {
    throw Error(`Value weights SHA-256 mismatch: ${sha} !== ${expectedSha}`);
  }
  const weights = JSON.parse(new TextDecoder().decode(bytes));
  const provider = createNNValueProvider(weights, { verifySmoke: true });
  return { ...provider, sha };
}
