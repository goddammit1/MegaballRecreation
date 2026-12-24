"""Build bundled_engine.mjs and standalone Weight-Play.html from the current
working-tree prototype modules without modifying any game/prototype files.
"""
from __future__ import annotations

import json
from pathlib import Path
import re

STUDY_DIR = Path(__file__).resolve().parent
ROOT = STUDY_DIR.parents[1]

PRESETS = [
    {
        'id': 'base',
        'key': '1',
        'name': '1 · База (текущий)',
        'short': 'База (M=2, e=0, торец 0,68)',
        'M': 2,
        'e': 0.0,
        'wallEnd': 0.68,
        'wallSide': 0.77,
        'carryRangePx': 62,
        'carryRun': 0.10572193520888687,
        'ballRadiusPx': 9.8,
    },
    {
        'id': 'm6_e25',
        'key': '2',
        'name': '2 · M=6, e=0,25 + торец 0,76',
        'short': 'M=6, e=0,25, торец 0,76, carry=50',
        'M': 6,
        'e': 0.25,
        'wallEnd': 0.76,
        'wallSide': 0.77,
        'carryRangePx': 50,
        'carryRun': 0.108,
        'ballRadiusPx': 9.8,
    },
    {
        'id': 'm8_e25',
        'key': '3',
        'name': '3 · M=8, e=0,25 + торец 0,76',
        'short': 'M=8, e=0,25, торец 0,76, carry=50',
        'M': 8,
        'e': 0.25,
        'wallEnd': 0.76,
        'wallSide': 0.77,
        'carryRangePx': 50,
        'carryRun': 0.108,
        'ballRadiusPx': 9.8,
    },
    {
        'id': 'm6_e30',
        'key': '4',
        'name': '4 · M=6, e=0,30 + торец 0,77',
        'short': 'M=6, e=0,30, торец 0,77, carry=50',
        'M': 6,
        'e': 0.30,
        'wallEnd': 0.77,
        'wallSide': 0.77,
        'carryRangePx': 50,
        'carryRun': 0.108,
        'ballRadiusPx': 9.8,
    },
    {
        'id': 'm6_e25_r118',
        'key': '5',
        'name': '5 · M=6, e=0,25 + R=11,8',
        'short': 'M=6, e=0,25, R=11,8, торец 0,76',
        'M': 6,
        'e': 0.25,
        'wallEnd': 0.76,
        'wallSide': 0.77,
        'carryRangePx': 50,
        'carryRun': 0.108,
        'ballRadiusPx': 11.8,
    },
]


def patch_once(src: str, old: str, new: str, label: str) -> str:
    cnt = src.count(old)
    assert cnt == 1, f'Expected exactly 1 occurrence of {label!r}, found {cnt}'
    return src.replace(old, new)


def build_bundle_code() -> str:
    phys = (ROOT / 'lab' / 'physics.js').read_text(encoding='utf-8')
    for key in ['PLAYER_INVERSE_MASS', 'CONTACT_RESTITUTION', 'BALL_RADIUS', 'SEPARATION']:
        phys = patch_once(phys, f'let {key} =' if False else f'const {key} =', f'let {key} =', f'physics const {key}')

    phys = patch_once(
        phys,
        '  const api = {',
        """  const weightTuning = {
    M: 2,
    e: 0,
    wallEnd: 0.68,
    wallSide: 0.77,
    carryRangePx: 62,
    carryRun: 0.10572193520888687,
    ballRadiusPx: 9.8
  };
  function setWeightTuning(cfg) {
    Object.assign(weightTuning, cfg);
    PLAYER_INVERSE_MASS = 1 / weightTuning.M;
    CONTACT_RESTITUTION = weightTuning.e;
    WALL_BOUNCE[0] = weightTuning.wallEnd;
    WALL_BOUNCE[1] = weightTuning.wallSide;
    BALL_RADIUS = weightTuning.ballRadiusPx / REFERENCE;
    SEPARATION = PLAYER_RADIUS + BALL_RADIUS;
  }
  const api = {
    get PLAYER_INVERSE_MASS() { return PLAYER_INVERSE_MASS; },
    get CONTACT_RESTITUTION() { return CONTACT_RESTITUTION; },
    get BALL_RADIUS() { return BALL_RADIUS; },
    get SEPARATION() { return SEPARATION; },
    getWeightTuning() { return { ...weightTuning }; },
    setWeightTuning,""",
        'physics api block',
    )
    phys = patch_once(
        phys,
        '  else window.CourtPhysics = api;',
        '  else globalThis.CourtPhysics = api;',
        'physics globalThis.CourtPhysics',
    )

    chunks = [phys, 'const modules = {};']
    mod_order = ['config', 'gameplay', 'player_movement', 'arena', 'theme', 'renderer', 'team_ai', 'bot', 'controller', 'match']

    for name in mod_order:
        js = (ROOT / 'prototype' / 'js' / f'{name}.js').read_text(encoding='utf-8')
        if name == 'arena':
            js = patch_once(
                js,
                'contact: { restitution: 0 },',
                'contact: { get restitution() { return physics.CONTACT_RESTITUTION; } },',
                'arena contact restitution',
            )
            js = patch_once(
                js,
                'physics.RANGE * width / physics.REFERENCE',
                'physics.getWeightTuning().carryRangePx * width / physics.REFERENCE',
                'arena carrying range',
            )
            js = patch_once(
                js,
                '  return { players, ball, step, stepGoal, afterGoal: () => stepGoal([]), predictBallPath, get tick() { return tick; } };',
                """  function setBall(x, y, vx = 0, vy = 0) {
    state.ball.position[0] = x / width;
    state.ball.position[1] = y / width;
    state.ball.velocity[0] = vx / width;
    state.ball.velocity[1] = vy / width;
    syncBall();
  }
  return { players, ball, step, stepGoal, afterGoal: () => stepGoal([]), predictBallPath, setBall, get tick() { return tick; } };""",
                'arena setBall return',
            )
            js = patch_once(js, 'export { SPRINT_SECONDS };\n', '', 'arena re-export SPRINT_SECONDS')

        js = js.replace("import * as solver from '../../lab/physics.js';", 'const solver = {};')
        js = re.sub(r"import\s+(\{[^}]+\})\s+from\s+'\./(\w+)\.js';", r'const \1 = modules.\2;', js)
        exports = re.findall(r'^export\s+(?:const|class|function)\s+(\w+)', js, re.M)
        if name == 'arena' and 'SPRINT_SECONDS' not in exports:
            exports.append('SPRINT_SECONDS')
        js_clean = re.sub(r'^export\s+', '', js, flags=re.M)
        chunks.append(f'modules.{name} = (() => {{\n{js_clean}\nreturn {{ {", ".join(exports)} }};\n}})();')

    chunks.append(f'const PRESETS = {json.dumps(PRESETS, ensure_ascii=False, indent=2)};')
    chunks.append("""function applyTuning(cfg) {
  modules.arena.physics.setWeightTuning(cfg);
  modules.gameplay.CARRY.run = cfg.carryRun;
}
function createFixedDisplayBall() {
  let ox = 0, oy = 0;
  return function fixedDisplayBall(previous, match, dt, damping) {
    const { ball, players, tick } = match.arena;
    if ((match.phase !== 'playing' && match.phase !== 'goal') || tick !== previous.tick + 1) {
      ox = 0; oy = 0;
      return ball;
    }
    if (ball.lastWallBounceTick === tick) {
      ox = 0; oy = 0;
      return ball;
    }
    const stepX = ball.x - previous.x;
    const stepY = ball.y - previous.y;
    const stepLen = Math.hypot(stepX, stepY);
    const travel = -Math.expm1(-damping * dt) / damping;
    const nextX = ball.vx * travel;
    const nextY = ball.vy * travel;
    const nextLen = Math.hypot(nextX, nextY);

    if (ball.lastKickTick === tick && nextLen > 1e-6) {
      let align = 1;
      if (stepLen > 1.5) {
        const cos = (stepX * nextX + stepY * nextY) / (stepLen * nextLen);
        align = Math.max(0, Math.min(1, cos / 0.5));
      }
      if (align > 0) {
        const dx = nextX - stepX;
        const dy = nextY - stepY;
        const dLen = Math.hypot(dx, dy);
        let scale = Math.min(0.33 * align, 4 / Math.max(1e-8, dLen));
        for (let i = 0; i < 10; i++) {
          if (!players.some(p => Math.hypot(ball.x + dx * scale - p.x, ball.y + dy * scale - p.y) < 42)) break;
          scale *= 0.7;
        }
        ox = dx * scale;
        oy = dy * scale;
      } else {
        ox = 0; oy = 0;
      }
    } else if (ox || oy) {
      if (stepLen > 1e-6 && (stepX * ox + stepY * oy) < 0) {
        ox = 0; oy = 0;
      } else {
        ox *= 0.55;
        oy *= 0.55;
        if (Math.hypot(ox, oy) < 0.05) {
          ox = 0; oy = 0;
        } else {
          let scale = 1;
          for (let i = 0; i < 10; i++) {
            if (!players.some(p => Math.hypot(ball.x + ox * scale - p.x, ball.y + oy * scale - p.y) < 42)) break;
            scale *= 0.7;
          }
          ox *= scale;
          oy *= scale;
        }
      }
    }
    if (!ox && !oy) return ball;
    return { ...ball, x: ball.x + ox, y: ball.y + oy };
  };
}
applyTuning(PRESETS[0]);""")
    return '\n'.join(chunks)


def build_mjs(bundle_code: str) -> None:
    mjs = f"""{bundle_code}

const physics = modules.arena.physics;
const {{ createMatch }} = modules.match;
const {{ createArena, DT }} = modules.arena;
const {{ displayBall, CARRY }} = modules.gameplay;
const {{ FIELD }} = modules.config;

export {{ modules, physics, applyTuning, createFixedDisplayBall, PRESETS, createMatch, createArena, displayBall, FIELD, DT, CARRY }};
"""
    (STUDY_DIR / 'bundled_engine.mjs').write_text(mjs, encoding='utf-8')


HTML_TEMPLATE = r"""<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Megaball · Стенд проверки веса мяча</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #09151d; color: #eef8ff; font: 14px/1.45 system-ui, -apple-system, sans-serif; }
  main { width: min(100%, max(880px, (100vh - 220px) * 1.778)); margin: auto; padding: 12px; }
  main:fullscreen { background: #09151d; width: 100%; padding: 0; }
  main:fullscreen section { width: 100%; height: 100%; border-radius: 0; }
  main:fullscreen header, main:fullscreen .presets, main:fullscreen footer, main:fullscreen details, main:fullscreen p { display: none; }
  header, .presets, footer { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  header { margin-bottom: 8px; }
  .presets { margin-bottom: 8px; }
  strong { font-size: 18px; margin-right: auto; }
  button, select { font: inherit; color: inherit; background: #162c39; border: 1px solid #335062; padding: 6px 10px; border-radius: 8px; cursor: pointer; }
  button:hover, select:hover { border-color: #95efd7; }
  button[aria-pressed="true"], #start { color: #082129; background: #90eccb; font-weight: 650; border-color: #90eccb; }
  section { position: relative; aspect-ratio: 16 / 9; overflow: hidden; border-radius: 12px; background: #0d1d27; }
  canvas { display: block; width: 100%; height: 100%; outline: none; }
  #cover { position: absolute; inset: 0; background: #00162477; display: grid; place-content: center; text-align: center; gap: 10px; }
  #cover[hidden] { display: none; }
  #start { font-size: 17px; padding: 12px 24px; }
  footer { justify-content: space-between; margin: 8px 0 4px; }
  .telem { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 6px; margin: 6px 0; padding: 8px 10px; background: #10222d; border: 1px solid #264252; border-radius: 8px; font-size: 13px; }
  .telem span b { color: #90eccb; }
  details { margin-top: 8px; background: #10222d; border: 1px solid #264252; border-radius: 8px; padding: 8px 12px; }
  summary { cursor: pointer; font-weight: 600; color: #cde6f5; }
  .sliders { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px; margin-top: 10px; }
  .sliders label { display: flex; flex-direction: column; gap: 3px; font-size: 13px; color: #b6cdd9; }
  .sliders input[type="range"] { width: 100%; accent-color: #90eccb; }
  p { color: #b6cdd9; font-size: 13px; margin: 4px 0; }
  b { color: #fff; }
</style>
</head>
<body>
<main>
  <header>
    <strong>Стенд веса мяча</strong>
    <select id="format" aria-label="Состав">
      <option value="solo">Без соперников</option>
      <option value="1v1">1 × 1</option>
      <option value="3v3" selected>3 × 3</option>
    </select>
    <select id="scenario" aria-label="Сценарий">
      <option value="match">Матч / свободное поле</option>
      <option value="drill_pickup">Дрилл: подбор и ведение</option>
      <option value="drill_endwall">Дрилл: отскок от торца</option>
      <option value="drill_receive">Дрилл: встречный приём</option>
    </select>
    <button id="blindBtn">Слепой порядок</button>
    <select id="dispMode" aria-label="Режим показа">
      <option value="fixed" selected>Показ: Исправленный displayBall</option>
      <option value="off">Показ: Без displayBall (60 Гц)</option>
      <option value="old">Показ: Старый displayBall</option>
    </select>
    <button id="full">Полный экран · F</button>
    <button id="pause">Пауза · P</button>
    <button id="restart">Заново · R</button>
  </header>

  <div class="presets" id="presetBar"></div>

  <section>
    <canvas tabindex="0" aria-label="Поле"></canvas>
    <div id="cover"><button id="start">Начать · Enter</button></div>
  </section>

  <div class="telem" id="telem">
    <span>Пресет: <b id="tPreset">—</b></span>
    <span>Показ: <b id="tDisp">—</b></span>
    <span>Дистанция: <b id="tDist">—</b></span>
    <span>Касание игрока: <b id="tContact">—</b></span>
    <span>Отскок от стены: <b id="tWall">—</b></span>
  </div>

  <p><b>WASD / стрелки</b> бег · <b>Shift</b> спринт · <b>Пробел</b> удар · <b>E</b> заряд · <b>1–5</b> пресеты · <b>V</b> режим показа · <b>P / Enter</b> пауза · <b>R</b> повтор</p>
  <p id="blindKey" style="color:#90eccb"></p>

  <details>
    <summary>Тонкая подстройка параметров (живые ползунки)</summary>
    <div class="sliders">
      <label>Масса игрок/мяч M = <b id="vM">2</b><input id="sM" type="range" min="1" max="20" step="0.5" value="2"></label>
      <label>Упругость приёма e = <b id="vE">0.00</b><input id="sE" type="range" min="0" max="0.45" step="0.01" value="0"></label>
      <label>Отскок торца wallEnd = <b id="vWallEnd">0.68</b><input id="sWallEnd" type="range" min="0.65" max="0.85" step="0.01" value="0.68"></label>
      <label>Зона carryRangePx = <b id="vCarryRange">62</b><input id="sCarryRange" type="range" min="46" max="62" step="1" value="62"></label>
      <label>Скорость carryRun = <b id="vCarryRun">0.1057</b><input id="sCarryRun" type="range" min="0.100" max="0.108" step="0.0005" value="0.10572"></label>
      <label>Радиус мяча ballRadiusPx = <b id="vRadius">9.8</b><input id="sRadius" type="range" min="9.8" max="13.5" step="0.1" value="9.8"></label>
    </div>
  </details>
</main>

<script type="module">
__BUNDLE_CODE__

const { createMatch } = modules.match;
const { DT, physics } = modules.arena;
const { FIELD } = modules.config;
const { displayBall } = modules.gameplay;
const $ = id => document.getElementById(id);
const canvas = document.querySelector('canvas');
const renderer = new modules.renderer.GameRenderer(canvas);

let order = PRESETS.map((_, i) => i);
let blindMode = false;
let revealed = false;
let activeSlot = 2; // default: 3 · M=8, e=0,25 + торец 0,76
let dispMode = 'fixed';
let fixedDisplay = createFixedDisplayBall();
let match = null;
let shownBall = null;
let playing = false;
let elapsed = 0;
let last = 0;
let lastContactText = '—';
let lastWallText = '—';
const held = new Set();
const actions = [];

function currentPreset() {
  return PRESETS[order[activeSlot]];
}

function syncSlidersFromTuning(cfg) {
  $('sM').value = cfg.M; $('vM').textContent = String(cfg.M);
  $('sE').value = cfg.e; $('vE').textContent = Number(cfg.e).toFixed(2);
  $('sWallEnd').value = cfg.wallEnd; $('vWallEnd').textContent = Number(cfg.wallEnd).toFixed(2);
  $('sCarryRange').value = cfg.carryRangePx; $('vCarryRange').textContent = String(cfg.carryRangePx);
  $('sCarryRun').value = cfg.carryRun; $('vCarryRun').textContent = Number(cfg.carryRun).toFixed(4);
  $('sRadius').value = cfg.ballRadiusPx; $('vRadius').textContent = Number(cfg.ballRadiusPx).toFixed(1);
}

function renderPresetButtons() {
  const bar = $('presetBar');
  bar.innerHTML = '';
  const letters = ['A', 'B', 'C', 'D', 'E'];
  order.forEach((pIdx, slot) => {
    const btn = document.createElement('button');
    btn.textContent = blindMode ? `${slot + 1} · Вариант ${letters[slot]}` : PRESETS[pIdx].name;
    btn.setAttribute('aria-pressed', String(slot === activeSlot));
    btn.onclick = () => selectSlot(slot);
    bar.appendChild(btn);
  });
  updateTelemetryHeader();
}

function updateTelemetryHeader() {
  const cfg = physics.getWeightTuning();
  const dispLabels = { fixed: 'Исправленный displayBall', off: 'Без displayBall (60 Гц)', old: 'Старый displayBall' };
  $('tDisp').textContent = dispLabels[dispMode] || dispMode;
  if (blindMode && !revealed) {
    const letters = ['A', 'B', 'C', 'D', 'E'];
    $('tPreset').textContent = `Вариант ${letters[activeSlot]} (скрыто)`;
    $('blindKey').textContent = 'Слепой режим активен · нажмите «Показать ключ» после сравнения.';
  } else {
    $('tPreset').textContent = `M=${cfg.M}, e=${cfg.e.toFixed(2)}, торец=${cfg.wallEnd.toFixed(2)}, carry=${cfg.carryRangePx}px/${cfg.carryRun.toFixed(3)}, R=${cfg.ballRadiusPx.toFixed(1)}`;
    $('blindKey').textContent = blindMode && revealed
      ? 'Ключ: ' + order.map((pIdx, slot) => `${['A','B','C','D','E'][slot]} = ${PRESETS[pIdx].short}`).join(' | ')
      : '';
  }
}

function selectSlot(slot) {
  activeSlot = slot;
  const p = currentPreset();
  applyTuning(p);
  syncSlidersFromTuning(p);
  renderPresetButtons();
  canvas.focus({ preventScroll: true });
}

function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function setupScenario() {
  const scen = $('scenario').value;
  let fmt = $('format').value;
  if (scen !== 'match') fmt = 'solo';
  match = createMatch(fmt, true, 120, makeRng(642));
  if (scen !== 'match') {
    while (match.phase !== 'playing') match.step({});
    const p = match.arena.players[0];
    p.vx = 0; p.vy = 0;
    if (scen === 'drill_pickup') {
      p.x = FIELD.width * 0.25;
      p.y = FIELD.height * 0.50;
      match.arena.setBall(p.x + 90, p.y, 0, 0);
    } else if (scen === 'drill_endwall') {
      p.x = FIELD.width * 0.72;
      p.y = FIELD.height * 0.22;
      match.arena.setBall(p.x + 50, p.y, 0, 0);
    } else if (scen === 'drill_receive') {
      p.x = FIELD.width * 0.35;
      p.y = FIELD.height * 0.50;
      match.arena.setBall(FIELD.width * 0.65, p.y, -0.26 * FIELD.width, 0);
    }
  }
  shownBall = match.arena.ball;
  fixedDisplay = createFixedDisplayBall();
  lastContactText = '—';
  lastWallText = '—';
  $('tContact').textContent = '—';
  $('tWall').textContent = '—';
  renderer.updateCamera(match.arena);
}

function clearInput() {
  held.clear();
  actions.length = 0;
  elapsed = 0;
  last = performance.now();
}

function toggle(run) {
  clearInput();
  playing = run;
  $('cover').hidden = run;
  $('pause').textContent = run ? 'Пауза · P' : 'Играть · P';
  $('start').textContent = match.phase === 'finished' ? 'Ещё раз · Enter' : match.arena.tick ? 'Продолжить · Enter' : 'Начать · Enter';
  if (run) canvas.focus({ preventScroll: true });
}

function reset(run) {
  setupScenario();
  toggle(run);
  draw();
}

function draw() {
  const players = match.arena.players.map(p => ({ ...p, kickRing: null, strikeFlash: null }));
  renderer.render({ players, ball: shownBall, match, time: match.arena.tick * DT });
}

function stepSim() {
  const key = (a, b) => Number(held.has(a) || held.has(b));
  const action = actions.shift();
  const arena = match.arena;
  const p0 = arena.players[0];
  const prevP0Speed = Math.hypot(p0.vx, p0.vy);
  const prevBallSpeed = Math.hypot(arena.ball.vx, arena.ball.vy) / FIELD.width;
  const prevWallTick = arena.ball.lastWallBounceTick;
  const prevDist = Math.hypot(arena.ball.x - p0.x, arena.ball.y - p0.y);
  const previous = { x: arena.ball.x, y: arena.ball.y, tick: arena.tick };

  match.step({
    x: key('KeyD', 'ArrowRight') - key('KeyA', 'ArrowLeft'),
    y: key('KeyS', 'ArrowDown') - key('KeyW', 'ArrowUp'),
    shift: key('ShiftLeft', 'ShiftRight'),
    charging: held.has('KeyE'),
    action
  });

  shownBall = dispMode === 'fixed'
    ? fixedDisplay(previous, match, DT, physics.DAMPING)
    : dispMode === 'old'
      ? displayBall(previous, match, DT, physics.DAMPING)
      : arena.ball;
  renderer.updateCamera({ players: arena.players, ball: shownBall }, DT, match.phase);

  const curDist = Math.hypot(arena.ball.x - p0.x, arena.ball.y - p0.y);
  const curP0Speed = Math.hypot(p0.vx, p0.vy);
  const curBallSpeed = Math.hypot(arena.ball.vx, arena.ball.vy) / FIELD.width;
  $('tDist').textContent = `${curDist.toFixed(1)} px (v_b=${curBallSpeed.toFixed(3)})`;

  if (curDist <= physics.SEPARATION * FIELD.width + 0.5 && prevDist > physics.SEPARATION * FIELD.width + 0.5 && prevP0Speed > 0.02) {
    const pct = 100 * (curP0Speed - prevP0Speed) / prevP0Speed;
    lastContactText = `${prevP0Speed.toFixed(3)} → ${curP0Speed.toFixed(3)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`;
    $('tContact').textContent = lastContactText;
  }
  if (arena.ball.lastWallBounceTick !== prevWallTick && prevBallSpeed > 0.02) {
    const ratio = curBallSpeed / prevBallSpeed;
    lastWallText = `${prevBallSpeed.toFixed(3)} → ${curBallSpeed.toFixed(3)} (×${ratio.toFixed(2)})`;
    $('tWall').textContent = lastWallText;
  }
}

function loop(now) {
  if (playing) {
    const dt = Math.max(0, Math.min(0.1, (now - last) / 1000));
    last = now;
    elapsed += dt;
    while (elapsed >= DT) {
      stepSim();
      elapsed -= DT;
      if (match.phase === 'finished') { toggle(false); break; }
    }
    draw();
  }
  requestAnimationFrame(loop);
}

window.addEventListener('keydown', e => {
  const k = e.code;
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.matches('select,button,input')) return;
  if (!/^(Key[WASDERPFV]|Digit[12345]|Arrow(Up|Down|Left|Right)|Shift(Left|Right)|Space|Enter)$/.test(k)) return;
  e.preventDefault();
  if (e.repeat) return;
  if (k === 'KeyF') return $('full').click();
  if (k === 'KeyV') {
    const modes = ['fixed', 'off', 'old'];
    dispMode = modes[(modes.indexOf(dispMode) + 1) % modes.length];
    $('dispMode').value = dispMode;
    fixedDisplay = createFixedDisplayBall();
    updateTelemetryHeader();
    return;
  }
  if (k === 'KeyR') return reset(true);
  if (k === 'KeyP' || k === 'Enter') return match.phase === 'finished' ? reset(true) : toggle(!playing);
  if (k.startsWith('Digit')) return selectSlot(Number(k[5]) - 1);
  if (!playing) return;
  held.add(k);
  if (k === 'Space') actions.push('quick');
});
window.addEventListener('keyup', e => {
  if (held.delete(e.code) && e.code === 'KeyE') actions.push('release');
});
window.addEventListener('blur', () => toggle(false));
document.addEventListener('visibilitychange', () => { if (document.hidden) toggle(false); });

$('pause').onclick = $('start').onclick = () => match.phase === 'finished' ? reset(true) : toggle(!playing);
$('restart').onclick = () => reset(true);
$('format').onchange = () => {
  if ($('scenario').value !== 'match') $('scenario').value = 'match';
  reset(playing);
};
$('scenario').onchange = () => {
  if ($('scenario').value !== 'match') $('format').value = 'solo';
  reset(true);
};
$('dispMode').onchange = () => {
  dispMode = $('dispMode').value;
  fixedDisplay = createFixedDisplayBall();
  updateTelemetryHeader();
  canvas.focus({ preventScroll: true });
};
$('blindBtn').onclick = () => {
  if (!blindMode) {
    blindMode = true;
    revealed = false;
    order = PRESETS.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    $('blindBtn').textContent = 'Показать ключ';
  } else if (!revealed) {
    revealed = true;
    $('blindBtn').textContent = 'Выйти из слепого';
  } else {
    blindMode = false;
    revealed = false;
    order = PRESETS.map((_, i) => i);
    $('blindBtn').textContent = 'Слепой порядок';
  }
  selectSlot(0);
};
$('full').onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.querySelector('main').requestFullscreen();
  canvas.focus();
};

function onSlider() {
  const cfg = {
    M: Number($('sM').value),
    e: Number($('sE').value),
    wallEnd: Number($('sWallEnd').value),
    wallSide: 0.77,
    carryRangePx: Number($('sCarryRange').value),
    carryRun: Number($('sCarryRun').value),
    ballRadiusPx: Number($('sRadius').value),
  };
  applyTuning(cfg);
  syncSlidersFromTuning(cfg);
  updateTelemetryHeader();
}
for (const sid of ['sM', 'sE', 'sWallEnd', 'sCarryRange', 'sCarryRun', 'sRadius']) {
  $(sid).addEventListener('input', onSlider);
}

selectSlot(2);
reset(false);
new ResizeObserver(() => draw()).observe(canvas.parentElement);
requestAnimationFrame(loop);
</script>
</body>
</html>
"""


def main() -> None:
    bundle_code = build_bundle_code()
    build_mjs(bundle_code)
    html = HTML_TEMPLATE.replace('__BUNDLE_CODE__', bundle_code)
    (STUDY_DIR / 'Weight-Play.html').write_text(html, encoding='utf-8')
    print(f'Generated bundled_engine.mjs and Weight-Play.html in {STUDY_DIR}')


if __name__ == '__main__':
    main()
