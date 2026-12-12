import { GameRenderer } from './renderer.js';
import { createMatch } from './match.js';
import { FIELD } from './config.js';
import { HZ, SECONDS } from './recorder.js';

const el = id => document.getElementById(id);
const seek = el('seek'), play = el('play'), list = el('events');
const renderer = new GameRenderer(el('game-canvas'));
let clip, roster, animation, position = 0;
const walls = {left:'левый борт',right:'правый борт',top:'верхний борт',bottom:'нижний борт'};
function label(id) {
  return roster.find(p => p.id === id)?.name ?? walls[id] ?? '?';
}
function show() {
  if (!clip) return;
  const i = Number(seek.value);
  const f = clip.frames[i], b = f.ball;
  const players = f.players.map((p,j) => ({
    ...roster[j], ...p, vx:p.vx/FIELD.width, vy:p.vy/FIELD.width, sprintTrail:[]
  }));
  const arena = {players, tick:f.arenaTick, ball:{...b, r:clip.radius}};
  const match = {...f, human:clip.human, seconds:Math.ceil(f.remaining/HZ), arena};
  renderer.updateCamera(arena);
  renderer.render({...arena, match, time:f.tick/HZ});
  el('time').value = (i/HZ).toFixed(2)+' с · тик '+f.tick;
  const near = players.map(p => ({name:p.name, d:Math.hypot(p.x-b.x,p.y-b.y)})).sort((a,b)=>a.d-b.d);
  const notes = [
    'Мяч '+Math.hypot(b.vx,b.vy).toFixed(1)+' px/с',
    ...near.slice(0,2).map(p=>p.name+' '+p.d.toFixed(1)+' px'),
    ...players.filter(p=>p.strikeFlash?.progress===0).map(p=>'Удар · '+p.name),
    ...clip.events.filter(e=>e.start<=f.tick && f.tick<=e.end).map(e=>'Зажатие · '+e.pair.map(label).join(' / '))
  ];
  if (b.wall) notes.push('Отскок от борта');
  el('details').textContent = notes.join('   ·   ');
}
function pause() {
  cancelAnimationFrame(animation);
  animation = undefined;
  play.textContent = 'Смотреть';
}
function jump(i) {
  pause();
  seek.value = i;
  show();
}
play.onclick = () => {
  if (animation !== undefined) return pause();
  if (seek.value === seek.max) jump(0);
  play.textContent = 'Пауза';
  position = Number(seek.value);
  let then = performance.now();
  function step(now) {
    position += (now-then)*HZ*Number(el('rate').value)/1000;
    then = now;
    seek.value = Math.floor(position);
    show();
    if (position >= Number(seek.max)) pause();
    else animation = requestAnimationFrame(step);
  }
  animation = requestAnimationFrame(step);
};
seek.oninput = () => jump(seek.value);
list.onchange = () => jump(Number(list.value));
el('next').onclick = () => jump(Number(seek.value)+1);
el('prev').onclick = () => jump(Number(seek.value)-1);
window.addEventListener('keydown', e => {
  if (!clip || e.target.matches('select, input[type=file]')) return;
  const key = {Space:'play',ArrowLeft:'prev',ArrowRight:'next'}[e.code];
  if (key) { e.preventDefault(); el(key).click(); }
});
new ResizeObserver(show).observe(el('game-canvas').parentElement);
el('file').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  pause();
  try {
    if (file.size>8000000) throw Error();
    const c = JSON.parse(await file.text());
    if (c.schema!=='arena-clip/1' || c.hz!==HZ || !['1v1','3v3'].includes(c.format) ||
        !Array.isArray(c.frames) || !c.frames.length || c.frames.length>HZ*SECONDS ||
        !Array.isArray(c.events) || c.events.length>1000) throw Error();
    const initial = createMatch(c.format,c.human).arena;
    for (const [i,f] of c.frames.entries()) {
      if (!Number.isInteger(f.tick) || f.tick!==c.frames[0].tick+i || !f.score ||
          f.players.length!==initial.players.length ||
          ![f.ball,...f.players].every(p=>[p.x,p.y,p.vx,p.vy].every(Number.isFinite))) throw Error();
    }
    for (const ev of c.events) if (!Array.isArray(ev.pair) || ev.pair.length!==2 ||
        !Number.isInteger(ev.start) || !Number.isInteger(ev.end)) throw Error();
    roster = initial.players;
    c.radius = initial.ball.r;
    clip = c;
    renderer.setTheme(c.theme==='jungle'?'jungle':'stadium');
    seek.max = c.frames.length-1;
    list.replaceChildren(new Option('Зажатий в записи · '+c.events.length,0));
    for (const ev of c.events) {
      const t = Math.max(0,ev.start-c.frames[0].tick);
      list.add(new Option((t/HZ).toFixed(2)+' с · '+ev.pair.map(label).join(' / ')+' · '+
        ((ev.end-ev.start+1)/HZ).toFixed(2)+' с'+(ev.closed?'':' и более'), Math.max(0,t-HZ/2)));
    }
    list.disabled = !c.events.length;
    for (const id of ['seek','prev','next','play']) el(id).disabled = false;
    jump(0);
    play.focus();
  } catch {
    el('details').textContent = 'Файл не удалось открыть. Выберите запись JSON из этой версии игры.';
  }
};
