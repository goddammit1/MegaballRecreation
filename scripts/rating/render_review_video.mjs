// Deterministic Full-HD (1920x1080) video renderer for rating_review_3v3.html.
// Renders all match data (pitch, live rating pills, +/- delta popups, 8s goal
// probability bars for NN & Static, 6-player evolution chart, NN vs Static live
// player cards, notable delta log, goal banners, and a final full-breakdown card)
// via parallel headless Chromium Canvas pages piped directly into ffmpeg H.264,
// guaranteeing final MP4 size strictly below --max-mb (default 19.5 MB).
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const DEFAULT_HTML = 'C:/Users/goddammit/.gemini/antigravity/brain/4ffbf73c-94ed-419c-9589-1bab1e937323/rating_review_3v3.html';
const DEFAULT_OUT = 'outputs/rating_review_3v3.mp4';
const DEFAULT_TMP = 'scratch/rating/video_render';

const WIDTH = 1920;
const HEIGHT = 1080;

function extractPayloadBase64(htmlPath) {
  const html = readFileSync(htmlPath, 'utf8');
  const m = html.match(/const PAYLOAD_B64 = '([^']+)'/);
  if (!m) throw new Error('PAYLOAD_B64 not found in ' + htmlPath);
  return m[1];
}

function inspectMeta(payloadB64) {
  const raw = gunzipSync(Buffer.from(payloadB64, 'base64'));
  const jsonLen = raw.readUInt32LE(0);
  const header = JSON.parse(raw.subarray(4, 4 + jsonLen).toString('utf8'));
  return header.meta;
}

function buildRendererHtml(payloadB64) {
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; background: #08111a; }
  canvas { display: block; width: ${WIDTH}px; height: ${HEIGHT}px; }
</style>
</head>
<body>
<canvas id="c" width="${WIDTH}" height="${HEIGHT}"></canvas>
<script>
const PAYLOAD_B64 = '${payloadB64}';
const W = ${WIDTH};
const H = ${HEIGHT};
const FIELD_W = 1630;
const FIELD_H = 810;
const GOAL_TOP = (FIELD_H - 326) / 2;
const GOAL_BOTTOM = (FIELD_H + 326) / 2;
const GOAL_DEPTH = 98;
const PLAYER_R = 35.5;
const BALL_R = 15.5;
const FONT_SANS = '"Segoe UI", system-ui, -apple-system, sans-serif';
const FONT_MONO = '"Cascadia Mono", "Consolas", "Segoe UI", monospace';

const PLAYER_COLORS = [
  '#38bdf8', '#60a5fa', '#818cf8',
  '#fb7185', '#fb923c', '#eab308'
];
const SHORT_KIND = { k: 'kick', c: 'carry', s: 'save', i: 'interception' };
const KIND_LABELS = {
  kick: 'Удар / пас',
  carry: 'Ведение',
  save: 'Сейв',
  interception: 'Перехват',
  goal: 'ГОЛ',
  assist: 'Ассист',
  pre_assist: 'Предгол. пас',
  own_goal: 'АВТОГОЛ'
};
const TIER_NAMES = { hard: 'F1 Макс', H1: 'F1 Средний', easy: 'Лёгкий' };

function ratingStyle(r) {
  if (r < 5.0) return { bg: '#f87171', fg: '#2b0909', border: '#fca5a5' };
  if (r < 6.0) return { bg: '#fb923c', fg: '#2b1204', border: '#fdba74' };
  if (r < 7.0) return { bg: '#cbd5e1', fg: '#0f172a', border: '#e2e8f0' };
  if (r < 8.5) return { bg: '#4ade80', fg: '#052e16', border: '#86efac' };
  return { bg: '#facc15', fg: '#2c1d02', border: '#fde047' };
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function formatSec(sec) {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return m + ':' + s;
}

function formatSecShort(sec) {
  const m = Math.floor(sec / 60);
  const s = String(Math.floor(sec % 60)).padStart(2, '0');
  return m + ':' + s;
}

function bsearchLast(arr, pred) {
  let lo = 0, hi = arr.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pred(arr[mid])) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

async function gunzipBase64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const ab = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(ab);
}

function eventLabel(ev) {
  if (ev.category === 'anchor') return KIND_LABELS[ev.kind] || ev.kind;
  if (ev.terminalGoalDir === 1) return 'Голевой удар';
  if (ev.terminalGoalDir === -1) return 'Привоз гола';
  if (ev.missedBigChance) return 'Упущ. момент';
  if (ev.costlyDefensiveError) return 'Грубая ошибка';
  if (ev.isSave) return 'Сейв (VAEP)';
  if (ev.isInterception) return 'Перехват';
  if (ev.lostPossession && ev.ratingDelta < -0.04) return 'Потеря';
  return KIND_LABELS[ev.kind] || ev.kind;
}

function badgeColors(ev) {
  if (ev.kind === 'goal' || ev.kind === 'assist' || ev.terminalGoalDir === 1) {
    return { bg: '#facc15', fg: '#2c1d02' };
  }
  if (ev.kind === 'save' || ev.isSave) {
    return { bg: '#0ea5e9', fg: '#ffffff' };
  }
  if (ev.kind === 'own_goal' || ev.missedBigChance || ev.costlyDefensiveError || ev.ratingDelta <= -0.10) {
    return { bg: '#e11d48', fg: '#ffffff' };
  }
  if (ev.ratingDelta >= 0.08) {
    return { bg: '#059669', fg: '#ffffff' };
  }
  return { bg: '#22364c', fg: '#cbd5e1' };
}

function unpackMatch(rawBytes) {
  const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
  const jsonLen = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(rawBytes.subarray(4, 4 + jsonLen)));
  const N = header.N;
  const binOff = 4 + jsonLen;
  const posView = new DataView(rawBytes.buffer, rawBytes.byteOffset + binOff, N * 14 * 2);
  const metaOff = binOff + N * 14 * 2;
  const metaView = new DataView(rawBytes.buffer, rawBytes.byteOffset + metaOff, N * 3 * 2);

  const coords = new Float32Array(N * 14);
  for (let c = 0; c < 14; c++) {
    let acc = 0;
    const base = c * N;
    for (let i = 0; i < N; i++) {
      acc += posView.getInt16((base + i) * 2, true);
      coords[i * 14 + c] = acc;
    }
  }
  const origFrame = new Int32Array(N);
  const packedFlags = new Uint16Array(N);
  const liveTicks = new Uint16Array(N);
  for (let i = 0; i < N; i++) {
    origFrame[i] = metaView.getUint16(i * 2, true);
    packedFlags[i] = metaView.getUint16((N + i) * 2, true);
    liveTicks[i] = metaView.getUint16((2 * N + i) * 2, true);
  }

  const players = header.players;
  function expandTrace(rawTr) {
    const events = rawTr.ev.map((e, idx) => {
      const p = players[e[3]];
      if (e[0] === 0) {
        const flags = e[5];
        return {
          id: 'v' + idx,
          category: 'vaep',
          frameStart: e[1],
          frameResolve: e[2],
          playerIdx: e[3],
          playerId: p.id,
          playerName: p.name,
          team: p.team,
          kind: SHORT_KIND[e[4]] || 'kick',
          isSave: Boolean(flags & 1),
          isInterception: Boolean(flags & 2),
          lostPossession: Boolean(flags & 4),
          missedBigChance: Boolean(flags & 8),
          costlyDefensiveError: Boolean(flags & 16),
          terminalGoalDir: (flags & 32) ? 1 : (flags & 64) ? -1 : 0,
          pScoreBefore: e[6] / 100,
          pScoreAfter: e[7] / 100,
          pConcedeBefore: e[8] / 100,
          pConcedeAfter: e[9] / 100,
          rawDelta: e[10] / 100,
          ratingBefore: e[11] / 100,
          ratingAfter: e[12] / 100,
          ratingDelta: e[13] / 100,
          ballX: e[14],
          ballY: e[15],
          elapsed: ''
        };
      }
      return {
        id: 'a' + idx,
        category: 'anchor',
        frameStart: e[1],
        frameResolve: e[2],
        playerIdx: e[3],
        playerId: p.id,
        playerName: p.name,
        team: p.team,
        kind: e[4],
        ratingBefore: e[5] / 100,
        ratingAfter: e[6] / 100,
        ratingDelta: e[7] / 100,
        ballX: e[8],
        ballY: e[9],
        elapsed: ''
      };
    });
    for (const ev of events) {
      const ki = bsearchLast(origFrame, f => f <= ev.frameStart);
      ev.elapsed = formatSec(liveTicks[ki] / 60);
    }
    const notable = events.filter(ev =>
      Math.abs(ev.ratingDelta) >= 0.08 || ev.category === 'anchor' || ev.missedBigChance || ev.costlyDefensiveError
    );
    const timeline = rawTr.tl.map(p => ({
      f: p[0],
      rx: [p[1]/100, p[2]/100, p[3]/100, p[4]/100, p[5]/100, p[6]/100],
      r: [p[1], p[2], p[3], p[4], p[5], p[6]].map(v => Math.round(v / 10) / 10)
    }));
    const threat = rawTr.th.map(t => [t[0], t[1] / 100, t[2] / 100]);
    return { mvp: rawTr.mvp, fin: rawTr.fin, timeline, events, notable, threat };
  }

  const goals = header.goals.map(g => {
    const ki = bsearchLast(origFrame, f => f <= g[0]);
    return {
      frame: g[0],
      scoringTeam: g[1] === 'b' ? 'blue' : 'red',
      who: g[2],
      assist: g[3],
      sb: g[4],
      sr: g[5],
      kind: g[6],
      elapsed: formatSecShort(liveTicks[ki] / 60)
    };
  });

  // Precompute chart Y bounds across NN timeline
  const nnTr = expandTrace(header.nn);
  const stTr = expandTrace(header.st);
  let minR = 5.0, maxR = 7.5;
  for (const pt of nnTr.timeline) {
    for (let p = 0; p < 6; p++) {
      if (pt.rx[p] < minR) minR = pt.rx[p];
      if (pt.rx[p] > maxR) maxR = pt.rx[p];
    }
  }
  const yMin = Math.max(1.0, Math.floor((minR - 0.35) * 2) / 2);
  const yMax = Math.min(10.0, Math.ceil((maxR + 0.35) * 2) / 2);

  // Find frames corresponding to 0:30, 1:00, 1:30, 2:00 live time for chart axis
  const timeTicks = [];
  for (const sec of [0, 30, 60, 90, 120]) {
    const targetTick = sec * 60;
    const ki = bsearchLast(liveTicks, t => t <= targetTick);
    timeTicks.push({ label: formatSecShort(sec), frame: sec === 0 ? 0 : origFrame[ki] });
  }

  return {
    meta: header.meta,
    players,
    goals,
    N,
    coords,
    origFrame,
    packedFlags,
    liveTicks,
    yMin,
    yMax,
    timeTicks,
    traces: { nn: nnTr, static: stTr }
  };
}

let DATA = null;
const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d');

function samplePos(fIdx) {
  const { coords, origFrame, packedFlags, liveTicks, N } = DATA;
  const k0 = bsearchLast(origFrame, f => f <= fIdx);
  const k1 = Math.min(N - 1, k0 + 1);
  const f0 = origFrame[k0];
  const f1 = origFrame[k1];
  const phase0 = (packedFlags[k0] >> 12) & 3;
  const scoreBlue = (packedFlags[k0] >> 9) & 7;
  const scoreRed = (packedFlags[k0] >> 6) & 7;
  const liveTick = liveTicks[k0] + (f1 > f0 && phase0 === 1 ? Math.round((liveTicks[k1] - liveTicks[k0]) * (fIdx - f0) / (f1 - f0)) : 0);
  const teleport = Math.abs(coords[k1 * 14] - coords[k0 * 14]) > 240;
  const alpha = (f1 > f0 && !teleport) ? Math.max(0, Math.min(1, (fIdx - f0) / (f1 - f0))) : 0;
  const pos = new Float32Array(14);
  for (let c = 0; c < 14; c++) {
    const a = coords[k0 * 14 + c];
    const b = coords[k1 * 14 + c];
    pos[c] = a + (b - a) * alpha;
  }
  return { pos, k0, phase0, scoreBlue, scoreRed, liveTick };
}

function getTimelineAt(trace, fIdx) {
  const tl = trace.timeline;
  return tl[bsearchLast(tl, p => p.f <= fIdx)];
}

function getThreatAt(trace, fIdx) {
  const th = trace.threat;
  if (!th.length) return [0.07, 0.07];
  const pt = th[bsearchLast(th, t => t[0] <= fIdx)];
  return [pt[1], pt[2]];
}

function getRecentPopups(trace, fIdx) {
  const evs = trace.events;
  const win = 108;
  const out = [];
  for (let i = 0; i < evs.length; i++) {
    const e = evs[i];
    if (e.frameResolve > fIdx) break;
    const age = fIdx - e.frameResolve;
    if (age > win) continue;
    if (Math.abs(e.ratingDelta) < 0.04 && e.category !== 'anchor') continue;
    out.push({ ev: e, age, progress: age / win });
  }
  return out;
}

function getLastDelta(trace, fIdx, pIdx) {
  const evs = trace.events;
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (e.frameResolve > fIdx) continue;
    if (fIdx - e.frameResolve > 120) break;
    if (e.playerIdx === pIdx && Math.abs(e.ratingDelta) >= 0.03) return e.ratingDelta;
  }
  return 0;
}

function getLiveStats(trace, fIdx) {
  const stats = Array.from({ length: 6 }, () => ({ g: 0, a: 0, s: 0, og: 0 }));
  for (let i = 0; i < trace.events.length; i++) {
    const e = trace.events[i];
    if (e.frameResolve > fIdx) break;
    if (e.category === 'anchor') {
      const st = stats[e.playerIdx];
      if (e.kind === 'goal') st.g++;
      else if (e.kind === 'assist') st.a++;
      else if (e.kind === 'save') st.s++;
      else if (e.kind === 'own_goal') st.og++;
    }
  }
  return stats;
}

function drawHeader(fIdx, scoreBlue, scoreRed) {
  const { meta, goals } = DATA;
  const x = 16, y = 12, w = 1888, h = 48;
  roundRect(ctx, x, y, w, h, 10);
  ctx.fillStyle = '#0f1c2a';
  ctx.fill();
  ctx.strokeStyle = '#1f3347';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Emblem circle
  ctx.beginPath();
  ctx.arc(x + 26, y + h / 2, 14, 0, Math.PI * 2);
  ctx.fillStyle = '#0ea5e9';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 26, y + h / 2, 8.5, 0, Math.PI * 2);
  ctx.fillStyle = '#f8fafc';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 26, y + h / 2, 3.8, 0, Math.PI * 2);
  ctx.fillStyle = '#0f172a';
  ctx.fill();

  // Title
  ctx.font = '800 19px ' + FONT_SANS;
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Мегабол · Live-аудит оценок 3×3', x + 50, y + h / 2);

  // Match pill
  const blueTier = TIER_NAMES[meta.botTags[0]] || meta.botTags[0];
  const redTier = TIER_NAMES[meta.botTags[1]] || meta.botTags[1];
  const metaTxt = 'Синие (' + blueTier + ')  ' + scoreBlue + ':' + scoreRed + '  Красные (' + redTier + ')  ·  seed ' + meta.seed;
  ctx.font = '600 13px ' + FONT_SANS;
  const mw = ctx.measureText(metaTxt).width + 24;
  roundRect(ctx, x + 392, y + 10, mw, 28, 14);
  ctx.fillStyle = '#152536';
  ctx.fill();
  ctx.strokeStyle = '#253c54';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#cbd5e1';
  ctx.fillText(metaTxt, x + 404, y + h / 2 + 0.5);

  // Live goals strip (only goals already scored)
  let gx = x + 404 + mw + 16;
  ctx.font = '700 12px ' + FONT_SANS;
  for (const g of goals) {
    if (fIdx < g.frame) continue;
    const chipTxt = g.elapsed + ' ' + g.who + (g.assist ? ' +' + g.assist : '');
    const cw = ctx.measureText(chipTxt).width + 28;
    if (gx + cw > x + w - 290) break;
    roundRect(ctx, gx, y + 11, cw, 26, 13);
    ctx.fillStyle = g.scoringTeam === 'blue' ? 'rgba(14, 116, 144, 0.38)' : 'rgba(190, 18, 60, 0.38)';
    ctx.fill();
    ctx.strokeStyle = g.scoringTeam === 'blue' ? '#38bdf8' : '#fb7185';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(gx + 12, y + 24, 4, 0, Math.PI * 2);
    ctx.fillStyle = g.scoringTeam === 'blue' ? '#38bdf8' : '#fb7185';
    ctx.fill();
    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(chipTxt, gx + 21, y + 24.5);
    gx += cw + 8;
  }

  // Right model indicator
  ctx.font = '700 13px ' + FONT_SANS;
  const nnLbl = 'Value-сеть (NN)';
  const stLbl = '· + Статика';
  const nnW = ctx.measureText(nnLbl).width;
  const stW = ctx.measureText(stLbl).width;
  const badgeW = Math.ceil(36 + nnW + 10 + stW + 14);
  const bx = x + w - badgeW - 12;
  roundRect(ctx, bx, y + 9, badgeW, 30, 8);
  ctx.fillStyle = '#132638';
  ctx.fill();
  ctx.strokeStyle = '#25435e';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(bx + 15, y + 24, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = '#4ade80';
  ctx.fill();
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(nnLbl, bx + 27, y + 24.5);
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(stLbl, bx + 27 + nnW + 10, y + 24.5);
}

function drawPitchCard(fIdx, sample, tlNN, threatNN, threatSt, popups) {
  const { players, goals, origFrame, packedFlags, meta } = DATA;
  const { pos, k0, phase0, scoreBlue, scoreRed, liveTick } = sample;
  const cx0 = 16, cy0 = 72, cw = 1320, ch = 736;

  ctx.save();
  roundRect(ctx, cx0, cy0, cw, ch, 12);
  ctx.fillStyle = '#0c211a';
  ctx.fill();
  ctx.clip();

  const hudH = 58;
  const footerH = 28;
  const pitchAreaY = cy0 + hudH;
  const pitchAreaH = ch - hudH - footerH;

  // Pitch transform
  const scale = Math.min((cw - 24) / (FIELD_W + 210), (pitchAreaH - 26) / (FIELD_H + 115));
  const ox = cx0 + (cw - FIELD_W * scale) / 2;
  const oy = pitchAreaY + (pitchAreaH - FIELD_H * scale) / 2 + 8;

  ctx.save();
  ctx.translate(ox, oy);
  ctx.scale(scale, scale);

  // Turf stripes
  const stripeW = FIELD_W / 7;
  for (let s = 0; s < 7; s++) {
    ctx.fillStyle = s % 2 === 0 ? '#2b7a44' : '#256c3c';
    ctx.fillRect(s * stripeW, 0, stripeW + 1, FIELD_H);
  }

  // Field lines
  ctx.strokeStyle = 'rgba(235, 255, 238, 0.76)';
  ctx.lineWidth = 7;
  ctx.strokeRect(0, 0, FIELD_W, FIELD_H);
  ctx.beginPath();
  ctx.moveTo(FIELD_W / 2, 0);
  ctx.lineTo(FIELD_W / 2, FIELD_H);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(FIELD_W / 2, FIELD_H / 2, 110, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeRect(0, (FIELD_H - 454) / 2, 253, 454);
  ctx.strokeRect(FIELD_W - 253, (FIELD_H - 454) / 2, 253, 454);
  ctx.strokeRect(0, (FIELD_H - 299) / 2, 159, 299);
  ctx.strokeRect(FIELD_W - 159, (FIELD_H - 299) / 2, 159, 299);
  // Center spot
  ctx.beginPath();
  ctx.arc(FIELD_W / 2, FIELD_H / 2, 10, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(235, 255, 238, 0.85)';
  ctx.fill();

  // Goals
  const drawGoal = (left) => {
    const gx = left ? -GOAL_DEPTH : FIELD_W;
    ctx.fillStyle = left ? 'rgba(56, 189, 248, 0.16)' : 'rgba(251, 113, 133, 0.16)';
    ctx.fillRect(gx, GOAL_TOP, GOAL_DEPTH, GOAL_BOTTOM - GOAL_TOP);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.30)';
    ctx.lineWidth = 2;
    for (let x = gx + 18; x < gx + GOAL_DEPTH; x += 20) {
      ctx.beginPath(); ctx.moveTo(x, GOAL_TOP); ctx.lineTo(x, GOAL_BOTTOM); ctx.stroke();
    }
    for (let y = GOAL_TOP + 22; y < GOAL_BOTTOM; y += 26) {
      ctx.beginPath(); ctx.moveTo(gx, y); ctx.lineTo(gx + GOAL_DEPTH, y); ctx.stroke();
    }
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 7;
    ctx.strokeRect(gx, GOAL_TOP, GOAL_DEPTH, GOAL_BOTTOM - GOAL_TOP);
  };
  drawGoal(true);
  drawGoal(false);

  // Subtle ball motion trail (last 8 frames)
  const trailPts = [];
  for (let back = 8; back >= 1; back -= 2) {
    const tf = Math.max(0, fIdx - back);
    const sp = samplePos(tf);
    if (Math.hypot(sp.pos[0] - pos[0], sp.pos[1] - pos[1]) < 260) {
      trailPts.push({ x: sp.pos[0], y: sp.pos[1], a: (10 - back) / 16 });
    }
  }
  for (const tp of trailPts) {
    ctx.beginPath();
    ctx.arc(tp.x, tp.y, BALL_R * (0.45 + tp.a * 0.65), 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, ' + (tp.a * 0.28).toFixed(3) + ')';
    ctx.fill();
  }

  // Recent kick flash
  const kickFlash = new Array(6).fill(-1);
  for (let ki = k0; ki >= 0 && fIdx - origFrame[ki] <= 12; ki--) {
    const mask = packedFlags[ki] & 63;
    if (!mask) continue;
    const age = (fIdx - origFrame[ki]) / 12;
    for (let i = 0; i < 6; i++) {
      if ((mask & (1 << i)) && kickFlash[i] < 0) kickFlash[i] = age;
    }
  }

  const activeActors = new Map();
  for (const p of popups) {
    if (p.age <= 36) activeActors.set(p.ev.playerIdx, p.ev.ratingDelta);
  }

  // 6 Players
  for (let i = 0; i < 6; i++) {
    const pm = players[i];
    const px = pos[2 + i * 2];
    const py = pos[3 + i * 2];
    const isBlue = pm.team === 'blue';

    // Shadow
    ctx.fillStyle = 'rgba(6, 20, 10, 0.38)';
    ctx.beginPath();
    ctx.ellipse(px + 2, py + 7, PLAYER_R * 0.98, PLAYER_R * 0.85, 0, 0, Math.PI * 2);
    ctx.fill();

    // Active event halo
    const ad = activeActors.get(i);
    if (ad !== undefined) {
      ctx.beginPath();
      ctx.arc(px, py, PLAYER_R + 10, 0, Math.PI * 2);
      ctx.strokeStyle = ad >= 0 ? '#4ade80' : '#f87171';
      ctx.lineWidth = 5.5;
      ctx.stroke();
    }

    // Kick wave
    if (kickFlash[i] >= 0) {
      const pr = kickFlash[i];
      ctx.beginPath();
      ctx.arc(px, py, PLAYER_R + 10 + pr * 24, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(253, 224, 71, ' + ((1 - pr) * 0.88).toFixed(3) + ')';
      ctx.lineWidth = 5.5;
      ctx.stroke();
    }

    // Body disc
    const grad = ctx.createRadialGradient(px - 10, py - 10, 4, px, py, PLAYER_R);
    if (isBlue) {
      grad.addColorStop(0, '#60a5fa');
      grad.addColorStop(1, '#1d4ed8');
    } else {
      grad.addColorStop(0, '#fb7185');
      grad.addColorStop(1, '#be123c');
    }
    ctx.beginPath();
    ctx.arc(px, py, PLAYER_R, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 5;
    ctx.strokeStyle = isBlue ? '#bae6fd' : '#fecdd3';
    ctx.stroke();

    // Initials
    ctx.font = '800 17px ' + FONT_SANS;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(pm.name.slice(0, 3).toUpperCase(), px, py + 1);

    // Defender badge
    if (pm.role === 'defender') {
      const dx = px + PLAYER_R * 0.72;
      const dy = py - PLAYER_R * 0.72;
      ctx.beginPath();
      ctx.arc(dx, dy, 13.5, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.font = '800 13px ' + FONT_SANS;
      ctx.fillStyle = '#fde047';
      ctx.fillText('D', dx, dy + 1);
    }

    // Nameplate below
    ctx.font = '700 17px ' + FONT_SANS;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 4.5;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(7, 17, 12, 0.92)';
    ctx.strokeText(pm.name, px, py + PLAYER_R + 6);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(pm.name, px, py + PLAYER_R + 6);
  }

  // Ball
  const bx = pos[0], by = pos[1];
  ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
  ctx.beginPath();
  ctx.ellipse(bx + 2, by + 5, BALL_R, BALL_R * 0.8, 0, 0, Math.PI * 2);
  ctx.fill();
  const bGrad = ctx.createRadialGradient(bx - 4, by - 5, 2, bx, by, BALL_R);
  bGrad.addColorStop(0, '#ffffff');
  bGrad.addColorStop(0.75, '#e2e8f0');
  bGrad.addColorStop(1, '#94a3b8');
  ctx.beginPath();
  ctx.arc(bx, by, BALL_R, 0, Math.PI * 2);
  ctx.fillStyle = bGrad;
  ctx.fill();
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.8;
  ctx.stroke();

  // Live Rating Badges above every player
  for (let i = 0; i < 6; i++) {
    const px = pos[2 + i * 2];
    const py = pos[3 + i * 2];
    const rVal = tlNN.r[i];
    const st = ratingStyle(rVal);
    const bw = 64, bh = 29;
    const rx = px - bw / 2;
    const ry = Math.max(-42, py - PLAYER_R - bh - 10);
    roundRect(ctx, rx, ry, bw, bh, 8);
    ctx.fillStyle = st.bg;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(9, 17, 24, 0.92)';
    ctx.stroke();
    ctx.font = '900 18.5px ' + FONT_SANS;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = st.fg;
    ctx.fillText(rVal.toFixed(1), px, ry + bh / 2 + 1);
  }

  // Floating +/- delta popups (clamped cleanly inside visible pitch frame with 2D de-overlap)
  if (popups.length) {
    const stack = new Map();
    const placed = [];
    for (let i = popups.length - 1; i >= 0; i--) {
      const { ev, progress } = popups[i];
      const pIdx = ev.playerIdx;
      const slot = stack.get(pIdx) || 0;
      if (slot >= 2) continue;
      stack.set(pIdx, slot + 1);

      const sign = ev.ratingDelta >= 0 ? '+' : '';
      const txt = sign + ev.ratingDelta.toFixed(2) + ' ' + eventLabel(ev);
      ctx.font = '800 16.5px ' + FONT_SANS;
      const tw = ctx.measureText(txt).width + 20;
      const th = 29;
      const rawPx = pos[2 + pIdx * 2];
      let px = Math.max(-72 + tw / 2, Math.min(FIELD_W + 72 - tw / 2, rawPx));
      let py = Math.max(-44, pos[3 + pIdx * 2] - PLAYER_R - 50 - slot * 32 - progress * 36);

      // Nudge upward if overlapping an already-placed popup in tight scrambles
      for (let tries = 0; tries < 5; tries++) {
        const hit = placed.find(b => Math.abs(b.x - px) < (b.w + tw) / 2 + 4 && Math.abs(b.y - py) < th + 3);
        if (!hit) break;
        if (py - (th + 4) >= -44) py -= (th + 4);
        else px = Math.max(-72 + tw / 2, Math.min(FIELD_W + 72 - tw / 2, px + (px > FIELD_W / 2 ? -tw * 0.65 : tw * 0.65)));
      }
      placed.push({ x: px, y: py, w: tw });

      const alphaP = progress < 0.72 ? 1 : Math.max(0, 1 - (progress - 0.72) / 0.28);
      ctx.save();
      ctx.globalAlpha = alphaP;
      roundRect(ctx, px - tw / 2, py - th / 2, tw, th, 8);
      ctx.fillStyle = ev.ratingDelta >= 0 ? 'rgba(6, 78, 59, 0.96)' : 'rgba(127, 29, 29, 0.96)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = ev.ratingDelta >= 0 ? '#4ade80' : '#f87171';
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(txt, px, py + 1);
      ctx.restore();
    }
  }

  ctx.restore();

  // Top Pitch HUD Bar (Scoreboard + 8s Goal Probability NN + Static tick)
  ctx.fillStyle = 'rgba(11, 20, 30, 0.96)';
  ctx.fillRect(cx0, cy0, cw, hudH);
  ctx.strokeStyle = '#1e3246';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(cx0, cy0 + hudH); ctx.lineTo(cx0 + cw, cy0 + hudH); ctx.stroke();

  const midX = cx0 + cw / 2;
  const remSec = Math.max(0, meta.seconds - liveTick / 60);
  const mm = Math.floor(remSec / 60);
  const ss = String(Math.floor(remSec % 60)).padStart(2, '0');
  const pTxt = phase0 === 0 ? 'СТАРТ' : phase0 === 2 ? 'ГОЛ!' : phase0 === 3 ? 'ФИНИШ' : (mm + ':' + ss);

  const pillW = 220;
  roundRect(ctx, midX - pillW / 2, cy0 + 8, pillW, hudH - 16, 10);
  ctx.fillStyle = '#152435';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.textBaseline = 'middle';
  ctx.font = '900 22px ' + FONT_SANS;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#38bdf8';
  ctx.fillText(String(scoreBlue), midX - 48, cy0 + hudH / 2 + 1);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#fb7185';
  ctx.fillText(String(scoreRed), midX + 48, cy0 + hudH / 2 + 1);
  ctx.textAlign = 'center';
  ctx.font = '800 15px ' + FONT_MONO;
  ctx.fillStyle = phase0 === 2 ? '#facc15' : '#e2e8f0';
  ctx.fillText(pTxt, midX, cy0 + hudH / 2 + 1);

  // 8s Goal Threat Bars (Blue left, Red right)
  const [pB, pR] = threatNN;
  const [pBSt, pRSt] = threatSt;
  const barW = 460;
  const barH = 10;
  const barY = cy0 + 37;
  const lblY = cy0 + 19;

  // Blue P(8s)
  const bRight = midX - pillW / 2 - 22;
  const bLeft = bRight - barW;
  ctx.textAlign = 'right';
  ctx.font = '800 13px ' + FONT_SANS;
  ctx.fillStyle = '#7dd3fc';
  ctx.fillText('Синие P(8с): ' + (pB * 100).toFixed(0) + '%', bRight, lblY);
  ctx.textAlign = 'left';
  ctx.font = '600 11.5px ' + FONT_SANS;
  ctx.fillStyle = '#64748b';
  ctx.fillText('Статика: ' + (pBSt * 100).toFixed(0) + '%', bLeft, lblY);
  roundRect(ctx, bLeft, barY, barW, barH, 5);
  ctx.fillStyle = '#1e293b';
  ctx.fill();
  const bFill = Math.max(3, Math.min(barW, pB * barW));
  roundRect(ctx, bRight - bFill, barY, bFill, barH, 5);
  ctx.fillStyle = '#38bdf8';
  ctx.fill();
  // Static marker tick on Blue bar
  const bTickX = bRight - Math.min(barW - 1, Math.max(1, pBSt * barW));
  ctx.fillStyle = 'rgba(248, 250, 252, 0.78)';
  ctx.fillRect(bTickX - 1, barY - 2, 2, barH + 4);

  // Red P(8s)
  const rLeft = midX + pillW / 2 + 22;
  const rRight = rLeft + barW;
  ctx.textAlign = 'left';
  ctx.font = '800 13px ' + FONT_SANS;
  ctx.fillStyle = '#fda4af';
  ctx.fillText('Красные P(8с): ' + (pR * 100).toFixed(0) + '%', rLeft, lblY);
  ctx.textAlign = 'right';
  ctx.font = '600 11.5px ' + FONT_SANS;
  ctx.fillStyle = '#64748b';
  ctx.fillText('Статика: ' + (pRSt * 100).toFixed(0) + '%', rRight, lblY);
  roundRect(ctx, rLeft, barY, barW, barH, 5);
  ctx.fillStyle = '#1e293b';
  ctx.fill();
  const rFill = Math.max(3, Math.min(barW, pR * barW));
  roundRect(ctx, rLeft, barY, rFill, barH, 5);
  ctx.fillStyle = '#fb7185';
  ctx.fill();
  // Static marker tick on Red bar
  const rTickX = rLeft + Math.min(barW - 1, Math.max(1, pRSt * barW));
  ctx.fillStyle = 'rgba(248, 250, 252, 0.78)';
  ctx.fillRect(rTickX - 1, barY - 2, 2, barH + 4);

  // Goal Banner inside pitch
  for (const g of goals) {
    if (fIdx >= g.frame && fIdx <= g.frame + 135) {
      const aTxt = g.assist ? ('  ·  пас: ' + g.assist) : '';
      const text = g.kind === 'own_goal'
        ? ('АВТОГОЛ (' + g.who + ')  ·  ' + g.sb + ':' + g.sr)
        : ('ГОЛ!  ' + g.who + aTxt + '  ·  ' + g.sb + ':' + g.sr);
      ctx.font = '800 17px ' + FONT_SANS;
      const tw = ctx.measureText(text).width + 36;
      roundRect(ctx, midX - tw / 2, cy0 + hudH + 10, tw, 36, 9);
      ctx.fillStyle = g.scoringTeam === 'blue' ? 'rgba(3, 105, 161, 0.95)' : 'rgba(190, 18, 60, 0.95)';
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, midX, cy0 + hudH + 29);
      break;
    }
  }

  // Bottom Progress Strip
  const fy = cy0 + ch - footerH;
  ctx.fillStyle = 'rgba(11, 20, 30, 0.96)';
  ctx.fillRect(cx0, fy, cw, footerH);
  ctx.strokeStyle = '#1e3246';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(cx0, fy); ctx.lineTo(cx0 + cw, fy); ctx.stroke();

  const liveSec = liveTick / 60;
  ctx.font = '700 12px ' + FONT_MONO;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#e2e8f0';
  ctx.fillText(formatSec(liveSec) + ' / ' + Math.floor(meta.seconds / 60) + ':00', cx0 + 14, fy + footerH / 2 + 0.5);

  const trackX = cx0 + 126;
  const trackW = cw - 246;
  const trackY = fy + footerH / 2 - 3;
  roundRect(ctx, trackX, trackY, trackW, 6, 3);
  ctx.fillStyle = '#1e293b';
  ctx.fill();
  const frac = fIdx / Math.max(1, meta.totalFrames - 1);
  roundRect(ctx, trackX, trackY, Math.max(4, trackW * frac), 6, 3);
  ctx.fillStyle = '#38bdf8';
  ctx.fill();

  for (const g of goals) {
    if (fIdx < g.frame) continue;
    const gx = trackX + (g.frame / Math.max(1, meta.totalFrames - 1)) * trackW;
    ctx.beginPath();
    ctx.arc(gx, fy + footerH / 2, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = g.scoringTeam === 'blue' ? '#38bdf8' : '#fb7185';
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  // Playhead dot
  ctx.beginPath();
  ctx.arc(trackX + trackW * frac, fy + footerH / 2, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = '#fde047';
  ctx.fill();

  ctx.font = '600 11.5px ' + FONT_SANS;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748b';
  ctx.fillText('1× · 30 FPS · HD', cx0 + cw - 14, fy + footerH / 2 + 0.5);

  ctx.restore();
  // Outer card border
  roundRect(ctx, cx0, cy0, cw, ch, 12);
  ctx.strokeStyle = '#1f3347';
  ctx.lineWidth = 1.5;
  ctx.stroke();
}

function drawChartCard(fIdx, traceNN, tlNN) {
  const { players, goals, meta, yMin, yMax, timeTicks } = DATA;
  const cx0 = 16, cy0 = 820, cw = 1320, ch = 248;

  roundRect(ctx, cx0, cy0, cw, ch, 12);
  ctx.fillStyle = '#0f1c2a';
  ctx.fill();
  ctx.strokeStyle = '#1f3347';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Header + inline legend
  ctx.font = '700 14px ' + FONT_SANS;
  ctx.fillStyle = '#f1f5f9';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('Динамика оценок всех 6 игроков (1.0 – 10.0 · Value-сеть NN)', cx0 + 16, cy0 + 21);

  let lx = cx0 + cw - 16;
  ctx.font = '600 12px ' + FONT_SANS;
  ctx.textAlign = 'right';
  for (let i = 5; i >= 0; i--) {
    const name = players[i].name;
    const nw = ctx.measureText(name).width;
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText(name, lx, cy0 + 21);
    ctx.beginPath();
    ctx.arc(lx - nw - 8, cy0 + 21, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = PLAYER_COLORS[i];
    ctx.fill();
    lx -= nw + 26;
    if (i === 3) {
      ctx.fillStyle = '#334155';
      ctx.fillRect(lx + 4, cy0 + 14, 1.5, 14);
      lx -= 10;
    }
  }

  const padL = 42, padR = 54, padT = 40, padB = 26;
  const px0 = cx0 + padL;
  const py0 = cy0 + padT;
  const pw = cw - padL - padR;
  const ph = ch - padT - padB;
  const totalFrames = meta.totalFrames;
  const xOf = f => px0 + (f / Math.max(1, totalFrames - 1)) * pw;
  const yOf = r => py0 + (1 - (r - yMin) / Math.max(0.5, yMax - yMin)) * ph;

  // Horizontal grid + Y labels
  ctx.font = '600 11.5px ' + FONT_MONO;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let v = Math.ceil(yMin); v <= Math.floor(yMax); v++) {
    const y = yOf(v);
    ctx.strokeStyle = v === 6 ? 'rgba(255, 255, 255, 0.30)' : 'rgba(148, 179, 206, 0.12)';
    ctx.lineWidth = v === 6 ? 1.4 : 1;
    ctx.setLineDash(v === 6 ? [5, 4] : []);
    ctx.beginPath(); ctx.moveTo(px0, y); ctx.lineTo(px0 + pw, y); ctx.stroke();
    ctx.fillStyle = v === 6 ? '#cbd5e1' : '#64748b';
    ctx.fillText(v.toFixed(1), px0 - 7, y);
  }
  ctx.setLineDash([]);

  // Vertical time grid + X labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.font = '600 11px ' + FONT_MONO;
  for (const tt of timeTicks) {
    const x = xOf(tt.frame);
    ctx.strokeStyle = 'rgba(148, 179, 206, 0.09)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, py0); ctx.lineTo(x, py0 + ph); ctx.stroke();
    ctx.fillStyle = '#64748b';
    ctx.fillText(tt.label, x, py0 + ph + 6);
  }

  // Goal vertical lines (for goals scored up to fIdx)
  for (const g of goals) {
    if (fIdx < g.frame) continue;
    const gx = xOf(g.frame);
    ctx.strokeStyle = g.scoringTeam === 'blue' ? 'rgba(56, 189, 248, 0.45)' : 'rgba(251, 113, 133, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(gx, py0); ctx.lineTo(gx, py0 + ph); ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(gx, py0 + ph, 4, 0, Math.PI * 2);
    ctx.fillStyle = g.scoringTeam === 'blue' ? '#38bdf8' : '#fb7185';
    ctx.fill();
  }

  // 6 Player rating lines up to fIdx
  const tl = traceNN.timeline;
  const lastIdx = bsearchLast(tl, pt => pt.f <= fIdx);
  const curX = xOf(fIdx);
  for (let p = 0; p < 6; p++) {
    ctx.beginPath();
    for (let i = 0; i <= lastIdx; i++) {
      const x = xOf(tl[i].f);
      const y = yOf(tl[i].rx[p]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.lineTo(curX, yOf(tlNN.rx[p]));
    ctx.strokeStyle = PLAYER_COLORS[p];
    ctx.lineWidth = 2.3;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  // Playhead vertical line
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(curX, py0); ctx.lineTo(curX, py0 + ph); ctx.stroke();

  // Current dots + de-overlapped live numeric tags on right margin
  const tags = [];
  for (let p = 0; p < 6; p++) {
    const y = yOf(tlNN.rx[p]);
    ctx.beginPath();
    ctx.arc(curX, y, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = PLAYER_COLORS[p];
    ctx.fill();
    ctx.strokeStyle = '#0f1c2a';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    tags.push({ p, rawY: y, y, val: tlNN.r[p] });
  }
  tags.sort((a, b) => a.y - b.y);
  const minGap = 15;
  for (let i = 1; i < tags.length; i++) {
    if (tags[i].y < tags[i - 1].y + minGap) tags[i].y = tags[i - 1].y + minGap;
  }
  for (let i = tags.length - 1; i >= 0; i--) {
    if (tags[i].y > py0 + ph - 4) tags[i].y = py0 + ph - 4;
    if (i > 0 && tags[i - 1].y > tags[i].y - minGap) tags[i - 1].y = tags[i].y - minGap;
  }
  ctx.font = '800 11.5px ' + FONT_MONO;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const t of tags) {
    ctx.fillStyle = PLAYER_COLORS[t.p];
    ctx.fillText(t.val.toFixed(1), px0 + pw + 8, t.y);
  }
}

function drawPlayersSidebar(fIdx, traceNN, tlNN, tlSt, liveStats) {
  const { players } = DATA;
  const cx0 = 1348, cy0 = 72, cw = 556, ch = 468;

  roundRect(ctx, cx0, cy0, cw, ch, 12);
  ctx.fillStyle = '#0f1c2a';
  ctx.fill();
  ctx.strokeStyle = '#1f3347';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // Header
  ctx.font = '800 12px ' + FONT_SANS;
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('ОЦЕНКИ ИГРОКОВ (LIVE)', cx0 + 16, cy0 + 21);

  ctx.textAlign = 'center';
  ctx.font = '700 11px ' + FONT_SANS;
  ctx.fillStyle = '#64748b';
  ctx.fillText('Сдвиг Δ', cx0 + cw - 178, cy0 + 21);
  ctx.fillText('Статика', cx0 + cw - 110, cy0 + 21);
  ctx.fillStyle = '#7dd3fc';
  ctx.fillText('NN', cx0 + cw - 42, cy0 + 21);

  let bestI = 0;
  for (let i = 1; i < 6; i++) if (tlNN.rx[i] > tlNN.rx[bestI]) bestI = i;

  let rowY = cy0 + 40;
  for (let i = 0; i < 6; i++) {
    if (i === 3) {
      ctx.strokeStyle = '#1e3246';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx0 + 14, rowY + 2); ctx.lineTo(cx0 + cw - 14, rowY + 2); ctx.stroke();
      rowY += 8;
    }
    const p = players[i];
    const rNN = tlNN.r[i];
    const rSt = tlSt.r[i];
    const stNN = ratingStyle(rNN);
    const stSt = ratingStyle(rSt);
    const ld = getLastDelta(traceNN, fIdx, i);
    const ls = liveStats[i];
    const rowH = 62;
    const rx = cx0 + 12, rw = cw - 24;

    roundRect(ctx, rx, rowY, rw, rowH, 9);
    ctx.fillStyle = p.team === 'blue' ? 'rgba(14, 52, 94, 0.42)' : 'rgba(94, 18, 32, 0.40)';
    ctx.fill();
    ctx.strokeStyle = Math.abs(ld) >= 0.06 ? (ld > 0 ? 'rgba(74, 222, 128, 0.55)' : 'rgba(248, 113, 113, 0.55)') : '#1e3246';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Player color stripe
    roundRect(ctx, rx + 9, rowY + 10, 6, rowH - 20, 3);
    ctx.fillStyle = PLAYER_COLORS[i];
    ctx.fill();

    // Name + role + MVP
    let nx = rx + 24;
    ctx.font = '800 15px ' + FONT_SANS;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(p.name, nx, rowY + 22);
    nx += ctx.measureText(p.name).width + 8;

    if (p.role === 'defender') {
      roundRect(ctx, nx, rowY + 13, 22, 18, 5);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.font = '800 11px ' + FONT_SANS;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#fde047';
      ctx.fillText('D', nx + 11, rowY + 22.5);
      nx += 28;
    }
    if (fIdx > 60 && i === bestI) {
      roundRect(ctx, nx, rowY + 13, 46, 18, 5);
      ctx.fillStyle = '#facc15';
      ctx.fill();
      ctx.font = '900 10.5px ' + FONT_SANS;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#2c1d02';
      ctx.fillText('★ MVP', nx + 23, rowY + 22.5);
    }

    // Sub line: live G / A / S
    ctx.font = '600 12px ' + FONT_MONO;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    const statsTxt = 'Г:' + ls.g + '  П:' + ls.a + '  С:' + ls.s + (ls.og ? ('  АГ:' + ls.og) : '');
    ctx.fillText(statsTxt, rx + 24, rowY + 44);

    // Recent delta
    if (Math.abs(ld) >= 0.03) {
      ctx.font = '800 13.5px ' + FONT_MONO;
      ctx.textAlign = 'right';
      ctx.fillStyle = ld > 0 ? '#34d399' : '#fb7185';
      ctx.fillText((ld >= 0 ? '+' : '') + ld.toFixed(2), rx + rw - 144, rowY + rowH / 2 + 0.5);
    }

    // Static live rating compact pill
    const sx = rx + rw - 130;
    roundRect(ctx, sx, rowY + 16, 52, 30, 7);
    ctx.fillStyle = '#132232';
    ctx.fill();
    ctx.strokeStyle = stSt.bg;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.font = '800 14px ' + FONT_MONO;
    ctx.textAlign = 'center';
    ctx.fillStyle = stSt.bg;
    ctx.fillText(rSt.toFixed(1), sx + 26, rowY + 31.5);

    // NN live rating prominent pill
    const px = rx + rw - 68;
    roundRect(ctx, px, rowY + 13, 58, 36, 8);
    ctx.fillStyle = stNN.bg;
    ctx.fill();
    ctx.font = '900 17.5px ' + FONT_MONO;
    ctx.textAlign = 'center';
    ctx.fillStyle = stNN.fg;
    ctx.fillText(rNN.toFixed(1), px + 29, rowY + 31.5);

    rowY += rowH + 6;
  }
}

function drawEventsLog(fIdx, traceNN) {
  const cx0 = 1348, cy0 = 552, cw = 556, ch = 516;
  roundRect(ctx, cx0, cy0, cw, ch, 12);
  ctx.fillStyle = '#0f1c2a';
  ctx.fill();
  ctx.strokeStyle = '#1f3347';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const notable = traceNN.notable;
  const resolved = [];
  for (let i = 0; i < notable.length; i++) {
    if (notable[i].frameResolve <= fIdx) resolved.push(notable[i]);
  }

  // Header
  ctx.font = '800 12px ' + FONT_SANS;
  ctx.fillStyle = '#94a3b8';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('ЛОГ ЗАМЕТНЫХ СДВИГОВ ОЦЕНКИ (Δ)', cx0 + 16, cy0 + 21);

  ctx.font = '700 12px ' + FONT_MONO;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748b';
  ctx.fillText(resolved.length + ' / ' + notable.length, cx0 + cw - 16, cy0 + 21);

  if (!resolved.length) {
    ctx.font = '600 13px ' + FONT_SANS;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#64748b';
    ctx.fillText('Ожидание первого игрового действия…', cx0 + cw / 2, cy0 + ch / 2);
    return;
  }

  // Show latest 7 events, newest on top
  const maxRows = 7;
  const visible = resolved.slice(-maxRows).reverse();
  let ry = cy0 + 40;
  const rowH = 61;
  const rx = cx0 + 12;
  const rw = cw - 24;

  for (let i = 0; i < visible.length; i++) {
    const ev = visible[i];
    const isActive = fIdx >= ev.frameStart - 45 && fIdx <= ev.frameResolve + 55;
    roundRect(ctx, rx, ry, rw, rowH, 9);
    ctx.fillStyle = isActive ? 'rgba(20, 44, 68, 0.92)' : 'rgba(13, 25, 38, 0.72)';
    ctx.fill();
    ctx.strokeStyle = isActive ? '#38bdf8' : '#1b2e42';
    ctx.lineWidth = isActive ? 1.8 : 1;
    ctx.stroke();

    // Timestamp
    ctx.font = '700 12px ' + FONT_MONO;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isActive ? '#e2e8f0' : '#64748b';
    ctx.fillText(ev.elapsed, rx + 10, ry + 21);

    // Player name + action badge
    const nameX = rx + 62;
    ctx.font = '800 13.5px ' + FONT_SANS;
    ctx.fillStyle = ev.team === 'blue' ? '#38bdf8' : '#fb7185';
    ctx.fillText(ev.playerName, nameX, ry + 21);
    const nw = ctx.measureText(ev.playerName).width;

    const lbl = eventLabel(ev);
    const bc = badgeColors(ev);
    ctx.font = '800 11px ' + FONT_SANS;
    const bw = ctx.measureText(lbl).width + 14;
    roundRect(ctx, nameX + nw + 8, ry + 11, bw, 20, 5);
    ctx.fillStyle = bc.bg;
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = bc.fg;
    ctx.fillText(lbl, nameX + nw + 8 + bw / 2, ry + 21.5);

    // Sub telemetry line
    const sub = ev.category === 'vaep'
      ? ('Pзаб ' + (ev.pScoreBefore * 100).toFixed(0) + '→' + (ev.pScoreAfter * 100).toFixed(0) + '%  ·  Pпр ' +
         (ev.pConcedeBefore * 100).toFixed(0) + '→' + (ev.pConcedeAfter * 100).toFixed(0) + '%  ·  ΔV ' +
         (ev.rawDelta >= 0 ? '+' : '') + ev.rawDelta.toFixed(2))
      : ('Якорное событие · ' + (KIND_LABELS[ev.kind] || ev.kind));
    ctx.font = '600 11.5px ' + FONT_MONO;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(sub, nameX, ry + 44);

    // Right delta + rating transition
    const sign = ev.ratingDelta >= 0 ? '+' : '';
    ctx.font = '900 14.5px ' + FONT_MONO;
    ctx.textAlign = 'right';
    ctx.fillStyle = ev.ratingDelta > 0.005 ? '#34d399' : ev.ratingDelta < -0.005 ? '#fb7185' : '#94a3b8';
    ctx.fillText(sign + ev.ratingDelta.toFixed(2), rx + rw - 10, ry + 21);

    ctx.font = '600 11.5px ' + FONT_MONO;
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(ev.ratingBefore.toFixed(1) + '→' + ev.ratingAfter.toFixed(1), rx + rw - 10, ry + 44);

    ry += rowH + 6;
  }
}

function drawSummaryOverlay(alpha) {
  if (alpha <= 0) return;
  const { meta, players, goals, traces } = DATA;
  const nnFin = traces.nn.fin;
  const stFin = traces.static.fin;
  const nnMvp = traces.nn.mvp;

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = 'rgba(4, 10, 18, 0.84)';
  ctx.fillRect(0, 0, W, H);

  const mw = 1520, mh = 660;
  const mx = (W - mw) / 2;
  const my = (H - mh) / 2;
  roundRect(ctx, mx, my, mw, mh, 18);
  ctx.fillStyle = '#0f1c2a';
  ctx.fill();
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.stroke();

  // Header
  const blueTier = TIER_NAMES[meta.botTags[0]] || meta.botTags[0];
  const redTier = TIER_NAMES[meta.botTags[1]] || meta.botTags[1];
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 30px ' + FONT_SANS;
  ctx.fillStyle = '#f8fafc';
  ctx.fillText('ИТОГИ МАТЧА  ·  Синие ' + meta.score.blue + ' : ' + meta.score.red + ' Красные', W / 2, my + 46);
  ctx.font = '600 15px ' + FONT_SANS;
  ctx.fillStyle = '#94a3b8';
  ctx.fillText('3×3  ·  ' + blueTier + ' vs ' + redTier + '  ·  2:00  ·  seed ' + meta.seed + '  ·  Сравнение Value-сеть (NN) и Статика', W / 2, my + 78);

  // Table columns
  const cols = [
    { label: 'Игрок', x: mx + 44, align: 'left' },
    { label: 'Голы', x: mx + 410, align: 'center' },
    { label: 'Пасы', x: mx + 495, align: 'center' },
    { label: 'Сейвы', x: mx + 585, align: 'center' },
    { label: 'Перехв.', x: mx + 685, align: 'center' },
    { label: 'Продвиж.', x: mx + 815, align: 'center' },
    { label: 'Моменты', x: mx + 935, align: 'center' },
    { label: 'Защита', x: mx + 1055, align: 'center' },
    { label: 'Ошибки', x: mx + 1175, align: 'center' },
    { label: 'Статика', x: mx + 1315, align: 'center' },
    { label: 'NN (Итог)', x: mx + 1435, align: 'center' }
  ];

  const thY = my + 122;
  ctx.font = '800 13px ' + FONT_SANS;
  ctx.fillStyle = '#94a3b8';
  for (const c of cols) {
    ctx.textAlign = c.align;
    ctx.fillText(c.label, c.x, thY);
  }
  ctx.strokeStyle = '#243a50';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(mx + 30, thY + 18); ctx.lineTo(mx + mw - 30, thY + 18); ctx.stroke();

  let ry = thY + 30;
  const fmtB = v => (v >= 0 ? '+' : '') + v.toFixed(2);
  for (let i = 0; i < 6; i++) {
    if (i === 3) ry += 10;
    const p = players[i];
    const fn = nnFin[i]; // [finalR, G, A, Sv, Int, OG, prog, ch, def, mist]
    const fs = stFin[i];
    const rowH = 62;
    roundRect(ctx, mx + 30, ry, mw - 60, rowH, 10);
    ctx.fillStyle = p.team === 'blue' ? 'rgba(16, 78, 139, 0.45)' : 'rgba(128, 22, 29, 0.45)';
    ctx.fill();
    ctx.strokeStyle = p.id === nnMvp ? '#facc15' : '#22384f';
    ctx.lineWidth = p.id === nnMvp ? 2 : 1;
    ctx.stroke();

    // Color dot + Name + role + MVP
    const cy = ry + rowH / 2;
    roundRect(ctx, mx + 44, ry + 14, 6, rowH - 28, 3);
    ctx.fillStyle = PLAYER_COLORS[i];
    ctx.fill();
    let nx = mx + 60;
    ctx.font = '800 18px ' + FONT_SANS;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(p.name, nx, cy);
    nx += ctx.measureText(p.name).width + 10;
    if (p.role === 'defender') {
      roundRect(ctx, nx, cy - 10, 24, 20, 5);
      ctx.fillStyle = '#0f172a'; ctx.fill();
      ctx.strokeStyle = '#fde047'; ctx.lineWidth = 1.4; ctx.stroke();
      ctx.font = '800 12px ' + FONT_SANS; ctx.textAlign = 'center'; ctx.fillStyle = '#fde047';
      ctx.fillText('D', nx + 12, cy + 0.5);
      nx += 30;
    }
    if (p.id === nnMvp) {
      roundRect(ctx, nx, cy - 11, 56, 22, 6);
      ctx.fillStyle = '#facc15'; ctx.fill();
      ctx.font = '900 12px ' + FONT_SANS; ctx.textAlign = 'center'; ctx.fillStyle = '#2c1d02';
      ctx.fillText('★ MVP', nx + 28, cy + 0.5);
    }

    // Counts
    ctx.font = '700 17px ' + FONT_MONO;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f1f5f9';
    ctx.fillText(String(fn[1]), cols[1].x, cy);
    ctx.fillText(String(fn[2]), cols[2].x, cy);
    ctx.fillText(String(fn[3]), cols[3].x, cy);
    ctx.fillText(String(fn[4]), cols[4].x, cy);

    // Breakdown (NN)
    ctx.font = '700 15px ' + FONT_MONO;
    ctx.fillStyle = '#7dd3fc'; ctx.fillText(fmtB(fn[6]), cols[5].x, cy);
    ctx.fillStyle = '#4ade80'; ctx.fillText(fmtB(fn[7]), cols[6].x, cy);
    ctx.fillStyle = '#a7f3d0'; ctx.fillText(fmtB(fn[8]), cols[7].x, cy);
    ctx.fillStyle = '#fca5a5'; ctx.fillText(fmtB(fn[9]), cols[8].x, cy);

    // Static pill
    const stSt = ratingStyle(fs[0]);
    roundRect(ctx, cols[9].x - 32, cy - 17, 64, 34, 8);
    ctx.fillStyle = '#132232'; ctx.fill();
    ctx.strokeStyle = stSt.bg; ctx.lineWidth = 1.8; ctx.stroke();
    ctx.font = '800 17px ' + FONT_MONO; ctx.fillStyle = stSt.bg;
    ctx.fillText(fs[0].toFixed(1), cols[9].x, cy + 1);

    // NN final pill
    const stNN = ratingStyle(fn[0]);
    roundRect(ctx, cols[10].x - 36, cy - 20, 72, 40, 9);
    ctx.fillStyle = stNN.bg; ctx.fill();
    ctx.font = '900 20px ' + FONT_MONO; ctx.fillStyle = stNN.fg;
    ctx.fillText(fn[0].toFixed(1), cols[10].x, cy + 1);

    ry += rowH + 8;
  }

  // Goals strip at bottom of modal
  const gy = my + mh - 42;
  ctx.font = '700 14px ' + FONT_SANS;
  const chips = goals.map(g => ({
    team: g.scoringTeam,
    text: g.elapsed + ' · ' + g.who + (g.assist ? (' (+' + g.assist + ')') : '') + ' · ' + g.sb + ':' + g.sr
  }));
  const widths = chips.map(c => ctx.measureText(c.text).width + 34);
  const totalW = widths.reduce((a, b) => a + b, 0) + Math.max(0, chips.length - 1) * 12;
  let gx = (W - totalW) / 2;
  for (let i = 0; i < chips.length; i++) {
    const c = chips[i], w = widths[i];
    roundRect(ctx, gx, gy - 16, w, 32, 16);
    ctx.fillStyle = c.team === 'blue' ? 'rgba(14, 116, 144, 0.42)' : 'rgba(190, 18, 60, 0.42)';
    ctx.fill();
    ctx.strokeStyle = c.team === 'blue' ? '#38bdf8' : '#fb7185';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.beginPath(); ctx.arc(gx + 14, gy, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = c.team === 'blue' ? '#38bdf8' : '#fb7185'; ctx.fill();
    ctx.textAlign = 'left'; ctx.fillStyle = '#f8fafc';
    ctx.fillText(c.text, gx + 25, gy + 0.5);
    gx += w + 12;
  }

  ctx.restore();
}

window.__init = async function() {
  const rawBytes = await gunzipBase64(PAYLOAD_B64);
  DATA = unpackMatch(rawBytes);
  return DATA.meta;
};

window.__renderFrame = function(fIdx, summaryAlpha = 0) {
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#08111a');
  bg.addColorStop(1, '#0b1622');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const clamped = Math.max(0, Math.min(DATA.meta.totalFrames - 1, fIdx));
  const sample = samplePos(clamped);
  const traceNN = DATA.traces.nn;
  const traceSt = DATA.traces.static;
  const tlNN = getTimelineAt(traceNN, clamped);
  const tlSt = getTimelineAt(traceSt, clamped);
  const threatNN = getThreatAt(traceNN, clamped);
  const threatSt = getThreatAt(traceSt, clamped);
  const popups = getRecentPopups(traceNN, clamped);
  const liveStats = getLiveStats(traceNN, clamped);

  drawHeader(clamped, sample.scoreBlue, sample.scoreRed);
  drawPitchCard(clamped, sample, tlNN, threatNN, threatSt, popups);
  drawChartCard(clamped, traceNN, tlNN);
  drawPlayersSidebar(clamped, traceNN, tlNN, tlSt, liveStats);
  drawEventsLog(clamped, traceNN);
  if (summaryAlpha > 0) drawSummaryOverlay(summaryAlpha);
};
</script>
</body>
</html>`;
}

function buildTimeline(totalSrcFrames, fps) {
  const step = Math.max(1, Math.round(60 / fps));
  const frames = [];
  for (let f = 0; f < totalSrcFrames; f += step) {
    frames.push({ fIdx: f, summaryAlpha: 0 });
  }
  const last = totalSrcFrames - 1;
  if (frames[frames.length - 1].fIdx !== last) {
    frames.push({ fIdx: last, summaryAlpha: 0 });
  }
  // Brief 0.6s pause on final whistle
  const holdEnd = Math.round(fps * 0.6);
  for (let i = 0; i < holdEnd; i++) frames.push({ fIdx: last, summaryAlpha: 0 });
  // Smooth 0.5s fade-in + 4.0s hold of full post-match summary table
  const fadeFrames = Math.round(fps * 0.5);
  for (let i = 1; i <= fadeFrames; i++) {
    frames.push({ fIdx: last, summaryAlpha: i / fadeFrames });
  }
  const summaryHold = Math.round(fps * 4.0);
  for (let i = 0; i < summaryHold; i++) frames.push({ fIdx: last, summaryAlpha: 1 });
  return frames;
}

function spawnFfmpegChunk(outPath, fps, crf, preset) {
  const args = [
    '-y',
    '-loglevel', 'error',
    '-f', 'image2pipe',
    '-vcodec', 'png',
    '-framerate', String(fps),
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-preset', preset,
    '-crf', String(crf),
    '-pix_fmt', 'yuv420p',
    '-g', String(fps * 2),
    '-bf', '2',
    '-video_track_timescale', '30000',
    outPath
  ];
  const proc = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });
  const done = new Promise((res, rej) => {
    proc.on('error', rej);
    proc.on('close', code => {
      if (code === 0) res();
      else rej(new Error(`ffmpeg exited ${code}: ${stderr}`));
    });
  });
  return { proc, done };
}

async function writePipe(stream, buf) {
  if (!stream.write(buf)) {
    await new Promise(res => stream.once('drain', res));
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      html: { type: 'string', default: DEFAULT_HTML },
      out: { type: 'string', default: DEFAULT_OUT },
      tmp: { type: 'string', default: DEFAULT_TMP },
      fps: { type: 'string', default: '30' },
      workers: { type: 'string', default: '4' },
      crf: { type: 'string', default: '21' },
      preset: { type: 'string', default: 'medium' },
      'max-mb': { type: 'string', default: '19.5' },
      'preview-only': { type: 'boolean', default: false }
    }
  });

  const htmlPath = resolve(values.html);
  const outPath = resolve(values.out);
  const tmpDir = resolve(values.tmp);
  const fps = Number(values.fps);
  const workers = Math.max(1, Number(values.workers));
  const crf = Number(values.crf);
  const preset = values.preset;
  const maxMb = Number(values['max-mb']);

  const payloadB64 = extractPayloadBase64(htmlPath);
  const meta = inspectMeta(payloadB64);
  const rendererHtml = buildRendererHtml(payloadB64);
  mkdirSync(tmpDir, { recursive: true });
  mkdirSync(dirname(outPath), { recursive: true });
  const pageFile = resolve(tmpDir, 'renderer.html');
  writeFileSync(pageFile, rendererHtml, 'utf8');

  const launchOpts = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
  if (process.env.CLAVDE_BROWSER && existsSync(process.env.CLAVDE_BROWSER)) {
    launchOpts.executablePath = process.env.CLAVDE_BROWSER;
  } else {
    launchOpts.channel = 'chrome';
  }

  const browser = await chromium.launch(launchOpts);
  const pageUrl = 'file:///' + pageFile.replace(/\\/g, '/');

  try {
    if (values['preview-only']) {
      const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
      await page.goto(pageUrl, { waitUntil: 'load' });
      await page.evaluate(() => window.__init());
      const samples = [
        { name: 'preview_01_goal1.png', fIdx: 765, summaryAlpha: 0 },
        { name: 'preview_02_midgame.png', fIdx: 3810, summaryAlpha: 0 },
        { name: 'preview_03_late.png', fIdx: 7610, summaryAlpha: 0 },
        { name: 'preview_04_summary.png', fIdx: meta.totalFrames - 1, summaryAlpha: 1 }
      ];
      for (const s of samples) {
        await page.evaluate(({ fIdx, summaryAlpha }) => window.__renderFrame(fIdx, summaryAlpha), s);
        const p = resolve(tmpDir, s.name);
        await page.screenshot({ path: p, type: 'png' });
        console.log('Saved preview:', p);
      }
      return;
    }

    const timeline = buildTimeline(meta.totalFrames, fps);
    const totalOut = timeline.length;
    const durSec = totalOut / fps;
    console.log(`Rendering ${totalOut} frames (${durSec.toFixed(1)}s @ ${fps} FPS, ${WIDTH}x${HEIGHT}) using ${workers} parallel Chromium pages...`);

    const t0 = Date.now();
    const chunkSize = Math.ceil(totalOut / workers);
    const chunkPaths = [];
    let rendered = 0;
    let lastLog = t0;

    await Promise.all(Array.from({ length: workers }, async (_, wIdx) => {
      const start = wIdx * chunkSize;
      const end = Math.min(totalOut, start + chunkSize);
      if (start >= end) return;

      const chunkPath = resolve(tmpDir, `chunk_${String(wIdx).padStart(2, '0')}.mp4`);
      chunkPaths[wIdx] = chunkPath;
      const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
      await page.goto(pageUrl, { waitUntil: 'load' });
      await page.evaluate(() => window.__init());

      const { proc, done } = spawnFfmpegChunk(chunkPath, fps, crf, preset);
      for (let i = start; i < end; i++) {
        const { fIdx, summaryAlpha } = timeline[i];
        await page.evaluate(([f, a]) => window.__renderFrame(f, a), [fIdx, summaryAlpha]);
        const png = await page.screenshot({ type: 'png' });
        await writePipe(proc.stdin, png);
        rendered++;
        const now = Date.now();
        if (rendered % 250 === 0 || now - lastLog > 10000) {
          lastLog = now;
          const elapsed = (now - t0) / 1000;
          const rate = rendered / Math.max(0.1, elapsed);
          const eta = (totalOut - rendered) / Math.max(0.1, rate);
          console.log(`  progress ${rendered}/${totalOut} (${((rendered / totalOut) * 100).toFixed(1)}%) · ${rate.toFixed(1)} fps · ETA ${eta.toFixed(0)}s`);
        }
      }
      proc.stdin.end();
      await done;
      await page.close();
    }));

    const validChunks = chunkPaths.filter(Boolean);
    const listPath = resolve(tmpDir, 'concat.txt');
    writeFileSync(listPath, validChunks.map(p => `file '${p.replace(/\\/g, '/')}'`).join('\n'), 'utf8');

    const rawMerged = resolve(tmpDir, 'merged.mp4');
    const concatRes = spawnSync('ffmpeg', [
      '-y', '-loglevel', 'error',
      '-f', 'concat', '-safe', '0',
      '-i', listPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      rawMerged
    ], { encoding: 'utf8' });
    if (concatRes.status !== 0) throw new Error('ffmpeg concat failed: ' + concatRes.stderr);

    const mergedSize = statSync(rawMerged).size;
    const maxBytes = Math.floor(maxMb * 1024 * 1024);
    console.log(`Merged size (CRF ${crf}): ${(mergedSize / (1024 * 1024)).toFixed(2)} MB (limit ${maxMb} MB)`);

    if (mergedSize <= maxBytes) {
      // Copy into final destination cleanly
      const cp = spawnSync('ffmpeg', [
        '-y', '-loglevel', 'error', '-i', rawMerged, '-c', 'copy', '-movflags', '+faststart', outPath
      ], { encoding: 'utf8' });
      if (cp.status !== 0) throw new Error('ffmpeg copy failed: ' + cp.stderr);
    } else {
      // Automatic bitrate-constrained 2-pass encode to stay strictly under maxMb
      const targetKbps = Math.max(300, Math.floor(((maxMb - 0.8) * 8 * 1024) / durSec));
      console.log(`Re-encoding with 2-pass H.264 @ ${targetKbps} kbps to guarantee < ${maxMb} MB...`);
      const passLog = resolve(tmpDir, 'ffmpeg2pass');
      const p1 = spawnSync('ffmpeg', [
        '-y', '-loglevel', 'error', '-i', rawMerged,
        '-c:v', 'libx264', '-preset', 'slow', '-b:v', `${targetKbps}k`,
        '-maxrate', `${Math.round(targetKbps * 1.4)}k`, '-bufsize', `${targetKbps * 2}k`,
        '-pix_fmt', 'yuv420p', '-pass', '1', '-passlogfile', passLog, '-f', 'mp4',
        process.platform === 'win32' ? 'NUL' : '/dev/null'
      ], { encoding: 'utf8' });
      if (p1.status !== 0) throw new Error('ffmpeg pass 1 failed: ' + p1.stderr);
      const p2 = spawnSync('ffmpeg', [
        '-y', '-loglevel', 'error', '-i', rawMerged,
        '-c:v', 'libx264', '-preset', 'slow', '-b:v', `${targetKbps}k`,
        '-maxrate', `${Math.round(targetKbps * 1.4)}k`, '-bufsize', `${targetKbps * 2}k`,
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
        '-pass', '2', '-passlogfile', passLog, outPath
      ], { encoding: 'utf8' });
      if (p2.status !== 0) throw new Error('ffmpeg pass 2 failed: ' + p2.stderr);
    }

    const finalBytes = statSync(outPath).size;
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`DONE in ${elapsed}s -> ${outPath} (${(finalBytes / (1024 * 1024)).toFixed(2)} MB)`);
  } finally {
    await browser.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
