// Headless matches use the same validated assets as the browser.
import { readFile } from 'node:fs/promises';
import { load3v3Assets } from './bots_3v3.mjs';

export function readBotFile(path) {
  const file = path.startsWith('/') ? '../..' + path : '../' + path;
  return readFile(new URL(file, import.meta.url));
}

export const botAssets = await load3v3Assets(readBotFile);
