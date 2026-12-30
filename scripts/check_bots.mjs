import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { BOT_TIERS, buildReplayPolicyMeta, load3v3Assets, make3v3Factory, resolveBotTag } from '../prototype/js/bots_3v3.mjs';
import { makeH1Controller } from '../prototype/js/h1_controller.js';
import { botAssets, readBotFile } from '../prototype/js/node_bots.mjs';
import { createMatch } from '../prototype/js/match.js';
import { CARRY } from '../prototype/js/gameplay.js';
import { createDefaultProfile, loadProfile } from '../prototype/js/profile.js';
import { createReplayRecorder, sealReplay } from '../prototype/js/replay_record.js';
import { verifyReplay } from '../prototype/js/replay_verify.js';

const seed = 1234567;
const input = Object.freeze({ x: 1, y: -1, shift: true, quick: true, charging: false });

test('only the three available levels can be selected or run', () => {
  assert.deepEqual(BOT_TIERS, ['easy', 'H1', 'hard']);
  assert.deepEqual(botAssets.available, { easy: true, H1: true, hard: true });
  for (const tag of BOT_TIERS) assert.equal(resolveBotTag(tag, botAssets), tag);
  for (const tag of ['stock', 'bogus', null]) {
    assert.equal(resolveBotTag(tag, botAssets), 'H1');
    assert.throws(() => make3v3Factory(['H1', tag], false, seed, botAssets), /Invalid/);
  }
  assert.throws(() => resolveBotTag('H1', null), /unavailable/);
  const settings = createDefaultProfile().settings;
  assert.equal(settings.h1Blue, 'H1');
  assert.equal(settings.h1Red, 'H1');
  assert.equal(settings.recordReplayLocal, false);
});

test('migrating a retired level leaves the other team and profile intact', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const before = { name: 'Пилот', pts: 1650, settings: { h1Blue: 'stock', h1Red: 'hard' } };
  let saved = JSON.stringify(before);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: () => saved, setItem: (_, value) => { saved = value; } }
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  });
  assert.equal(loadProfile().settings.h1Blue, 'H1');
  assert.deepEqual(JSON.parse(saved), { ...before, settings: { h1Blue: 'H1', h1Red: 'hard' } });
});

test('missing or altered weights cannot activate another controller', async t => {
  t.mock.method(console, 'warn', () => {});
  const cases = [
    ['easy', './js/easy/weights.json', 'missing', 'H1'],
    ['H1', './js/freestyle/weights_medium.json', 'altered', 'easy'],
    ['hard', './js/freestyle/weights.json', 'altered', 'H1']
  ];
  for (const [tier, path, mode, fallback] of cases) {
    const assets = await load3v3Assets(async file => {
      if (file !== path) return readBotFile(file);
      if (mode === 'missing') throw Error('missing');
      return Buffer.concat([await readBotFile(file), Buffer.from(' ')]);
    });
    assert.equal(assets.available[tier], false);
    for (const other of BOT_TIERS) if (other !== tier) assert.equal(assets.available[other], true);
    assert.equal(resolveBotTag(tier, assets), fallback);
    assert.throws(() => make3v3Factory([tier, fallback], true, seed, assets), /not loaded/);
  }
  await assert.rejects(load3v3Assets(file =>
    file.endsWith('H1.json') ? new Uint8Array() : readBotFile(file)), /mismatch/);
});

for (const size of [1, 2, 3]) {
  const format = size + 'v' + size;
  test(format + ' runs all nine pairings at 20 Hz with and without a human', () => {
    for (const blue of BOT_TIERS) for (const red of BOT_TIERS) for (const human of [false, true]) {
      const tags = [blue, red];
      const stats = [];
      const match = createMatch(format, human, 2, Math.random, { seed, botTags: tags, botStats: stats });
      const expected = [...Array(size).fill(blue), ...Array(size).fill(red)];
      if (human) expected[0] = 'human';
      assert.deepEqual(match.botSources(), expected);
      const arena = match.arena;
      const step = arena.step;
      let previous;
      arena.step = commands => {
        assert.equal(commands.length, 2 * size);
        for (const [i, command] of commands.entries()) {
          if (human && i === 0) {
            assert.equal(command, input);
            continue;
          }
          assert.ok([-1, 0, 1].includes(command.x) && [-1, 0, 1].includes(command.y));
          if (arena.tick % 3) {
            assert.equal(command.x, previous[i].x);
            assert.equal(command.y, previous[i].y);
            assert.equal(command.shift, previous[i].shift);
            assert.equal(command.action, undefined);
          }
        }
        previous = commands;
        return step(commands);
      };
      for (let tick = 0; tick < 300; tick++) match.step(input);
      assert.equal(match.phase, 'finished');
      assert.equal(stats.length, 1);
      const [round] = stats;
      assert.equal(round.ticks, 120);
      assert.equal(round.humanPass, human ? 120 : 0);
      assert.equal(round.learnedCommands, 120 * (size * 2 - Number(human)));
      assert.equal(round.decisions, 40 * (human && size === 1 ? 1 : 2));
    }
  });
}

test('3v3 preserves the original 180-tick command sequence for each trained policy', () => {
  // The commands depend on the ball carrier's speed. Each snapshot uses
  // a clean stock checkout, standard formation, seed 1234567 and no F1.
  const expected = {
    0.108: { // 766920a
      easy: '6e1e87e306baeeec9618d4110f86aacd282fd728cddbc63de10298c7bb0aeba9',
      H1: '164a9bfc0a9840e1b999ab6388c8bf51ab81e7aad591f1ba6d65a8026036e2b5',
      hard: 'f0c99560ea71ec64b6635afef8b30c2c75c1a43602f30c59a7a11daaf4b61a08'
    },
    0.10214: { // easy V3 + F1 Medium (v7_plus) + F1 Max (gen_54)
      easy: '18cb1f5747ac57da6242647b3ef243b2d97f46a431506bb90685bc57fd7156f2',
      H1: '8fc8239b771bc3e2e08a4f05056a7a6f2a1deb4ee97b455d3796a625b10febd8',
      hard: 'bcc57c20bd4caf995df15aa7658e6078985bba008277bfea411268e5e74904b0'
    }
  }[CARRY.run];
  assert.ok(expected, 'Missing command snapshot for carry speed ' + CARRY.run);
  for (const tier of BOT_TIERS) {
    const match = createMatch('3v3', false, 3, Math.random, { seed, botTags: [tier, tier] });
    const hash = createHash('sha256');
    const step = match.arena.step;
    match.arena.step = commands => {
      hash.update(JSON.stringify(commands));
      return step(commands);
    };
    for (let tick = 0; tick < 360; tick++) match.step();
    assert.equal(hash.digest('hex'), expected[tier], tier);
  }
});

test('duel reaction delay affects movement changes only, never human input or kicks', () => {
  for (const [tier, delay] of [['easy', 3], ['H1', 1], ['hard', 0]]) {
    const { players, ball } = createMatch('1v1', true).arena;
    players[1].x = ball.x + 50;
    const arena = { players, ball, tick: 0 };
    const control = makeH1Controller({
      tags: ['H1', tier], human: true, seed,
      policy: (_, side) => {
        assert.equal(side, 1);
        const move = arena.tick === 0 ? [1, 0] : [3, 1];
        return Object.freeze([...move, Number(arena.tick === 3), 0, 0, 0, 0, 0, 0]);
      }
    });
    for (; arena.tick < 18; arena.tick++) {
      const [human, bot] = control(arena, input);
      const turned = arena.tick >= (1 + delay) * 3;
      assert.equal(human, input);
      assert.equal(Math.abs(bot.x), turned ? 0 : 1);
      assert.equal(bot.y, turned ? 1 : 0);
      assert.equal(bot.shift, turned);
      assert.equal(bot.action, arena.tick === 3 ? 'quick' : undefined);
    }
  }
});

function checkBallInPlay(match, input) {
  let still = 0, longest = 0, kicks = 0;
  for (let i = 0; i < 3000 && match.phase !== 'finished'; i++) {
    const live = match.phase === 'playing';
    match.step(input);
    if (!live) continue;
    const { ball, lastStepEvents } = match.arena;
    still = ball.speed < 5 ? still + 1 : 0;
    longest = Math.max(longest, still);
    kicks += lastStepEvents.kicks.length;
  }
  assert.equal(match.phase, 'finished');
  assert.ok(kicks > 0);
  assert.ok(longest < 5 * 60, match.botSources() + ' stalled for ' + longest + ' ticks');
}

test('the duel opponent takes possession when the human stays out of play', () => {
  for (const tier of BOT_TIERS) {
    const match = createMatch('1v1', true, 20, Math.random, { seed: 777, botTags: ['H1', tier] });
    checkBallInPlay(match, { y: -1, shift: true });
  }
});

test('3v3 teams return to an abandoned ball without a forced kick', () => {
  // Both H1 teams used to ignore the ball from 9.17 s until the end of the game.
  const match = createMatch('3v3', false, 20, Math.random, { seed: 63003231, botTags: ['H1', 'H1'] });
  checkBallInPlay(match, {});
});

test('recorded commands match the selected sides and replay exactly', async () => {
  for (const [format, tags] of [['solo', []], ['1v1', ['H1', 'easy']], ['2v2', ['hard', 'H1']], ['3v3', ['easy', 'hard']]]) {
    const policy = buildReplayPolicyMeta(tags, botAssets);
    const recorder = createReplayRecorder({ seed, format, human: true, botTags: tags, policy });
    const match = createMatch(format, true, 5, Math.random, { seed, botTags: tags, recorder });
    for (let i = 0; i < 1500 && match.phase !== 'finished'; i++) match.step(input);
    const replay = await sealReplay(recorder.finish(match));
    assert.equal(replay.complete, true);
    if (format === 'solo') assert.equal(replay.meta.policy, null);
    else assert.deepEqual(replay.meta.policy.botTags, tags);
    const sources = match.botSources();
    for (const tick of replay.ticks) {
      assert.deepEqual(tick.sources, sources);
      assert.deepEqual(tick.commands[0], input);
    }
    const result = await verifyReplay(replay);
    assert.equal(result.verified, true);
    assert.equal(result.activeTicks, 300);
  }
});
