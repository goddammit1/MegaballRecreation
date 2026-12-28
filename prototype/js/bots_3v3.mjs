// All three difficulty levels share the H1 network and its 3v3 input format.
import { makeH1Controller, makeH1Factory, seeded } from './h1_controller.js';
import { BOT_TIERS, DEFAULT_TIER, normalizeBotTag } from './bot_tiers.js';
import { createPolicy } from './h1/runtime_actor.mjs';
import { createHardPolicy, H1_SHA } from './hard/policy.mjs';
import { createNoviceV3, EASY_V3_SHA } from './easy/policy.mjs';

export { BOT_TIERS };

const HARD_SHA = 'fffcec88862897337ce446861990e69a2715898963016143888bdd749d19fd48';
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

  // A damaged optional model must not disable the other two tiers.
  async function loadTier(tag, expected, create) {
    const path = `./js/${tag}/weights.json`;
    try {
      const bytes = await readBytes(path);
      const sha = await sha256(bytes);
      if (sha !== expected) throw Error(tag + ' weights signature mismatch');
      const weights = parse(bytes);
      const sample = probe(create(weights));
      if (sample.length !== 9 || sample.some((v, i) => v > (i % 3 ? 1 : 8))) {
        throw Error(tag + ' smoke failed');
      }
      versions[path] = sha;
      return { weights, sha };
    } catch (error) {
      console.warn(tag + ' bot unavailable:', error);
      return null;
    }
  }

  const [easy, hard] = await Promise.all([
    loadTier('easy', EASY_V3_SHA, weights => createNoviceV3(model, decoder, weights)),
    loadTier('hard', HARD_SHA, weights => createHardPolicy(model, decoder, weights).start(false))
  ]);
  return { model, decoder, manifest, versions, easy, hard,
    available: { easy: !!easy, H1: true, hard: !!hard } };
}

export function resolveBotTag(tag, assets) {
  if (!assets) throw Error('Bot models unavailable');
  const tier = normalizeBotTag(tag);
  return tier === DEFAULT_TIER || assets[tier] ? tier : DEFAULT_TIER;
}

export function make3v3Factory(tags, human, seed, assets, stats) {
  if (tags.length !== 2 || tags.some(tag => !BOT_TIERS.includes(tag))) {
    throw Error('Invalid bot composition: ' + JSON.stringify(tags));
  }
  if (!assets) throw Error('Bot models unavailable');
  if (tags.every(tag => tag === DEFAULT_TIER)) {
    return makeH1Factory(tags, human, seed, assets.model, assets.decoder, stats);
  }
  if (tags.includes('hard') && !assets.hard) throw Error('Hard weights not loaded');
  if (tags.includes('easy') && !assets.easy) throw Error('Easy V3 weights not loaded');

  const { model, decoder } = assets;
  const medium = tags.includes('H1') ? createPolicy(model, decoder) : null;
  const hard = tags.includes('hard') ? createHardPolicy(model, decoder, assets.hard.weights) : null;
  const easy = tags.includes('easy') ? createNoviceV3(model, decoder, assets.easy.weights) : null;
  let kickoff = 0;
  return () => {
    const bucket = {};
    stats?.push(bucket);
    const policies = tags.map((tag, side) => {
      if (tag === 'hard') return hard.start(human && side === 0);
      return tag === 'easy' ? easy : medium;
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
  if (tags.includes('hard')) meta.hardSha = assets.hard.sha;
  if (tags.includes('easy')) meta.easySha = assets.easy.sha;
  return meta;
}
