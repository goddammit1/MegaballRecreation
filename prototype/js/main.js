import { FIELD, PLAYER_MOVEMENT, PLAYER_RADIUS } from './config.js';
import { createArena, DT } from './arena.js';
import { GameRenderer } from './renderer.js';

const { width, height } = FIELD;

function player(team, name, presetId, x, y, {
  runSpeed = PLAYER_MOVEMENT.runSpeed,
  sprintSpeed = PLAYER_MOVEMENT.sprintSpeed
} = {}) {
  return {
    team,
    name,
    presetId,
    x: width * x,
    y: height * y,
    r: PLAYER_RADIUS,
    runSpeed,
    sprintSpeed,
    vx: 0,
    vy: 0,
    sprintTrail: [],
    facingX: team === 'blue' ? 1 : -1,
    facingY: 0
  };
}

const formations = {
  '1v1': () => [
    player('blue', 'Игрок 1', 'buffon', 0.30, 0.5),
    player('red', 'Бот / Игрок 2', 'dida', 0.70, 0.5)
  ],
  '3v3': () => [
    player('blue', 'Offender', 'kerzhakov', 0.435, 0.50),
    player('blue', 'deepexsense', 'buffon', 0.365, 0.625),
    player('blue', 'ingannamorte', 'dida', 0.365, 0.375, { runSpeed: 0.102 }),
    player('red', 'Akashi', 'kerzhakov', 0.565, 0.50),
    player('red', 'Хенаро', 'buffon', 0.635, 0.375),
    player('red', 'Strдж', 'buffon', 0.635, 0.625)
  ]
};

const canvas = document.getElementById('game-canvas');
const theme = document.getElementById('theme');
const formation = document.getElementById('formation');
let arena = createArena(formations[formation.value]());
const renderer = new GameRenderer(canvas, theme.value, render);
renderer.updateCamera(arena);
const pressedKeys = new Set();
const movementKeys = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'KeyA', 'KeyD', 'KeyW', 'KeyS', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyE', 'KeyR'
]);
const actions = [];
let lastFrameTime = performance.now();
let elapsed = 0;
let frame = null;

function wake() {
  if (frame !== null) return;
  lastFrameTime = performance.now();
  frame = requestAnimationFrame(animate);
}

function render() {
  renderer.render({ players: arena.players, ball: arena.ball, time: lastFrameTime / 1000 });
}

function isPressed(primary, alternate) {
  return pressedKeys.has(primary) || pressedKeys.has(alternate);
}

function animate(now) {
  const dt = Math.max(0, Math.min(0.1, (now - lastFrameTime) / 1000));
  elapsed += dt;
  lastFrameTime = now;
  const x = Number(isPressed('ArrowRight', 'KeyD')) - Number(isPressed('ArrowLeft', 'KeyA'));
  const y = Number(isPressed('ArrowDown', 'KeyS')) - Number(isPressed('ArrowUp', 'KeyW'));
  while (elapsed >= DT) {
    arena.step({
      x, y,
      shift: isPressed('ShiftLeft', 'ShiftRight'),
      charging: pressedKeys.has('KeyE'),
      action: actions.shift()
    });
    elapsed -= DT;
  }
  const panning = renderer.updateCamera(arena, dt);
  render();
  frame = null;
  if (panning || x || y || actions.length || pressedKeys.has('KeyE') || arena.moving()) {
    frame = requestAnimationFrame(animate);
  }
}

function clearInput() {
  pressedKeys.clear();
  actions.length = 0;
  lastFrameTime = performance.now();
  elapsed = 0;
}

function reset() {
  clearInput();
  arena = createArena(formations[formation.value]());
  renderer.updateCamera(arena);
  canvas.focus();
  render();
}

window.addEventListener('keydown', (event) => {
  if (!movementKeys.has(event.code) || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.matches?.('input, select, textarea, button, [contenteditable]')) return;
  event.preventDefault();
  if (event.repeat || pressedKeys.has(event.code)) return;
  if (event.code === 'KeyR') return reset();
  pressedKeys.add(event.code);
  wake();
  if (event.code === 'Space') actions.push('quick');
});
window.addEventListener('keyup', (event) => {
  if (!pressedKeys.delete(event.code)) return;
  if (event.code === 'KeyE') actions.push('release');
  wake();
});
window.addEventListener('blur', clearInput);
document.addEventListener('visibilitychange', clearInput);

theme.addEventListener('change', () => {
  renderer.setTheme(theme.value);
  canvas.focus();
  render();
});
formation.addEventListener('change', reset);

new ResizeObserver(render).observe(canvas.parentElement);
render();
