// All three difficulty levels share the H1 network and its 3v3 input format.
// Main game tiers: easy = Easy V3, H1 (Medium) = F1 Medium (v7_plus), hard (Hard) = F1 Max (gen_54).
import { makeH1Controller, seeded } from './h1_controller.js';
import { BOT_TIERS, DEFAULT_TIER, normalizeBotTag } from './bot_tiers.js';
import { createPolicy } from './h1/runtime_actor.mjs';
import { createHardPolicy, H1_SHA } from './hard/policy.mjs';
import { createNoviceV3, EASY_V3_SHA } from './easy/policy.mjs';
import { createFreestyle } from './freestyle/policy.mjs';

export { BOT_TIERS };

const HARD_SHA = 'fffcec88862897337ce446861990e69a2715898963016143888bdd749d19fd48';
const F1_MEDIUM_SHA = '30357b8bf5f80b68ed8eb6d6cf3f41942c724ecdbf8c3023647ee548160c2a54';
const F1_MAX_SHA = '2dcd41daca3cbeb66e930bf5e2f462e6a277236dc5decde2ee533efd2deee28f';
const MODEL = './js/h1/H1.json';
const DECODER = './js/h1/decoder.json';
const parse = bytes => JSON.parse(new TextDecoder().decode(bytes));

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
}

async function fetchBytes(path) {
  const res = await fetch(path, { cache: 'no-store' });
  if (!res.ok) throw Error(`${path} ${res.status}`);
  return res.arrayBuffer();
}

function probe(policy) {
  const pose = [[-540, 15], [-320, 200], [-90, -15], [90, 25], [340, -100], [520, 100], [0, 0]];
  const options = { validCount: 1, extra: Array.from({ length: 6 }, () => [1, 1, 0, 1]), stationaryStart: true };
  return [...policy(Array(21).fill(pose), 0, seeded(25), options)];
}

export async function load3v3Assets(readBytes = fetchBytes) {
  const manifest = parse(await readBytes('./js/h1/manifest.json'));
  const versions = {};
  let model, decoder;
  // Read each file once, including the large shared model.
  await Promise.all(Object.keys(manifest.files).map(async path => {
    const bytes = await readBytes(path);
    versions[path] = await sha256(bytes);
    if (manifest.strict.includes(path) && versions[path] !== manifest.files[path]) {
      throw Error('H1 input mismatch: ' + path);
    }
    if (path === MODEL) model = parse(bytes);
    if (path === DECODER) decoder = parse(bytes);
  }));
  if (versions[MODEL] !== H1_SHA || versions[MODEL] !== manifest.modelSha ||
      versions[DECODER] !== manifest.decoderSha) {
    throw Error('H1 asset signature mismatch');
  }
  if (JSON.stringify(probe(createPolicy(model, decoder))) !== JSON.stringify(manifest.example)) {
    throw Error('Frozen H1 parity smoke failed');
  }

  // A damaged optional model must not disable the other tiers.
  async function loadModel(label, path, expected, create) {
    try {
      const bytes = await readBytes(path);
      const sha = await sha256(bytes);
      if (sha !== expected) throw Error(label + ' weights signature mismatch');
      const weights = parse(bytes);
      const sample = probe(create(weights));
      if (sample.length !== 9 || sample.some((v, i) => v > (i % 3 ? 1 : 8))) {
        throw Error(label + ' smoke failed');
      }
      versions[path] = sha;
      return { weights, sha };
    } catch (error) {
      console.warn(label + ' bot unavailable:', error);
      return null;
    }
  }

  const [easy, hard, f1Medium, f1Max] = await Promise.all([
    loadModel('easy', './js/easy/weights.json', EASY_V3_SHA, weights => createNoviceV3(model, decoder, weights)),
    loadModel('stock hard', './js/hard/weights.json', HARD_SHA, weights => createHardPolicy(model, decoder, weights).start(false)),
    loadModel('F1 Medium', './js/freestyle/weights_medium.json', F1_MEDIUM_SHA, weights => createFreestyle(model, decoder, weights).start(false)),
    loadModel('F1 Max', './js/freestyle/weights.json', F1_MAX_SHA, weights => createFreestyle(model, decoder, weights).start(false))
  ]);
  return { model, decoder, manifest, versions, easy, hard, f1Medium, f1Max,
    available: { easy: !!easy, H1: !!f1Medium, hard: !!f1Max } };
}

export function resolveBotTag(tag, assets) {
  if (!assets) throw Error('Bot models unavailable');
  const tier = normalizeBotTag(tag);
  if (assets.available[tier]) return tier;
  if (assets.available[DEFAULT_TIER]) return DEFAULT_TIER;
  return BOT_TIERS.find(t => assets.available[t]) ?? DEFAULT_TIER;
}

export function make3v3Factory(tags, human, seed, assets, stats) {
  if (tags.length !== 2 || tags.some(tag => !BOT_TIERS.includes(tag))) {
    throw Error('Invalid bot composition: ' + JSON.stringify(tags));
  }
  if (!assets) throw Error('Bot models unavailable');
  if (tags.includes('easy') && !assets.easy) throw Error('Easy V3 weights not loaded');
  if (tags.includes('H1') && !assets.f1Medium) throw Error('Medium F1 weights not loaded');
  if (tags.includes('hard') && !assets.f1Max) throw Error('Hard F1 Max weights not loaded');

  const { model, decoder } = assets;
  const easy = tags.includes('easy') ? createNoviceV3(model, decoder, assets.easy.weights) : null;
  const medium = tags.includes('H1') ? createFreestyle(model, decoder, assets.f1Medium.weights) : null;
  const hard = tags.includes('hard') ? createFreestyle(model, decoder, assets.f1Max.weights) : null;
  let kickoff = 0;
  return () => {
    const bucket = {};
    stats?.push(bucket);
    const policies = tags.map((tag, side) => {
      if (tag === 'hard') return hard.start(human && side === 0);
      if (tag === 'H1') return medium.start(human && side === 0);
      return easy;
    });
    return makeH1Controller({
      tags, human, seed: seed + 101 * (++kickoff), stats: bucket,
      policy: (history, side, random, options) => policies[side](history, side, random, options)
    });
  };
}

export function buildReplayPolicyMeta(tags, assets) {
  if (!tags.length) return null;
  const meta = {
    modelSha: assets.manifest.modelSha,
    decoderSha: assets.manifest.decoderSha,
    decoder: assets.decoder,
    decisionHz: 20,
    botTags: [...tags],
    experimental: true
  };
  if (tags.includes('hard') && assets.f1Max) meta.f1MaxSha = assets.f1Max.sha;
  if (tags.includes('H1') && assets.f1Medium) meta.f1MediumSha = assets.f1Medium.sha;
  if (tags.includes('easy') && assets.easy) meta.easySha = assets.easy.sha;
  return meta;
}
