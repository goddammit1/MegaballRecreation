import { BALL_RADIUS, FIELD, PLAYER_MOVEMENT, PLAYER_RADIUS } from './config.js';
import { stepPlayerMovement } from './player_movement.js';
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
const ball = { x: width / 2, y: height / 2, r: BALL_RADIUS };
let players = formations[formation.value]();
const renderer = new GameRenderer(canvas, theme.value, render);
const pressedKeys = new Set();
const movementKeys = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'KeyA', 'KeyD', 'KeyW', 'KeyS', 'ShiftLeft', 'ShiftRight'
]);
let animationFrame = null;
let lastFrameTime = 0;

function render() {
  renderer.render({ players, ball });
}

function isPressed(primary, alternate) {
  return pressedKeys.has(primary) || pressedKeys.has(alternate);
}

function requestMotionFrame() {
  if (animationFrame === null) {
    lastFrameTime = performance.now();
    animationFrame = requestAnimationFrame(animate);
  }
}

function animate(now) {
  const dt = Math.max(0, Math.min(0.05, (now - lastFrameTime) / 1000));
  lastFrameTime = now;
  animationFrame = null;

  const inputX = Number(isPressed('ArrowRight', 'KeyD')) - Number(isPressed('ArrowLeft', 'KeyA'));
  const inputY = Number(isPressed('ArrowDown', 'KeyS')) - Number(isPressed('ArrowUp', 'KeyW'));
  const sprinting = isPressed('ShiftLeft', 'ShiftRight');
  const controlledPlayer = players[0];
  stepPlayerMovement(controlledPlayer, inputX, inputY, sprinting, dt);
  render();

  if (inputX || inputY || controlledPlayer.vx || controlledPlayer.vy || controlledPlayer.sprintTrail.length) {
    animationFrame = requestAnimationFrame(animate);
  }
}

window.addEventListener('keydown', (event) => {
  if (!movementKeys.has(event.code) || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.matches?.('input, select, textarea, button, [contenteditable]')) return;
  event.preventDefault();
  pressedKeys.add(event.code);
  requestMotionFrame();
});
window.addEventListener('keyup', (event) => {
  if (pressedKeys.delete(event.code)) requestMotionFrame();
});
window.addEventListener('blur', () => pressedKeys.clear());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pressedKeys.clear();
});

theme.addEventListener('change', () => {
  renderer.setTheme(theme.value);
  render();
});
formation.addEventListener('change', () => {
  pressedKeys.clear();
  players = formations[formation.value]();
  render();
});

new ResizeObserver(render).observe(canvas.parentElement);
render();
