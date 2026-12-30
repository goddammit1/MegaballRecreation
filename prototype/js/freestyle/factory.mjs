import { makeH1Controller } from '../h1_controller.js';
import { createPolicy } from '../h1/runtime_actor.mjs';
import { createHardPolicy } from '../hard/policy.mjs';
import { createNoviceV3 } from '../easy/policy.mjs';
import { createFreestyle } from './policy.mjs';

// The experiment runs only in its own 3v3 playtest. Public bot tags,
// profile defaults and the stock match factory stay byte-for-byte unchanged.
export function makeTestFactory(tags, human, seed, assets, weights, stats) {
  const map = weights?.schema === 'h1-freestyle-1' ? { F1: weights } : (weights || {});
  const allowed = ['H1', 'easy', 'hard', ...Object.keys(map)];
  if (tags.length !== 2 || tags.some(t => !allowed.includes(t)))
    throw Error('Invalid experiment pairing');
  const { model, decoder } = assets;
  const freestyle = Object.fromEntries(
    Object.keys(map).filter(k => tags.includes(k)).map(k => [k, createFreestyle(model, decoder, map[k])])
  );
  const hard = tags.includes('hard') ? createHardPolicy(model, decoder, assets.hard.weights) : null;
  const h1 = tags.includes('H1') ? createPolicy(model, decoder) : null;
  const easy = tags.includes('easy') ? createNoviceV3(model, decoder, assets.easy.weights) : null;
  let kickoff = 0;
  return format => {
    if (format !== '3v3') throw Error('F1 is for 3v3');
    const bucket = {};
    stats?.push(bucket);
    const pair = tags.map((tag, side) => {
      if (freestyle[tag]) return freestyle[tag].start(human && !side);
      if (tag === 'hard') return hard.start(human && !side);
      return tag === 'H1' ? h1 : easy;
    });
    // The common 60/20 Hz control bridge only uses tier tags for duel
    // delays. The match and replay always carry the actual experiment tags.
    return makeH1Controller({
      tags: tags.map(t => freestyle[t] ? 'H1' : t), human, seed: seed + 101 * (++kickoff),
      stats: bucket, policy: (history, side, random, options) => pair[side](history, side, random, options)
    });
  };
}
