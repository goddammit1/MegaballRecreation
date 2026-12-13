import { replay, names } from './reference.js';
import { physics } from './arena.js';

const $ = id => document.getElementById(id);
const ctx = document.querySelector('canvas').getContext('2d');
const samples = await (await fetch('./reference.json')).json();
samples.forEach((s, i) => $('case').add(new Option(s.title, i)));
let rows, sample, timer, focus, scale;
const W = physics.REFERENCE;
const X = p => 540 + (p[0] - focus[0]) * scale;
const Y = p => 250 + (p[1] - focus[1]) * scale;
function circle(p, radius, fill, stroke) {
  ctx.beginPath();
  ctx.arc(X(p), Y(p), radius * scale / W, 0, Math.PI * 2);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 3;
  ctx.stroke();
}
function path(points, color) {
  ctx.beginPath();
  for (const p of points) ctx.lineTo(X(p), Y(p));
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.stroke();
}
function draw() {
  const i = Number($('seek').value), r = rows[i];
  const center = sample.pair ? r.players[2].map((x, a) => (x + r.players[5][a]) / 2) : r.target;
  focus = center;
  scale = W * 1.65;
  ctx.fillStyle = '#0a202a';
  ctx.fillRect(0, 0, 1080, 500);
  ctx.fillStyle = '#205246';
  ctx.fillRect(X([0]), Y([0, 0]), scale, scale * 810 / 1630);
  ctx.strokeStyle = '#a8d7ba';
  ctx.lineWidth = 4;
  ctx.strokeRect(X([0]), Y([0, 0]), scale, scale * 810 / 1630);
  ctx.textAlign = 'center';
  ctx.font = 'bold 16px sans-serif';
  r.players.forEach((p, id) => {
    circle(p, physics.PLAYER_RADIUS * W, id < 3 ? '#cc4050' : '#1f78c7', '#e3eff7');
    ctx.fillStyle = 'white';
    ctx.fillText(names[id], X(p), Y(p) + 5, 107);
  });
  const history = rows.slice(Math.max(0, i - 16), i + 1);
  if (sample.pair) {
    path([r.players[2], r.players[5]], '#ffda80');
  } else {
    path(history.map(x => x.ball), '#ffffff');
    path(history.map(x => x.target), '#ffda80');
    circle(r.ball, physics.BALL_RADIUS * W, 'white', '#142134');
    circle(r.target, 13, null, '#ffda80');
  }
  ctx.fillStyle = '#091d2ee6';
  ctx.fillRect(0, 0, 1080, 48);
  ctx.font = 'bold 21px sans-serif';
  ctx.fillStyle = '#ffda80';
  ctx.fillText(sample.pair ? 'Расстояние между центрами' : 'Референс — кольцо    /    Расчёт — белый мяч', 540, 32);
  const event = r.hit === true ? 'Удар' : r.hit === false ? 'Промах' : r.rebound ? 'Борт' : r.contact || '';
  $('time').textContent = 'Кадр ' + r.frame.toFixed(1) + ' · ' + (r.frame / 60).toFixed(3) + ' с · шаг ' + i;
  $('stats').textContent = sample.pair
    ? 'Видео ' + r.measured.toFixed(2) + ' px · после коррекции ' + r.separation.toFixed(2) + ' px'
    : 'Расхождение ' + r.error.toFixed(2) + ' px  ' + event;
}
function pause() {
  clearInterval(timer);
  timer = null;
  $('play').textContent = 'Пуск';
}
function reset() {
  pause();
  sample = samples[$('case').value];
  rows = replay(sample, $('reverse').checked);
  $('seek').max = rows.length - 1;
  $('seek').value = 0;
  $('note').textContent = sample.pair
    ? 'Каждый шаг начинается с измеренных позиций игроков. Показана поправка движка к дистанции между Strдж и deepexsense.'
    : 'Игроки следуют измеренным траекториям. После старта мяч движется по расчёту движка без привязки к последующим положениям на видео.';
  draw();
}
$('case').onchange = reset;
$('reverse').onchange = () => {
  const value = $('seek').value;
  reset();
  $('seek').value = value;
  draw();
};
$('seek').oninput = () => { pause(); draw(); };
$('prev').onclick = () => { pause(); $('seek').stepDown(); draw(); };
$('next').onclick = () => { pause(); $('seek').stepUp(); draw(); };
$('speed').onchange = pause;
$('play').onclick = () => {
  if (timer) return pause();
  if ($('seek').value === $('seek').max) $('seek').value = 0;
  $('play').textContent = 'Пауза';
  timer = setInterval(() => {
    $('seek').stepUp();
    draw();
    if ($('seek').value === $('seek').max) pause();
  }, 1000 / (60 * Number($('speed').value)));
};
reset();
