// Interactive Live Rating Review Player for recorded 3v3 Megaball matches.
// Reuses the authentic GameRenderer while overlaying live per-player ratings,
// floating action deltas, 8s NN goal-threat probabilities, interactive rating
// evolution curves, and a clickable action inspector.
import { FIELD, PLAYER_RADIUS, BALL_RADIUS } from '../config.js';
import { GameRenderer } from '../renderer.js';
import { BOT_LABELS } from '../bot_tiers.js';

const $ = id => document.getElementById(id);

const PLAYER_COLORS = [
  '#38bdf8', '#60a5fa', '#818cf8', // Blue 0, 1, 2
  '#fb7185', '#fb923c', '#facc15'  // Red 3, 4, 5
];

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

function ratingColor(r) {
  if (r < 5.0) return { bg: '#f87171', fg: '#2b0909', cls: 'r-poor' };
  if (r < 6.0) return { bg: '#fb923c', fg: '#2b1204', cls: 'r-below' };
  if (r < 7.0) return { bg: '#cbd5e1', fg: '#0f172a', cls: 'r-mid' };
  if (r < 8.5) return { bg: '#4ade80', fg: '#052e16', cls: 'r-good' };
  return { bg: '#facc15', fg: '#2c1d02', cls: 'r-elite' };
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function formatSec(sec) {
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

function binarySearchLast(arr, pred) {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pred(arr[mid])) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function eventLabel(ev) {
  if (ev.category === 'anchor') return KIND_LABELS[ev.kind] || ev.kind;
  if (ev.terminalGoal) {
    return ev.terminalGoal.scoringTeam === ev.team ? 'Голевой удар' : 'Привоз гола';
  }
  if (ev.missedBigChance) return 'Упущ. момент';
  if (ev.costlyDefensiveError) return 'Грубая ошибка';
  if (ev.isSave) return 'Сейв (VAEP)';
  if (ev.isInterception) return 'Перехват';
  if (ev.lostPossession && ev.ratingDelta < -0.04) return 'Потеря';
  return KIND_LABELS[ev.kind] || ev.kind;
}

function eventBadgeClass(ev) {
  if (ev.kind === 'goal' || ev.kind === 'assist' || ev.terminalGoal?.scoringTeam === ev.team) return 'goal';
  if (ev.kind === 'save' || ev.isSave) return 'save';
  if (ev.kind === 'own_goal' || ev.missedBigChance || ev.costlyDefensiveError || ev.ratingDelta <= -0.10) return 'bad';
  return '';
}

async function init() {
  const query = new URLSearchParams(location.search);
  const matchFile = query.get('match') || './js/rating/review_match.json';

  const res = await fetch(matchFile, { cache: 'no-store' });
  if (!res.ok) {
    $('loading').textContent = `Не удалось загрузить ${matchFile} (${res.status}). Запустите: node scripts/rating/record_review_match.mjs`;
    return;
  }
  const data = await res.json();
  $('loading').hidden = true;

  const { meta, players, goals, frames, traces } = data;
  const totalFrames = frames.length;
  const playerIdxById = new Map(players.map((p, i) => [p.id, i]));

  const blueLabel = BOT_LABELS[meta.botTags[0]] || meta.botTags[0];
  const redLabel = BOT_LABELS[meta.botTags[1]] || meta.botTags[1];
  $('match-meta').textContent =
    `3×3 · Синие (${blueLabel}) ${meta.score.blue}:${meta.score.red} Красные (${redLabel}) · seed ${meta.seed}`;

  let ready = false;
  const pitchCanvas = $('pitch-canvas');
  const chartCanvas = $('chart-canvas');
  const renderer = new GameRenderer(pitchCanvas, 'jungle', () => {
    if (ready) drawAll();
  });

  // State
  let providerKey = 'nn';
  let frameFloat = 0;
  let playing = false;
  let speed = 1;
  let selectedPlayerId = null;
  let eventFilter = 'notable';
  let focusedEvent = null;
  let lastRaf = 0;

  const seek = $('seek');
  seek.max = String(totalFrames - 1);
  seek.value = '0';

  function currentTrace() {
    return traces[providerKey];
  }

  function currentFrameIdx() {
    return Math.max(0, Math.min(totalFrames - 1, Math.round(frameFloat)));
  }

  function getTimelineAt(fIdx) {
    const tl = currentTrace().timeline;
    const idx = binarySearchLast(tl, item => item.f <= fIdx);
    return tl[idx];
  }

  function getThreatAt(fIdx) {
    const th = currentTrace().threat;
    if (!th.length) return [0.07, 0.07];
    const idx = binarySearchLast(th, item => item[0] <= fIdx);
    return [th[idx][1], th[idx][2]];
  }

  function getRecentPopups(fIdx) {
    const evs = currentTrace().events;
    const windowFrames = 108; // 1.8 seconds
    const out = [];
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      if (e.frameResolve > fIdx) break;
      const age = fIdx - e.frameResolve;
      if (age > windowFrames) continue;
      if (Math.abs(e.ratingDelta) < 0.035 && e.category !== 'anchor') continue;
      out.push({ ev: e, age, progress: age / windowFrames });
    }
    return out;
  }

  function getLastPlayerDelta(fIdx, playerId) {
    const evs = currentTrace().events;
    const windowFrames = 120;
    for (let i = evs.length - 1; i >= 0; i--) {
      const e = evs[i];
      if (e.frameResolve > fIdx) continue;
      if (fIdx - e.frameResolve > windowFrames) break;
      if (e.playerId === playerId && Math.abs(e.ratingDelta) >= 0.02) {
        return e.ratingDelta;
      }
    }
    return 0;
  }

  // Build player cards DOM once and update values live
  const playersGrid = $('players-grid');
  const cardRefs = players.map((p, idx) => {
    const el = document.createElement('div');
    el.className = 'player-card';
    el.dataset.playerId = p.id;
    const roleTag = p.role === 'defender' ? ' <span title="Защитник">🛡</span>' : '';
    el.innerHTML = `
      <div class="swatch" style="background:${PLAYER_COLORS[idx]}"></div>
      <div class="p-info">
        <div class="p-name-row">
          <span class="p-name">${p.name}</span>${roleTag}
          <span class="p-mvp" hidden style="font-size:10px;padding:1px 5px;border-radius:4px;background:#eab308;color:#1c1300;font-weight:800;">MVP</span>
        </div>
        <div class="p-stats"></div>
      </div>
      <div class="p-rating-box">
        <span class="p-delta zero"></span>
        <span class="rating-pill r-mid">6.0</span>
      </div>
    `;
    el.addEventListener('click', () => {
      selectedPlayerId = selectedPlayerId === p.id ? null : p.id;
      updatePlayerCardSelection();
      rebuildEventsList();
      drawAll();
    });
    playersGrid.appendChild(el);
    return {
      el,
      statsEl: el.querySelector('.p-stats'),
      deltaEl: el.querySelector('.p-delta'),
      pillEl: el.querySelector('.rating-pill'),
      mvpEl: el.querySelector('.p-mvp')
    };
  });

  function updatePlayerCardSelection() {
    for (let i = 0; i < players.length; i++) {
      cardRefs[i].el.classList.toggle('selected', selectedPlayerId === players[i].id);
    }
    $('chart-hint').textContent = selectedPlayerId
      ? `Фильтр: ${players[playerIdxById.get(selectedPlayerId)].name} (кликните снова для сброса)`
      : 'Клик по карточке игрока справа подсветит его кривую и события';
  }

  // Events list management
  let filteredEvents = [];
  let eventDomRows = [];

  function matchesFilter(ev) {
    if (selectedPlayerId && ev.playerId !== selectedPlayerId) return false;
    if (eventFilter === 'notable') {
      return Math.abs(ev.ratingDelta) >= 0.06 || ev.category === 'anchor' || ev.missedBigChance || ev.costlyDefensiveError;
    }
    if (eventFilter === 'pos') return ev.ratingDelta >= 0.04;
    if (eventFilter === 'neg') return ev.ratingDelta <= -0.04;
    if (eventFilter === 'key') {
      return ev.category === 'anchor' || Boolean(ev.terminalGoal) || ev.isSave || ev.missedBigChance || ev.costlyDefensiveError;
    }
    return true;
  }

  function jumpToEvent(ev, autoPlay = true) {
    focusedEvent = ev;
    frameFloat = Math.max(0, ev.frameStart - 42); // 0.7 s lead-in before action
    seek.value = String(Math.round(frameFloat));
    if (autoPlay) {
      playing = true;
      speed = 0.5;
      syncSpeedButtons();
      syncPlayButton();
      lastRaf = 0;
    }
    drawAll();
  }

  function rebuildEventsList() {
    const list = $('events-list');
    list.innerHTML = '';
    filteredEvents = currentTrace().events.filter(matchesFilter);
    $('events-count').textContent = String(filteredEvents.length);
    eventDomRows = filteredEvents.map(ev => {
      const row = document.createElement('div');
      row.className = 'ev-row';
      const sign = ev.ratingDelta >= 0 ? '+' : '';
      const deltaCls = ev.ratingDelta > 0.005 ? 'pos' : ev.ratingDelta < -0.005 ? 'neg' : '';
      const sub = ev.category === 'vaep'
        ? `Pзаб ${(ev.pScoreBefore * 100).toFixed(0)}→${(ev.pScoreAfter * 100).toFixed(0)}% · Pпр ${(ev.pConcedeBefore * 100).toFixed(0)}→${(ev.pConcedeAfter * 100).toFixed(0)}% · ΔV ${ev.rawDelta >= 0 ? '+' : ''}${ev.rawDelta.toFixed(2)}`
        : (ev.note || KIND_LABELS[ev.kind] || ev.kind);
      row.innerHTML = `
        <div class="ev-time">${ev.elapsed}</div>
        <div class="ev-main">
          <div class="ev-top">
            <span class="ev-player ${ev.team}">${ev.playerName}</span>
            <span class="ev-badge ${eventBadgeClass(ev)}">${eventLabel(ev)}</span>
          </div>
          <div class="ev-sub">${sub}</div>
        </div>
        <div class="ev-delta">
          <strong class="${deltaCls}">${sign}${ev.ratingDelta.toFixed(2)}</strong>
          <span>${ev.ratingBefore.toFixed(1)}→${ev.ratingAfter.toFixed(1)}</span>
        </div>
      `;
      row.addEventListener('click', () => jumpToEvent(ev, true));
      list.appendChild(row);
      return row;
    });
    updateEventRowHighlights(currentFrameIdx(), false);
  }

  let lastActiveEventIdx = -1;
  let userHoveringLog = false;
  $('events-list').addEventListener('mouseenter', () => { userHoveringLog = true; });
  $('events-list').addEventListener('mouseleave', () => { userHoveringLog = false; });

  function updateEventRowHighlights(fIdx, allowScroll) {
    let activeIdx = -1;
    for (let i = 0; i < filteredEvents.length; i++) {
      const ev = filteredEvents[i];
      const isFuture = ev.frameResolve > fIdx;
      const isActive = fIdx >= ev.frameStart - 45 && fIdx <= ev.frameResolve + 45;
      eventDomRows[i].classList.toggle('future', isFuture);
      eventDomRows[i].classList.toggle('active', isActive);
      if (ev.frameResolve <= fIdx) activeIdx = i;
    }
    if (allowScroll && !userHoveringLog && activeIdx !== lastActiveEventIdx && activeIdx >= 0) {
      lastActiveEventIdx = activeIdx;
      eventDomRows[activeIdx]?.scrollIntoView({ block: 'nearest' });
    }
  }

  // Draw Pitch + Players + Live Rating Badges + Popups + Threat HUD
  function drawPitch(fIdx, tlPoint) {
    renderer.resize();
    const ctx = renderer.ctx;
    const dpr = renderer.dpr || 1;
    const cw = renderer.cssW || 960;
    const ch = renderer.cssH || 520;
    const row = frames[fIdx];

    // Reconstruct recent kick flash per player (last 10 ticks)
    const kickProgress = new Array(players.length).fill(null);
    for (let back = 0; back < 10 && fIdx - back >= 0; back++) {
      const mask = frames[fIdx - back][18];
      if (!mask) continue;
      for (let i = 0; i < players.length; i++) {
        if ((mask & (1 << i)) && kickProgress[i] === null) {
          kickProgress[i] = back / 10;
        }
      }
    }

    const ball = { x: row[0], y: row[1], r: BALL_RADIUS };
    const phaseCode = row[14];
    const scoreBlue = row[16];
    const scoreRed = row[17];
    const liveTick = row[19];
    const timeSec = liveTick / 60;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = renderer.theme.pitch.backdrop;
    ctx.fillRect(0, 0, cw, ch);

    // Leave top room for threat HUD bar
    const hudTop = 48;
    const availH = Math.max(120, ch - hudTop - 10);
    const scale = Math.min((cw - 24) / (FIELD.width + 120), availH / (FIELD.height + 70));
    const offsetX = (cw - FIELD.width * scale) / 2;
    const offsetY = hudTop + (availH - FIELD.height * scale) / 2;

    ctx.save();
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    renderer._drawPitch(ctx);
    renderer._drawGoals(ctx, false);

    // Draw focused event marker on pitch when near its window
    if (focusedEvent && fIdx >= focusedEvent.frameStart - 60 && fIdx <= focusedEvent.frameResolve + 90) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(focusedEvent.ballX, focusedEvent.ballY, 30, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.85)';
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.restore();
    }

    const popups = $('opt-popups').checked ? getRecentPopups(fIdx) : [];
    const activeActors = new Map();
    for (const p of popups) {
      if (p.age <= 36) activeActors.set(p.ev.playerId, p.ev.ratingDelta);
    }

    const prevRow = frames[Math.max(0, fIdx - 1)];
    for (let i = 0; i < players.length; i++) {
      const pMeta = players[i];
      const px = row[2 + i * 2];
      const py = row[3 + i * 2];
      const vx = px - prevRow[2 + i * 2];
      const vy = py - prevRow[3 + i * 2];
      const sp = Math.hypot(vx, vy);

      // Selected / active highlight halo under player
      const isSelected = selectedPlayerId === pMeta.id;
      const actorDelta = activeActors.get(pMeta.id);
      if (isSelected || actorDelta !== undefined) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(px, py, PLAYER_RADIUS + (isSelected ? 12 : 9), 0, Math.PI * 2);
        ctx.strokeStyle = isSelected
          ? '#38bdf8'
          : actorDelta >= 0 ? 'rgba(74, 222, 128, 0.9)' : 'rgba(248, 113, 113, 0.9)';
        ctx.lineWidth = isSelected ? 5 : 4;
        ctx.stroke();
        ctx.restore();
      }

      renderer._drawPlayer(ctx, {
        ...pMeta,
        x: px,
        y: py,
        r: PLAYER_RADIUS,
        facingX: sp > 0.2 ? vx / sp : (pMeta.team === 'blue' ? 1 : -1),
        facingY: sp > 0.2 ? vy / sp : 0,
        strikeFlash: kickProgress[i] !== null ? { kind: 'normal', progress: kickProgress[i] } : null
      }, timeSec, false);
    }

    renderer._drawBall(ctx, ball);
    renderer._drawGoals(ctx, true);

    // Live Rating Badges directly above every player
    if ($('opt-badges').checked) {
      for (let i = 0; i < players.length; i++) {
        const pMeta = players[i];
        const px = row[2 + i * 2];
        const py = row[3 + i * 2];
        const rVal = tlPoint.r[i];
        const col = ratingColor(rVal);
        const bw = 54;
        const bh = 24;
        const bx = px - bw / 2;
        const by = py - PLAYER_RADIUS - bh - 10;

        ctx.save();
        roundRectPath(ctx, bx, by, bw, bh, 7);
        ctx.fillStyle = col.bg;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = selectedPlayerId === pMeta.id ? '#ffffff' : 'rgba(9, 17, 24, 0.85)';
        ctx.stroke();

        ctx.font = '800 15px "Inter", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = col.fg;
        ctx.fillText(rVal.toFixed(1), px, by + bh / 2 + 0.5);
        ctx.restore();
      }
    }

    // Floating +/- Delta Popups above players
    if (popups.length) {
      const stackCount = new Map();
      for (let i = popups.length - 1; i >= 0; i--) {
        const { ev, progress } = popups[i];
        const pIdx = playerIdxById.get(ev.playerId);
        if (pIdx === undefined) continue;
        const slot = stackCount.get(ev.playerId) || 0;
        if (slot >= 2) continue;
        stackCount.set(ev.playerId, slot + 1);

        const px = row[2 + pIdx * 2];
        const py = row[3 + pIdx * 2] - PLAYER_RADIUS - 42 - slot * 26 - progress * 34;
        const alpha = progress < 0.7 ? 1 : Math.max(0, 1 - (progress - 0.7) / 0.3);
        const sign = ev.ratingDelta >= 0 ? '+' : '';
        const txt = `${sign}${ev.ratingDelta.toFixed(2)} ${eventLabel(ev)}`;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = '800 14px "Inter", system-ui, sans-serif';
        const tw = ctx.measureText(txt).width + 16;
        roundRectPath(ctx, px - tw / 2, py - 12, tw, 24, 6);
        ctx.fillStyle = ev.ratingDelta >= 0 ? 'rgba(6, 78, 59, 0.92)' : 'rgba(127, 29, 29, 0.92)';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = ev.ratingDelta >= 0 ? '#4ade80' : '#f87171';
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(txt, px, py + 0.5);
        ctx.restore();
      }
    }

    ctx.restore();

    // Top Canvas HUD: Scoreboard + Live NN/Static Goal Threat Meter
    ctx.fillStyle = 'rgba(11, 19, 27, 0.88)';
    ctx.fillRect(0, 0, cw, hudTop);
    ctx.strokeStyle = 'rgba(148, 179, 206, 0.16)';
    ctx.beginPath();
    ctx.moveTo(0, hudTop - 0.5);
    ctx.lineTo(cw, hudTop - 0.5);
    ctx.stroke();

    const cx = cw / 2;
    const remClock = row[15];
    const mm = Math.floor(remClock / 60);
    const ss = String(Math.floor(remClock % 60)).padStart(2, '0');
    const phaseLabel = phaseCode === 0 ? 'ОТЧЁТ' : phaseCode === 2 ? 'ГОЛ!' : phaseCode === 3 ? 'ФИНИШ' : `${mm}:${ss}`;

    // Center score pill
    roundRectPath(ctx, cx - 104, 8, 208, 32, 9);
    ctx.fillStyle = '#152231';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.font = '800 16px "Inter", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.fillStyle = '#38bdf8';
    ctx.fillText(String(scoreBlue), cx - 44, 24);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#fb7185';
    ctx.fillText(String(scoreRed), cx + 44, 24);
    ctx.textAlign = 'center';
    ctx.font = '700 13px "Inter", system-ui, sans-serif';
    ctx.fillStyle = phaseCode === 2 ? '#facc15' : '#e2e8f0';
    ctx.fillText(phaseLabel, cx, 24);

    if ($('opt-threat').checked) {
      const [pBlue, pRed] = getThreatAt(fIdx);
      const barW = Math.min(220, Math.max(90, cx - 190));
      const barH = 10;
      const barY = 26;

      // Blue threat bar (left of scoreboard)
      const bRight = cx - 122;
      const bLeft = bRight - barW;
      ctx.font = '700 11px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillStyle = '#7dd3fc';
      ctx.fillText(`Синие P(гол 8с): ${(pBlue * 100).toFixed(1)}%`, bRight, 15);
      roundRectPath(ctx, bLeft, barY, barW, barH, 5);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      const bwFill = Math.max(2, Math.min(1, pBlue) * barW);
      roundRectPath(ctx, bRight - bwFill, barY, bwFill, barH, 5);
      ctx.fillStyle = '#38bdf8';
      ctx.fill();

      // Red threat bar (right of scoreboard)
      const rLeft = cx + 122;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#fda4af';
      ctx.fillText(`Красные P(гол 8с): ${(pRed * 100).toFixed(1)}%`, rLeft, 15);
      roundRectPath(ctx, rLeft, barY, barW, barH, 5);
      ctx.fillStyle = '#1e293b';
      ctx.fill();
      const rwFill = Math.max(2, Math.min(1, pRed) * barW);
      roundRectPath(ctx, rLeft, barY, rwFill, barH, 5);
      ctx.fillStyle = '#fb7185';
      ctx.fill();
    }

    // Brief goal banner overlay
    for (const g of goals) {
      if (fIdx >= g.frame && fIdx <= g.frame + 130) {
        const who = g.scorerName || g.ownGoalPlayerName || (g.scoringTeam === 'blue' ? 'Синие' : 'Красные');
        const assistTxt = g.assistName ? ` · пас: ${g.assistName}` : '';
        const text = g.kind === 'own_goal'
          ? `АВТОГОЛ (${who}) · ${g.score.blue}:${g.score.red}`
          : `ГОЛ! ${who}${assistTxt} · ${g.score.blue}:${g.score.red}`;
        ctx.font = '800 16px "Inter", system-ui, sans-serif';
        const tw = ctx.measureText(text).width + 32;
        roundRectPath(ctx, cx - tw / 2, hudTop + 12, tw, 34, 10);
        ctx.fillStyle = g.scoringTeam === 'blue' ? 'rgba(3, 105, 161, 0.92)' : 'rgba(190, 18, 60, 0.92)';
        ctx.fill();
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff';
        ctx.fillText(text, cx, hudTop + 29);
        break;
      }
    }

    ctx.restore();
  }

  // Draw Interactive 6-Player Rating Evolution Chart
  function drawChart(fIdx) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(200, chartCanvas.clientWidth);
    const h = Math.max(90, chartCanvas.clientHeight);
    if (chartCanvas.width !== Math.round(w * dpr) || chartCanvas.height !== Math.round(h * dpr)) {
      chartCanvas.width = Math.round(w * dpr);
      chartCanvas.height = Math.round(h * dpr);
    }
    const ctx = chartCanvas.getContext('2d');
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const padL = 32;
    const padR = 12;
    const padT = 8;
    const padB = 18;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    const tl = currentTrace().timeline;
    // Dynamic Y range clamped comfortably inside [1, 10]
    let minR = 5.0;
    let maxR = 7.5;
    for (let i = 0; i < tl.length; i++) {
      for (let p = 0; p < 6; p++) {
        const v = tl[i].rx[p];
        if (v < minR) minR = v;
        if (v > maxR) maxR = v;
      }
    }
    const yMin = Math.max(1.0, Math.floor((minR - 0.4) * 2) / 2);
    const yMax = Math.min(10.0, Math.ceil((maxR + 0.4) * 2) / 2);

    const xOf = f => padL + (f / Math.max(1, totalFrames - 1)) * pw;
    const yOf = r => padT + (1 - (r - yMin) / Math.max(0.5, yMax - yMin)) * ph;

    // Gridlines
    ctx.font = '600 10px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let v = Math.ceil(yMin); v <= Math.floor(yMax); v++) {
      const y = yOf(v);
      ctx.strokeStyle = v === 6 ? 'rgba(255, 255, 255, 0.28)' : 'rgba(148, 179, 206, 0.1)';
      ctx.setLineDash(v === 6 ? [4, 4] : []);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillStyle = v === 6 ? '#e2e8f0' : '#64748b';
      ctx.fillText(v.toFixed(0), padL - 5, y);
    }
    ctx.setLineDash([]);

    // Goal markers
    for (const g of goals) {
      const gx = xOf(g.frame);
      ctx.strokeStyle = g.scoringTeam === 'blue' ? 'rgba(56, 189, 248, 0.35)' : 'rgba(251, 113, 133, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + ph);
      ctx.stroke();
      ctx.fillStyle = g.scoringTeam === 'blue' ? '#38bdf8' : '#fb7185';
      ctx.textAlign = 'center';
      ctx.fillText('⚽', gx, padT + ph + 10);
    }

    // Player rating lines
    for (let p = 0; p < players.length; p++) {
      const pid = players[p].id;
      const isSelected = selectedPlayerId === pid;
      const dimmed = selectedPlayerId && !isSelected;
      ctx.beginPath();
      for (let i = 0; i < tl.length; i++) {
        const x = xOf(tl[i].f);
        const y = yOf(tl[i].rx[p]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = PLAYER_COLORS[p];
      ctx.globalAlpha = dimmed ? 0.18 : isSelected ? 1 : 0.85;
      ctx.lineWidth = isSelected ? 2.8 : 1.7;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Playhead line
    const px = xOf(fIdx);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, padT);
    ctx.lineTo(px, padT + ph);
    ctx.stroke();

    // Current dots on playhead
    const curPt = getTimelineAt(fIdx);
    for (let p = 0; p < players.length; p++) {
      if (selectedPlayerId && selectedPlayerId !== players[p].id) continue;
      const cy = yOf(curPt.rx[p]);
      ctx.beginPath();
      ctx.arc(px, cy, selectedPlayerId ? 4.5 : 3, 0, Math.PI * 2);
      ctx.fillStyle = PLAYER_COLORS[p];
      ctx.fill();
      ctx.strokeStyle = '#0b131b';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    ctx.restore();
  }

  function updateSidebar(fIdx, tlPoint) {
    const trace = currentTrace();
    $('source-label').textContent = providerKey === 'nn' ? 'Value-сеть (NN)' : 'Статика';

    // Current leader (MVP)
    let bestIdx = 0;
    for (let i = 1; i < players.length; i++) {
      if (tlPoint.rx[i] > tlPoint.rx[bestIdx]) bestIdx = i;
    }

    for (let i = 0; i < players.length; i++) {
      const ref = cardRefs[i];
      const rVal = tlPoint.r[i];
      const st = tlPoint.s[i]; // [G, A, Sv, Int, OG, prog, ch, def, mist]
      const col = ratingColor(rVal);
      const lastD = getLastPlayerDelta(fIdx, players[i].id);

      ref.pillEl.textContent = rVal.toFixed(1);
      ref.pillEl.className = `rating-pill ${col.cls}`;
      ref.mvpEl.hidden = !(fIdx > 60 && i === bestIdx);

      if (Math.abs(lastD) >= 0.02) {
        ref.deltaEl.textContent = `${lastD >= 0 ? '+' : ''}${lastD.toFixed(2)}`;
        ref.deltaEl.className = `p-delta ${lastD > 0 ? 'pos' : 'neg'}`;
      } else {
        ref.deltaEl.textContent = '';
        ref.deltaEl.className = 'p-delta zero';
      }

      ref.el.classList.toggle('pulse-up', lastD >= 0.08);
      ref.el.classList.toggle('pulse-down', lastD <= -0.08);

      const og = st[4] ? ` ОГ:${st[4]}` : '';
      ref.statsEl.textContent =
        `Г:${st[0]} П:${st[1]} С:${st[2]} Пр:${st[3]}${og} · Пр+${st[5].toFixed(2)} М+${st[6].toFixed(2)} З+${st[7].toFixed(2)} О${st[8].toFixed(2)}`;
    }
  }

  function drawAll(allowScroll = false) {
    const fIdx = currentFrameIdx();
    const tlPoint = getTimelineAt(fIdx);
    const liveSec = frames[fIdx][19] / 60;
    $('time-readout').textContent = `${formatSec(liveSec)} / ${Math.floor(meta.seconds / 60)}:00`;
    seek.value = String(fIdx);

    drawPitch(fIdx, tlPoint);
    drawChart(fIdx);
    updateSidebar(fIdx, tlPoint);
    updateEventRowHighlights(fIdx, allowScroll);
  }

  function syncPlayButton() {
    $('btn-play').textContent = playing ? 'Ⅱ Пауза' : '▶ Пуск';
  }

  function syncSpeedButtons() {
    for (const btn of document.querySelectorAll('.spd')) {
      btn.classList.toggle('active', Number(btn.dataset.speed) === speed);
    }
  }

  function stepNeighborEvent(dir) {
    const fIdx = currentFrameIdx();
    const list = filteredEvents.length ? filteredEvents : currentTrace().events;
    if (!list.length) return;
    if (dir > 0) {
      const next = list.find(e => e.frameStart > fIdx + 50);
      if (next) jumpToEvent(next, false);
    } else {
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].frameStart < fIdx - 10) {
          jumpToEvent(list[i], false);
          return;
        }
      }
    }
  }

  // Controls wiring
  $('btn-play').addEventListener('click', () => {
    if (currentFrameIdx() >= totalFrames - 1) frameFloat = 0;
    playing = !playing;
    lastRaf = 0;
    syncPlayButton();
  });
  $('btn-prev-ev').addEventListener('click', () => stepNeighborEvent(-1));
  $('btn-next-ev').addEventListener('click', () => stepNeighborEvent(1));
  $('btn-step-back').addEventListener('click', () => {
    playing = false;
    syncPlayButton();
    frameFloat = Math.max(0, currentFrameIdx() - 1);
    drawAll(true);
  });
  $('btn-step-fwd').addEventListener('click', () => {
    playing = false;
    syncPlayButton();
    frameFloat = Math.min(totalFrames - 1, currentFrameIdx() + 1);
    drawAll(true);
  });
  seek.addEventListener('input', () => {
    playing = false;
    syncPlayButton();
    frameFloat = Number(seek.value);
    drawAll(true);
  });

  for (const btn of document.querySelectorAll('.spd')) {
    btn.addEventListener('click', () => {
      speed = Number(btn.dataset.speed);
      syncSpeedButtons();
    });
  }

  $('mode-nn').addEventListener('click', () => {
    providerKey = 'nn';
    $('mode-nn').classList.add('active');
    $('mode-static').classList.remove('active');
    rebuildEventsList();
    drawAll();
  });
  $('mode-static').addEventListener('click', () => {
    providerKey = 'static';
    $('mode-static').classList.add('active');
    $('mode-nn').classList.remove('active');
    rebuildEventsList();
    drawAll();
  });

  for (const id of ['opt-badges', 'opt-popups', 'opt-threat']) {
    $(id).addEventListener('change', () => drawAll());
  }

  for (const chip of document.querySelectorAll('#filter-row .chip')) {
    chip.addEventListener('click', () => {
      eventFilter = chip.dataset.filter;
      for (const c of document.querySelectorAll('#filter-row .chip')) {
        c.classList.toggle('active', c === chip);
      }
      rebuildEventsList();
      drawAll();
    });
  }

  // Click/drag on rating chart to seek
  let draggingChart = false;
  function seekFromChartEvent(ev) {
    const rect = chartCanvas.getBoundingClientRect();
    const padL = 32;
    const padR = 12;
    const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left - padL) / Math.max(1, rect.width - padL - padR)));
    playing = false;
    syncPlayButton();
    frameFloat = Math.round(frac * (totalFrames - 1));
    drawAll(true);
  }
  chartCanvas.addEventListener('pointerdown', ev => {
    draggingChart = true;
    chartCanvas.setPointerCapture(ev.pointerId);
    seekFromChartEvent(ev);
  });
  chartCanvas.addEventListener('pointermove', ev => {
    if (draggingChart) seekFromChartEvent(ev);
  });
  chartCanvas.addEventListener('pointerup', () => { draggingChart = false; });

  window.addEventListener('keydown', ev => {
    if (ev.target.matches?.('input, select, textarea, button')) return;
    if (ev.code === 'Space') {
      ev.preventDefault();
      $('btn-play').click();
    } else if (ev.code === 'ArrowLeft') {
      ev.preventDefault();
      $('btn-step-back').click();
    } else if (ev.code === 'ArrowRight') {
      ev.preventDefault();
      $('btn-step-fwd').click();
    } else if (ev.key === '[') {
      stepNeighborEvent(-1);
    } else if (ev.key === ']') {
      stepNeighborEvent(1);
    }
  });

  window.addEventListener('resize', () => drawAll());
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => { if (ready) drawAll(); });
    ro.observe(pitchCanvas.parentElement);
    ro.observe(chartCanvas.parentElement);
  }

  function tick(now) {
    if (playing) {
      if (lastRaf) {
        const dt = Math.min(0.1, (now - lastRaf) / 1000);
        frameFloat += dt * meta.hz * speed;
        if (frameFloat >= totalFrames - 1) {
          frameFloat = totalFrames - 1;
          playing = false;
          syncPlayButton();
        }
        drawAll(true);
      }
      lastRaf = now;
    }
    requestAnimationFrame(tick);
  }

  ready = true;
  rebuildEventsList();
  drawAll();
  requestAnimationFrame(tick);
}

await init();
