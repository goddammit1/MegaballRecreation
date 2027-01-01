import assert from 'node:assert/strict';
import { loadProfile, saveSkin } from '../prototype/js/profile.js';
import { GameRenderer, setLocalPlayerSkin } from '../prototype/js/renderer.js';
import { normalizeSkin, SKIN_TEMPLATES } from '../prototype/js/skin-art.js';

const key = 'megaball_profile_v1';
const settings = { h1Blue: 'hard', h1Red: 'easy', recordReplayLocal: true };
const legacy = { name: 'Keeper', presetId: 'buffon', pts: 1450, stats: { '2v2': { goals: 8 } }, settings };
const storage = new Map([[key, JSON.stringify(legacy)]]);
let writes = 0;
let full = false;
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: k => storage.get(k) ?? null,
    setItem(k, value) {
      if (full) throw new Error('Quota exceeded');
      storage.set(k, value);
      writes++;
    }
  }
});

const profile = loadProfile();
assert.equal(profile.presetId, 'buffon');
assert.equal(profile.stats['2v2'].goals, 8);
assert.equal(profile.skin, null);
assert.deepEqual(profile.savedSkins, []);
assert.equal(writes, 0);

storage.set(key, JSON.stringify({ ...legacy, skin: { template: 'unknown' }, savedSkins: [null, {}] }));
assert.deepEqual(loadProfile(), profile);
const malformed = {
  template: 'bolt', primary: 'red', secondary: '#123', outline: 'bad', outlineWidth: '4',
  layers: [null, { shape: 'unknown' }, { shape: 'line', color: 'invalid', size: 400, x: -101, y: 101, rotation: 360 }]
};
storage.set(key, JSON.stringify({ ...legacy, skin: malformed }));
const { primary, secondary } = SKIN_TEMPLATES.find(t => t.id === 'bolt');
assert.deepEqual(loadProfile().skin, {
  template: 'bolt', primary, secondary, outline: '#142447', outlineWidth: 3, outlineStyle: 'solid',
  layers: [{ shape: 'line', color: secondary, size: 200, x: -100, y: 100, rotation: 180 }]
});
assert.equal(normalizeSkin({ template: 'solid', outlineWidth: 0 }).outlineWidth, 1);
assert.equal(normalizeSkin({ template: 'solid', outlineStyle: 'unknown' }).outlineStyle, 'solid');

const draft = {
  template: 'star', outline: '#abcdef', outlineWidth: 9, team: 'red', aura: 'glow',
  layers: Array.from({ length: 7 }, (_, x) => ({ shape: 'circle', x }))
};
assert.equal(saveSkin(profile, draft), true);
assert.equal(writes, 1);
assert.deepEqual([...storage.keys()], [key]);
draft.layers[0].x = 75;
assert.deepEqual(profile.skin.layers.map(l => l.x), [0, 1, 2, 3, 4, 5]);
assert.equal(profile.skin.outline, '#ABCDEF');
assert.equal(profile.skin.outlineWidth, 5);
assert.equal('team' in profile.skin || 'aura' in profile.skin, false);
assert.deepEqual(JSON.parse(storage.get(key)), profile);
assert.deepEqual(loadProfile(), profile);
for (const [key, value] of Object.entries(settings)) {
  assert.equal(loadProfile().settings[key], value);
}
assert.equal(saveSkin(profile, { ...profile.skin, outline: '#abcdef' }), true);
assert.equal(profile.savedSkins.length, 1);
for (const outlineStyle of ['solid', 'double', 'stitches', 'diamonds', 'wave', 'teeth']) {
  assert.equal(saveSkin(profile, { ...profile.skin, outlineStyle }), true);
  assert.equal(loadProfile().skin.outlineStyle, outlineStyle);
  assert.equal(loadProfile().savedSkins[0].outlineStyle, outlineStyle);
}

// Reusing a design moves it to the front without consuming another slot.
for (const template of ['solid', 'sash', 'checks', 'solid']) {
  assert.equal(saveSkin(profile, { template }), true);
}
assert.deepEqual(loadProfile().savedSkins.map(s => s.template), ['solid', 'checks', 'sash']);
const history = structuredClone(profile.savedSkins);
assert.equal(saveSkin(profile, null), true);
assert.equal(loadProfile().skin, null);
assert.deepEqual(loadProfile().savedSkins, history);

assert.equal(saveSkin(profile, history[1]), true);
const before = structuredClone(profile);
full = true;
assert.equal(saveSkin(profile, draft), false);
assert.deepEqual(profile, before);
assert.deepEqual(loadProfile(), before);

// Capture what reaches the player painter without requiring a browser in CI.
const noop = () => {};
const ctx = { save: noop, restore: noop, scale: noop, translate: noop, fillRect: noop };
const canvas = { getContext: () => ctx };
const renderer = new GameRenderer(canvas, 'jungle');
renderer._drawPitch = renderer._drawGoals = renderer._drawPlayerTrail = renderer._drawBall = noop;
const players = [Object.freeze({ team: 'blue' }), Object.freeze({ team: 'red' })];
function painted(human) {
  const shown = [];
  renderer._drawPlayer = (ctx, player) => shown.push(player.skin);
  renderer.render({ players, match: { human }, hideHud: true });
  return shown;
}

setLocalPlayerSkin(canvas, profile.skin);
assert.deepEqual(painted(true), [profile.skin, undefined]);
assert.deepEqual(painted(false), [undefined, undefined]);
players.reverse();
assert.deepEqual(painted(true), [profile.skin, undefined]);
assert.ok(players.every(player => !('skin' in player)));
setLocalPlayerSkin(canvas, null);
assert.deepEqual(painted(true), [undefined, undefined]);

console.log('Skin profile and player rendering checks passed.');
