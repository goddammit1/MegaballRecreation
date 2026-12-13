import { createMatch } from './match.js';
import { DT, physics } from './arena.js';
import { GameRenderer } from './renderer.js';
import { displayBall } from './gameplay.js';

const canvas = document.getElementById('game-canvas');
const theme = document.getElementById('theme');
const formation = document.getElementById('formation');
const mode = document.getElementById('mode');
const duration = document.getElementById('duration');
function newMatch() {
  const solo = formation.value === 'solo';
  mode.disabled = solo;
  return createMatch(formation.value, solo || mode.value === 'human', Number(duration.value));
}
let match = newMatch();
let shownBall = match.arena.ball;
const renderer = new GameRenderer(canvas, theme.value, render);
renderer.updateCamera(match.arena);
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
  const players = match.arena.players.map(p => ({ ...p, kickRing: null, strikeFlash: null }));
  renderer.render({ players, ball: shownBall, match, time: match.arena.tick * DT });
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
    const arena = match.arena;
    const previous = { x: arena.ball.x, y: arena.ball.y, tick: arena.tick };
    match.step({
      x, y,
      shift: isPressed('ShiftLeft', 'ShiftRight'),
      charging: pressedKeys.has('KeyE'),
      action: actions.shift()
    });
    shownBall = displayBall(previous, match, DT, physics.DAMPING);
    renderer.updateCamera({ players: match.arena.players, ball: shownBall }, DT, match.phase);
    elapsed -= DT;
  }
  render();
  frame = null;
  if (match.phase !== 'finished') {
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
  match = newMatch();
  shownBall = match.arena.ball;
  wake();
  renderer.updateCamera(match.arena);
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
for (const select of [formation, mode, duration]) select.addEventListener('change', reset);
document.getElementById('restart').addEventListener('click', reset);

new ResizeObserver(render).observe(canvas.parentElement);
render();
wake();
