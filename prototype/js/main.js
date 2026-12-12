import { createMatch } from './match.js';
import { DT } from './arena.js';
import { GameRenderer } from './renderer.js';
import { createRecorder } from './recorder.js';

const welcome = document.getElementById('welcome');
const canvas = document.getElementById('game-canvas');
const theme = document.getElementById('theme');
const formation = document.getElementById('formation');
const mode = document.getElementById('mode');
const duration = document.getElementById('duration');
function newMatch() {
  return createMatch(formation.value, mode.value === 'human', Number(duration.value));
}
let match = newMatch();
let recorder = createRecorder(formation.value);
const save = document.getElementById('save');
let noticeTimer;
function saveClip() {
  const clip = recorder.snapshot(match.human, theme.value);
  if (!clip.frames.length) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(clip)], {type:'application/json'}));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'arena-' + clip.format + '-' + Date.now() + '.json';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  document.getElementById('notice').textContent = 'Запрошено скачивание · ' +
    (clip.frames.length / clip.hz).toFixed(1) + ' с';
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { document.getElementById('notice').textContent = ''; }, 3500);
  canvas.focus({preventScroll:true});
}
save.addEventListener('click', saveClip);
const renderer = new GameRenderer(canvas, theme.value, render);
renderer.updateCamera(match.arena);
const pressedKeys = new Set();
const movementKeys = new Set([
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'KeyA', 'KeyD', 'KeyW', 'KeyS', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyE', 'KeyR', 'KeyF'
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
  renderer.render({ ...match.arena, match, time: lastFrameTime / 1000 });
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
    if (match.phase === 'finished') { elapsed = 0; break; }
    const commands = match.step({
      x, y,
      shift: isPressed('ShiftLeft', 'ShiftRight'),
      charging: pressedKeys.has('KeyE'),
      action: actions.shift()
    });
    recorder.record(match, commands);
    if (save.disabled) save.disabled = false;
    elapsed -= DT;
  }
  renderer.updateCamera(match.arena, dt);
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
  recorder = createRecorder(formation.value);
  save.disabled = true;
  document.getElementById('notice').textContent = '';
  wake();
  renderer.updateCamera(match.arena);
  canvas.focus();
  render();
}

window.addEventListener('keydown', (event) => {
  if (welcome?.open || !movementKeys.has(event.code) || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.matches?.('input, select, textarea, button, [contenteditable]')) return;
  event.preventDefault();
  if (event.repeat || pressedKeys.has(event.code)) return;
  if (event.code === 'KeyF') return saveClip();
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
if (welcome) {
  welcome.addEventListener('close', reset, {once:true});
  welcome.showModal();
} else wake();
