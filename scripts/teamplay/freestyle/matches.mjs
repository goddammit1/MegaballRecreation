// Capture the same physical events for the UI, submitted replays and headless 3v3.
// Rows describe the state *after* each live step. Kick/contact columns never
// contain input requests. Exclude countdowns, the goal animation and its bounces.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainThread } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parallel, worker, root } from '../hard/rollouts.mjs';
import { botAssets } from '../../../prototype/js/node_bots.mjs';
import { createMatch } from '../../../prototype/js/match.js';
import { verifyReplay } from '../../../prototype/js/replay_verify.js';

const width = 48;
const px = 1630;
const index = id => id ? Number(id.at(-1)) : -1;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const colors = ['blue', 'red'];
const data = resolve(root, 'scratch/h1_freestyle');
const defaultFiles = [
  '2026-12-28T21-50-03-468Z', '2026-12-29T14-52-24-315Z', '2026-12-29T14-56-53-183Z'
].map(id => join(homedir(), 'Downloads', 'megaball-manual-' + id + '.json'));

function trajectory(frames) {
  const values = new Float32Array(frames * width);
  let offset = 0;
  function step(event, players) {
    const {tick, ballAfter: b, kicks, contactPlayerId, rebounded, concedingTeam} = event;
    if (players.length !== 6) throw Error('Expected 3v3');
    values.set([b.x - 815, b.y - 405, b.vx, b.vy], offset);
    for (let i = 0; i < 6; i++) {
      const p = players[i];
      if (p.team !== colors[Math.floor(i/3)] || index(p.id) !== i) throw Error('Bad player order');
      values.set([p.x - 815, p.y - 405, p.vx * px, p.vy * px, p.stamina, +!!p.kickLock], offset + 4 + 6*i);
    }
    const mask = kicks.reduce((m, k) => m | 1 << index(k.playerId), 0);
    values.set([tick, mask, index(contactPlayerId), +rebounded, colors.indexOf(concedingTeam),
      kicks[0]?.preVx ?? 0, kicks[0]?.preVy ?? 0, +(kicks[0]?.kind === 'super')], offset + 40);
    offset += width;
  }
  function save(path, meta) {
    if (offset !== values.length || !values.every(Number.isFinite)) throw Error('Incomplete trajectory');
    const bytes = Buffer.from(values.buffer);
    writeFileSync(path, Buffer.concat([Buffer.from(JSON.stringify({
      ...meta, hz: 60, frames, width, sha: sha(bytes)
    }) + '\n'), bytes]));
    return {sha: sha(bytes), frames};
  }
  return {step, save};
}

async function unpack(file, out, legacy) {
  const bytes = readFileSync(file);
  const rec = JSON.parse(bytes);
  if (!rec.complete || rec.meta.format !== '3v3') throw Error('Expected a complete 3v3 replay');
  const gameplay = rec.meta.versions['./js/gameplay.js'];
  const old = gameplay !== botAssets.versions['./js/gameplay.js'];
  const verify = old && legacy ? (await import(pathToFileURL(resolve(legacy)))).verifyReplay : verifyReplay;
  const verification = await verify(rec);
  const traj = trajectory(rec.final.liveTicks);
  for (const row of rec.ticks) if (row.kind === 'step') {
    traj.step(row.physicalEvents, row.after.players.map(values =>
      Object.fromEntries(rec.playerFields.map((k, i) => [k, values[i]]))));
  }
  const meta = {source: basename(file), replaySha: sha(bytes), tags: rec.meta.botTags,
    sources: rec.ticks[0].sources, seed: rec.meta.seed, gameplay, verification};
  traj.save(join(out, basename(file, '.json') + '.bin'), meta);
  console.log(meta.source, meta.tags, verification);
}

async function simulate({seed, tags, seconds, out, weights, formation}) {
  const options = {seed, botTags: tags, defenderRole: formation === 'standard' ? null : 'bot'};
  let variant;
  if (tags.includes('F1')) {
    const { makeTestFactory } = await import('../../../prototype/js/freestyle/factory.mjs');
    const bytes = readFileSync(weights);
    variant = sha(bytes);
    options.controllerFactory = makeTestFactory(tags, false, seed, botAssets, JSON.parse(bytes));
  }
  const match = createMatch('3v3', false, seconds, undefined, options);
  const traj = trajectory(seconds * 60);
  while (match.phase !== 'finished') {
    const live = match.phase === 'playing';
    match.step();
    if (live) traj.step(match.arena.lastStepEvents, match.arena.players);
  }
  return traj.save(join(out, tags.join('-') + '-' + seed + '.bin'), {
    tags, seed, formation, sources: match.botSources(), score: match.score, variant,
    base: botAssets.manifest.modelSha, gameplay: botAssets.versions['./js/gameplay.js']
  });
}

async function run() {
  const {values: opts, positionals} = parseArgs({allowPositionals: true, options: {
    recordings: {type: 'boolean'}, legacy: {type: 'string'},
    out: {type: 'string'}, pairs: {type: 'string', default:'H1-H1'},
    seed: {type:'string', default:'8211001'}, count: {type:'string', default:'8'},
    seconds: {type:'string', default:'120'}, workers: {type:'string', default:'4'},
    weights: {type:'string', default:'prototype/js/freestyle/weights.json'},
    formation: {type:'string', default:'defender'}
  }});
  const out = resolve(opts.out ?? join(data, opts.recordings ? 'manual' : 'dev'));
  mkdirSync(out, {recursive: true});
  if (opts.recordings) {
    for (const file of positionals.length ? positionals : defaultFiles) await unpack(file, out, opts.legacy);
    return;
  }
  const jobs = [];
  for (const pair of opts.pairs.split(',')) {
    const tags = pair.split('-');
    if (tags.length !== 2 || tags.some(t => !['H1', 'hard', 'easy', 'F1'].includes(t)))
      throw Error('Bad pairing ' + pair);
    for (let n = 0; n < Number(opts.count); n++) {
      jobs.push({seed: Number(opts.seed) + n, tags, seconds: Number(opts.seconds),
        out, weights: resolve(opts.weights), formation: opts.formation});
    }
  }
  const rows = await parallel(jobs, import.meta.url, Number(opts.workers));
  console.log(out, rows.length, 'matches,', rows.reduce((a,b) => a+b.frames,0), 'live frames');
}

if (!isMainThread) worker(simulate);
else if (import.meta.url === pathToFileURL(process.argv[1]).href) await run();
