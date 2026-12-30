// Headless matches use the same validated assets as the browser.
import { readFile } from 'node:fs/promises';
import { load3v3Assets } from './bots_3v3.mjs';
import { initRatingValueProvider } from './rating/index.js';

export function readBotFile(path) {
  const file = path.startsWith('/') ? '../..' + path : '../' + path;
  return readFile(new URL(file, import.meta.url));
}

export const [botAssets, ratingValueInit] = await Promise.all([
  load3v3Assets(readBotFile),
  initRatingValueProvider(readBotFile)
]);
export const ratingValueProvider = ratingValueInit.provider;
