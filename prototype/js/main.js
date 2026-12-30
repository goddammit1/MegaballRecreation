import { createMatch } from './match.js';
import { DT, physics } from './arena.js';
import { GameRenderer } from './renderer.js';
import { displayBall } from './gameplay.js';
import { recordMatchResult, saveProfile } from './profile.js';
import { BOT_LABELS, BOT_TIERS } from './bot_tiers.js';
import { load3v3Assets, resolveBotTag, buildReplayPolicyMeta } from './bots_3v3.mjs';
import { createReplayRecorder, downloadReplay } from './replay_record.js';
import { initRatingValueProvider } from './rating/index.js';
import { createUI } from './ui.js';

const canvas = document.getElementById('game-canvas');
const showcase = document.getElementById('showcase-canvas');

let appState = 'menu'; // 'menu' | 'role_select' | 'playing' | 'paused' | 'finished'
let activeMatchConfig = null;
let match = null;
let ui = null;
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const qa = query.get('automation') === '1';
const qaSeed = qa ? Number(query.get('seed')) : 0;
const archivedReplays = new WeakSet();
let assets = null;
let gameStats = [];
let replayQueue = [];
let exporting = false;

const [loadedAssets] = await Promise.all([
  load3v3Assets().catch(error => {
    console.error('Bot models unavailable:', error);
    return null;
  }),
  initRatingValueProvider()
]);
assets = loadedAssets;

function recorderStatus() {
  const count = replayQueue.length;
  $('h1-record-status').textContent = exporting ? 'Подготавливаем файл…'
    : count ? 'Нескачанных записей в этой вкладке: ' + count : '';
  for (const id of ['h1-export-menu', 'h1-export-post']) {
    $(id).disabled = exporting || !count;
    $(id).classList.toggle('hidden', !count);
  }
  $('h1-export-pause').disabled = exporting || !match?.recorder;
  $('h1-export-pause').classList.toggle('hidden', !match?.recorder);
  $('h1-record-hint').classList.toggle('hidden', !$('h1-record').checked && !count);
}

function archiveMatch(reason) {
  if (!match?.recorder) return;
  const replay = match.recorder.finish(match, reason);
  if (!archivedReplays.has(replay)) {
    archivedReplays.add(replay);
    replayQueue.push(replay);
  }
  recorderStatus();
}

async function exportLocal(paused) {
  if (exporting) return;
  const item = paused ? match?.recorder?.snapshot(match) : replayQueue.at(-1);
  if (!item) return;
  exporting = true;
  recorderStatus();
  try {
    await downloadReplay(item);
    if (!paused) replayQueue = replayQueue.filter(replay => replay !== item);
  } catch (error) {
    alert('Не удалось скачать запись. Она остаётся в этой вкладке. ' + error);
  } finally {
    exporting = false;
    recorderStatus();
  }
}

function sessionPrefs() {
  const settings = ui.profile.settings;
  for (const [id, key] of [['h1-blue', 'h1Blue'], ['h1-red', 'h1Red']]) {
    const select = $(id);
    for (const tag of BOT_TIERS) {
      const option = new Option(BOT_LABELS[tag], tag);
      option.disabled = !assets?.available[tag];
      select.add(option);
    }
    select.disabled = !assets;
    select.value = assets ? resolveBotTag(settings[key], assets) : settings[key];
    select.addEventListener('change', () => {
      settings[key] = select.value;
      saveProfile(ui.profile);
    });
  }
  const missing = BOT_TIERS.filter(tag => !assets?.available[tag]);
  const unavailable = missing.map(tag => '«' + BOT_LABELS[tag] + '»').join(', ');
  const changed = missing.includes(settings.h1Blue) || missing.includes(settings.h1Red);
  $('h1-status').textContent = !assets
    ? 'Боты не загрузились. Проверьте файлы моделей и обновите страницу. Доступна тренировка.'
    : missing.length ? 'Недоступно: ' + unavailable + '.' + (changed ? ' Временно выбран средний уровень.' : '') : '';
  $('h1-record').checked = settings.recordReplayLocal;
  $('h1-record').addEventListener('change', () => {
    settings.recordReplayLocal = $('h1-record').checked;
    saveProfile(ui.profile);
    recorderStatus();
  });
  for (const id of ['h1-export-menu', 'h1-export-post', 'h1-export-pause']) {
    $(id).addEventListener('click', () => exportLocal(id === 'h1-export-pause'));
  }
  recorderStatus();
}

const pressedKeys = new Set();
const movementKeys = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'KeyA', 'KeyD', 'KeyW', 'KeyS', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyE', 'KeyR'
]);
let pendingQuick = false;
let pendingRelease = false;
let lastFrameTime = performance.now();
let elapsed = 0;
let frame = null;

function clearInput() {
  pressedKeys.clear();
  pendingQuick = false;
  pendingRelease = false;
  lastFrameTime = performance.now();
}

function setAppState(nextState) {
  if (match?.recorder && nextState !== appState) {
    if (nextState === 'paused') match.recorder.mark('pause', match);
    if (appState === 'paused' && nextState === 'playing') match.recorder.mark('resume', match);
  }

  appState = nextState;
  ui.setScreen(nextState);
  if (nextState !== 'playing') {
    clearInput();
  }
  if (nextState !== 'playing' && frame !== null) {
    cancelAnimationFrame(frame);
    frame = null;
  }
  render();
}

function startActiveMatch(cfg) {
  archiveMatch('restart');
  clearInput();
  elapsed = 0;
  activeMatchConfig = cfg;
  const prefs = ui.profile.settings;
  const tags = cfg.format === 'solo' ? [] : [prefs.h1Blue, prefs.h1Red].map(tag => resolveBotTag(tag, assets));
  const seed = Number.isSafeInteger(qaSeed) && qaSeed > 0 && qaSeed <= 0xffffffff
    ? qaSeed : crypto.getRandomValues(new Uint32Array(1))[0] || 1;
  gameStats = [];
  const recorder = prefs.recordReplayLocal ? createReplayRecorder({
    source: qa ? 'synthetic' : cfg.human ? 'manual' : 'spectator',
    format: cfg.format,
    human: cfg.human,
    seconds: cfg.seconds,
    ranked: !!cfg.ranked,
    goldenGoal: cfg.goldenGoal,
    defenderRole: cfg.defenderRole ?? null,
    seed,
    rng: { name: 'xorshift32', controllerKickoffSeed: 'seed + 101 * kickoffOrdinal (1-based)' },
    botTags: tags,
    preventDoubleKick: true,
    versions: assets?.versions ?? null,
    policy: buildReplayPolicyMeta(tags, assets),
    physicsHz: 60
  }) : null;
  match = createMatch(cfg.format, cfg.human, cfg.seconds, Math.random, {
    ranked: cfg.ranked,
    goldenGoal: cfg.goldenGoal,
    defenderRole: cfg.defenderRole,
    humanName: cfg.humanName,
    humanPresetId: cfg.humanPresetId,
    humanClubTag: cfg.humanClubTag,
    recorder,
    botTags: tags,
    botAssets: assets,
    botStats: gameStats,
    seed
  });

  const labels = tags.map(tag => BOT_LABELS[tag]);
  if (cfg.format === '1v1' && cfg.human) labels[0] = 'Вы';
  const badge = $('h1-match-badge');
  badge.textContent = labels.length ? '' : 'Соло';
  for (const [i, label] of labels.entries()) {
    const team = document.createElement('span');
    team.title = (i ? 'Красные' : 'Синие') + ' — ' + label;
    team.textContent = label;
    badge.append(team);
  }
  if (recorder) badge.append('REC');
  badge.classList.toggle('h1-recording', !!recorder);
  recorderStatus();

  renderer.updateMatch(match, match.arena.ball);
  setAppState('playing');
  canvas.focus();
  wake();
}

function returnToMenu() {
  archiveMatch('menu');
  clearInput();
  activeMatchConfig = null;
  match = null;
  setAppState('menu');
}

function handleMatchFinished() {
  archiveMatch('finish');
  setAppState('finished');
  const summary = match.getSummary();
  const ptsResult = recordMatchResult(ui.profile, match, summary, Boolean(activeMatchConfig?.isCustom));
  ui.showPostMatch(match, summary, ptsResult);
  render();
}

ui = createUI({
  botsAvailable: !!assets,
  onSetScreen: (state) => setAppState(state),
  onStartMatch: (cfg) => startActiveMatch(cfg),
  onPause: () => {
    if (appState === 'playing') setAppState('paused');
  },
  onResume: () => {
    if (appState === 'paused') {
      setAppState('playing');
      canvas.focus();
      wake();
    }
  },
  onRestart: () => {
    if (activeMatchConfig) {
      startActiveMatch(activeMatchConfig);
    }
  },
  onReturnMenu: () => returnToMenu()
});

const renderer = new GameRenderer(canvas, ui.profile.theme, render);
sessionPrefs();

function wake() {
  if (frame !== null || appState !== 'playing') return;
  lastFrameTime = performance.now();
  frame = requestAnimationFrame(animate);
}

function render() {
  if (!renderer) return;
  if (appState === 'menu' || !match) {
    const hero = showcase.getBoundingClientRect();
    renderer.renderMenuStage(hero.left + hero.width / 2, hero.top + hero.height * 0.47);
    return;
  }
  const players = match.arena.players.map(p => ({ ...p, kickRing: null, strikeFlash: null }));
  renderer.render({
    players,
    elapsed,
    match,
    time: match.arena.tick * DT,
    hideHud: appState === 'role_select',
    hideFinishedBanner: appState === 'finished'
  });
}

function isPressed(primary, alternate) {
  return pressedKeys.has(primary) || pressedKeys.has(alternate);
}

function animate(now) {
  if (appState === 'paused') {
    frame = null;
    return;
  }
  const dt = Math.max(0, Math.min(0.1, (now - lastFrameTime) / 1000));
  elapsed += dt;
  lastFrameTime = now;

  if (appState === 'menu') {
    render();
    frame = null;
    return;
  }

  if (appState === 'playing') {
    const x = Number(isPressed('ArrowRight', 'KeyD')) - Number(isPressed('ArrowLeft', 'KeyA'));
    const y = Number(isPressed('ArrowDown', 'KeyS')) - Number(isPressed('ArrowUp', 'KeyW'));
    while (elapsed >= DT) {
      const arena = match.arena;
      const previous = { x: arena.ball.x, y: arena.ball.y, tick: arena.tick };
      const quick = pendingQuick;
      const release = pendingRelease;
      pendingQuick = false;
      pendingRelease = false;
      match.step({
        x,
        y,
        shift: isPressed('ShiftLeft', 'ShiftRight'),
        charging: pressedKeys.has('KeyE'),
        quick,
        release
      });
      const shownBall = displayBall(previous, match, DT, physics.DAMPING);
      renderer.updateMatch(match, shownBall, DT);
      elapsed -= DT;
      if (match.phase === 'finished') {
        frame = null;
        handleMatchFinished();
        return;
      }
    }
    render();
    frame = requestAnimationFrame(animate);
    return;
  }

  render();
  frame = null;
}

window.addEventListener('keydown', (event) => {
  if (event.code === 'Escape') {
    if (appState === 'menu') {
      if (ui.handleEscape()) {
        event.preventDefault();
      }
      return;
    }
    if (appState === 'playing') {
      event.preventDefault();
      setAppState('paused');
    } else if (appState === 'paused') {
      event.preventDefault();
      setAppState('playing');
      canvas.focus();
      wake();
    }
    return;
  }

  if (appState === 'menu') {
    if (event.code === 'Enter' && !event.altKey && !event.ctrlKey && !event.metaKey &&
        !event.target.matches?.('input, select, textarea, button, [contenteditable]')) {
      if (ui.openChatOnEnter()) {
        event.preventDefault();
      }
    }
    return;
  }

  if (appState !== 'playing') return;
  if (!movementKeys.has(event.code) || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.matches?.('input, select, textarea, button, [contenteditable]')) return;
  event.preventDefault();
  if (event.repeat || pressedKeys.has(event.code)) return;
  if (event.code === 'KeyR') {
    if (activeMatchConfig) startActiveMatch(activeMatchConfig);
    return;
  }
  pressedKeys.add(event.code);
  wake();
  if (event.code === 'Space') pendingQuick = true;
});

window.addEventListener('keyup', (event) => {
  if (!pressedKeys.delete(event.code)) return;
  if (appState === 'playing' && event.code === 'KeyE') {
    pendingRelease = true;
    wake();
  }
});

window.addEventListener('blur', () => {
  match?.recorder?.mark('blur', match);
  clearInput();
});
document.addEventListener('visibilitychange', () => {
  match?.recorder?.mark('visibility', match, { hidden: document.hidden });
  clearInput();
});
window.addEventListener('beforeunload', event => {
  if (replayQueue.length || (match?.recorder && !match.recorder.record.final)) {
    event.preventDefault();
    event.returnValue = '';
  }
});
if (qa) {
  window.megaballMainQA = () => ({
    appState, activeMatchConfig, match, gameStats, replayCount: replayQueue.length,
    recording: !!match?.recorder, assetsReady: !!assets, availableBots: assets?.available ?? null,
    pressedKeys: [...pressedKeys]
  });
}

// Opening chat moves the badge without resizing the game viewport.
const layoutObserver = new ResizeObserver(render);
layoutObserver.observe(canvas.parentElement);
layoutObserver.observe(document.querySelector('.center-stage'));
render();
