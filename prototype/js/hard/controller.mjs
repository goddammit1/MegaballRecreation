// Offline comparisons can supply candidate Hard weights. Match control is
// identical to the game, including the per-team kick history at each kickoff.
import { make3v3Factory } from '../bots_3v3.mjs';

export function makeHardFactory(tags, human, seed, model, decoder, weights, stats) {
  return make3v3Factory(tags, human, seed, { model, decoder, hard: { weights } }, stats);
}
