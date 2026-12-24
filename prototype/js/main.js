import { createMatch } from './match.js';
import { DT, physics } from './arena.js';
import { PLAYER_MOVEMENT } from './config.js';
import { GameRenderer } from './renderer.js';
import { displayBall, MOVEMENT_PRESETS } from './gameplay.js';
import { recordMatchResult } from './profile.js';
import { createUI } from './ui.js';

const canvas = document.getElementById('game-canvas');
const showcase = document.getElementById('showcase-canvas');

let appState = 'menu'; // 'menu' | 'role_select' | 'playing' | 'paused' | 'finished'
let activeMatchConfig = null;
let match = null;
let shownBall = null;
let ui = null;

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

function applyMovementPreset(presetKey) {
  const preset = MOVEMENT_PRESETS[presetKey] ?? MOVEMENT_PRESETS.new;
  PLAYER_MOVEMENT.turnResponseRate = preset.turnResponseRate;
  PLAYER_MOVEMENT.reverseResponseRate = preset.reverseResponseRate;
}

function clearInput() {
  pressedKeys.clear();
  pendingQuick = false;
  pendingRelease = false;
  lastFrameTime = performance.now();
  elapsed = 0;
}

function setAppState(nextState) {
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
  clearInput();
  activeMatchConfig = cfg;
  applyMovementPreset(cfg.movementPreset);
  match = createMatch(cfg.format, cfg.human, cfg.seconds, Math.random, {
    contact: cfg.contact,
    preventDoubleKick: cfg.preventDoubleKick,
    ranked: cfg.ranked,
    goldenGoal: cfg.goldenGoal,
    defenderRole: cfg.defenderRole,
    humanName: cfg.humanName,
    humanPresetId: cfg.humanPresetId,
    humanClubTag: cfg.humanClubTag
  });
  shownBall = match.arena.ball;
  renderer.updateCamera(match.arena);
  setAppState('playing');
  canvas.focus();
  wake();
}

function returnToMenu() {
  clearInput();
  activeMatchConfig = null;
  match = null;
  shownBall = null;
  setAppState('menu');
}

function handleMatchFinished() {
  setAppState('finished');
  const summary = match.getSummary();
  const ptsResult = recordMatchResult(ui.profile, match, summary, Boolean(activeMatchConfig?.isCustom));
  ui.showPostMatch(match, summary, ptsResult);
  render();
}

ui = createUI({
  onSetScreen: (state) => setAppState(state),
  onStartMatch: (cfg) => startActiveMatch(cfg),
  onPhysicsChange: () => {
    const opts = ui.getPhysicsOptions();
    applyMovementPreset(opts.movementPreset);
    if (activeMatchConfig && (appState === 'playing' || appState === 'paused')) {
      startActiveMatch({ ...activeMatchConfig, ...opts });
    }
  },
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
      startActiveMatch({ ...activeMatchConfig, ...ui.getPhysicsOptions() });
    }
  },
  onReturnMenu: () => returnToMenu()
});

const renderer = new GameRenderer(canvas, ui.profile.theme, render);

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
    ball: shownBall || match.arena.ball,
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
      shownBall = displayBall(previous, match, DT, physics.DAMPING);
      renderer.updateCamera({ players: match.arena.players, ball: shownBall }, DT, match.phase);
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
    if (ui.isDevDrawerOpen()) {
      ui.toggleDevDrawer(false);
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
    if (activeMatchConfig) startActiveMatch({ ...activeMatchConfig, ...ui.getPhysicsOptions() });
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

window.addEventListener('blur', clearInput);
document.addEventListener('visibilitychange', clearInput);

// Opening chat moves the badge without resizing the game viewport.
const layoutObserver = new ResizeObserver(render);
layoutObserver.observe(canvas.parentElement);
layoutObserver.observe(document.querySelector('.center-stage'));
render();
