import { DT, physics } from './arena.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';
import { THEMES, createAssetStore } from './theme.js';
import { drawSkin, drawSkinOutline } from './skin-art.js';

// Asset bounds are independent of the camera viewport.
const VIEW_PAD_X = 128;
const VIEW_PAD_Y = 78;
const VIEW_W = FIELD.width + VIEW_PAD_X * 2;
const VIEW_H = FIELD.height + VIEW_PAD_Y * 2;

// Player-view recordings at 1920 × 1080. Convert all offsets to scene units.
const POV_SCALE = 1669.5 / FIELD.width;
const PAN_X = 60 / POV_SCALE;
const PAN_Y = 108 / POV_SCALE;

// Ball boundary limits used to prevent visual launch offsets from leaving the pitch.
const WALL_Y_MIN = physics.INSET * FIELD.width;
const WALL_Y_MAX = FIELD.height - WALL_Y_MIN;
const WALL_X_MIN = physics.END_INSET * FIELD.width;
const WALL_X_MAX = FIELD.width - WALL_X_MIN;
const BALL_CONTACT_R = physics.BALL_RADIUS * FIELD.width;
const POST_CLEAR = FIELD.postRadius + BALL_CONTACT_R;
const NET_DEPTH = FIELD.postOffset + FIELD.goalDepth - BALL_CONTACT_R;
const NET_SIDE = Math.sqrt(POST_CLEAR ** 2 - FIELD.postOffset ** 2);

// Critically damped high-refresh launch easing parameters. Preserves smooth
// monotonic acceleration over the first 3 ticks while converging to zero lag.
const LAUNCH_LAM = 0.60;
const LAUNCH_SLOPE = 0.45;

function follow(current, target, limit, blend) {
  const next = current + (target - current) * blend;
  const settled = Math.abs(target - next) < 0.05 ? target : next;
  return Math.max(-limit, Math.min(limit, settled));
}

function insideBallBounds(x, y) {
  if (x < 0 || x > FIELD.width) {
    return x >= -NET_DEPTH && x <= FIELD.width + NET_DEPTH &&
      y >= GOAL_TOP + NET_SIDE && y <= GOAL_BOTTOM - NET_SIDE;
  }
  if (y < WALL_Y_MIN || y > WALL_Y_MAX) return false;
  if ((y <= GOAL_TOP || y >= GOAL_BOTTOM) && (x < WALL_X_MIN || x > WALL_X_MAX)) return false;
  if (x < POST_CLEAR || x > FIELD.width - POST_CLEAR) {
    const px = x < FIELD.width / 2 ? -FIELD.postOffset : FIELD.width + FIELD.postOffset;
    const py = y < FIELD.height / 2 ? GOAL_TOP : GOAL_BOTTOM;
    if (Math.hypot(x - px, y - py) < POST_CLEAR) return false;
  }
  return true;
}

// Maximum displacement a player can achieve over one physics tick (doubled when
// another player is close enough to push them in the contact solver).
function playerReach(p, players) {
  const maxMove = Math.max(p.sprintSpeed || 0.1404, Math.hypot(p.vx || 0, p.vy || 0)) * FIELD.width * DT;
  for (const q of players) {
    if (q === p) continue;
    const crowd = p.r + q.r + 2 * maxMove;
    if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 <= crowd * crowd) return 2 * maxMove;
  }
  return maxMove;
}

// Display-only deterministic free-flight plan over [0, DT].
// Tracks straight motion AND deterministic wall/post/net rebounds, while
// computing the exact safe time horizon uSafe before any player can interfere.
function buildFlightPlan(arena, shown, phase) {
  const b = arena.ball;
  const speed = Math.hypot(b.vx, b.vy);
  if ((phase !== 'playing' && phase !== 'goal') || !(speed > 1e-6) || !arena.predictBallPath) return null;
  const travel = -Math.expm1(-physics.DAMPING * DT) / physics.DAMPING;
  const dx = b.vx * travel, dy = b.vy * travel;
  const end = arena.predictBallPath(DT, 1, 1)[0];
  if (!end) return null;
  const straight = !end.concedingTeam && Math.hypot(end.x - (b.x + dx), end.y - (b.y + dy)) <= 1e-5;
  const players = arena.players;
  const ballR = arena.ballRadius;
  let uSafe = DT;

  if (straight) {
    const ux = b.vx / speed, uy = b.vy / speed;
    const segLen = speed * travel;
    for (const p of players) {
      const reach = playerReach(p, players);
      const sep = p.r + ballR;
      const forbid = sep + reach + 0.1;
      const rx = b.x - p.x, ry = b.y - p.y;
      const d0 = Math.hypot(rx, ry);
      const dEnd = Math.hypot(b.x + dx - p.x, b.y + dy - p.y);
      // If ball starts clear (or at contact separation) and escapes faster than
      // the player can chase, no contact is possible during this tick.
      if (d0 >= sep - 0.05 && rx * ux + ry * uy >= 0 && dEnd >= forbid) continue;
      if (d0 <= forbid) {
        uSafe = 0;
        break;
      }
      const proj = -(rx * ux + ry * uy);
      if (proj <= 0) continue;
      const perp2 = d0 * d0 - proj * proj;
      const r2 = forbid * forbid;
      if (perp2 >= r2) continue;
      const sHit = proj - Math.sqrt(r2 - perp2);
      if (sHit < segLen) {
        const frac = Math.max(0, sHit) * physics.DAMPING / speed;
        const uHit = frac >= 1 ? DT : -Math.log1p(-frac) / physics.DAMPING;
        if (uHit < uSafe) uSafe = uHit;
      }
    }
  } else {
    const safeAt = (pt) => {
      for (const p of players) {
        const reach = playerReach(p, players);
        const forbid = p.r + ballR + reach + 0.1;
        if ((pt.x - p.x) ** 2 + (pt.y - p.y) ** 2 <= forbid * forbid) return false;
      }
      return true;
    };
    if (!safeAt(b)) {
      uSafe = 0;
    } else {
      for (let k = 1; k <= 4; k++) {
        const pt = k === 4 ? end : arena.predictBallPath(DT * k / 4, 1, 1)[0];
        if (!pt || !safeAt(pt)) {
          let lo = DT * (k - 1) / 4, hi = DT * k / 4;
          for (let j = 0; j < 6; j++) {
            const mid = (lo + hi) / 2;
            const mpt = arena.predictBallPath(mid, 1, 1)[0];
            if (mpt && safeAt(mpt)) lo = mid;
            else hi = mid;
          }
          uSafe = lo;
          break;
        }
      }
    }
  }
  const ox = shown.x - b.x, oy = shown.y - b.y;
  return { x: b.x, y: b.y, vx: b.vx, vy: b.vy, speed, straight, uSafe, ox, oy };
}

function evalFlightPlan(arena, plan, u) {
  if (!(u > 0) || !plan) return { x: arena.ball.x, y: arena.ball.y, bounced: false };
  const clamped = Math.min(u, plan.uSafe);
  if (!(clamped > 0)) return { x: plan.x, y: plan.y, bounced: false };
  const travel = -Math.expm1(-physics.DAMPING * clamped) / physics.DAMPING;
  const lineX = plan.x + plan.vx * travel;
  const lineY = plan.y + plan.vy * travel;
  if (plan.straight) return { x: lineX, y: lineY, bounced: false };
  const pt = arena.predictBallPath(clamped, 1, 1)[0];
  if (!pt) return { x: plan.x, y: plan.y, bounced: false };
  const bounced = Boolean(pt.concedingTeam) || Math.hypot(pt.x - lineX, pt.y - lineY) > 1e-4;
  return { x: pt.x, y: pt.y, bounced };
}

// Keep the local look scoped to this game canvas, outside match state and replays.
const localPlayerSkins = new WeakMap();

export function setLocalPlayerSkin(canvas, skin) {
  if (skin) localPlayerSkins.set(canvas, skin);
  else localPlayerSkins.delete(canvas);
}

export class GameRenderer {
  constructor(canvas, themeId = 'stadium', onAssetLoad) {
    this.panX = 0;
    this.panY = 0;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.theme = THEMES[themeId] || THEMES.stadium;
    this.assets = createAssetStore(onAssetLoad);
  }

  setTheme(themeId) {
    if (THEMES[themeId]) {
      this.theme = THEMES[themeId];
    }
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
    }
    this.dpr = dpr;
    this.cssW = w;
    this.cssH = h;
  }

  cameraPosition(players, ball, dt) {
    // Smooth the midpoint before limiting travel at the sides of the pitch.
    const blend = dt === undefined ? 1 : -Math.expm1(-2.25 * dt);
    const x = follow(this.panX, (players[0].x + ball.x - FIELD.width) / 2, PAN_X, blend);
    const y = follow(this.panY, (players[0].y + ball.y - FIELD.height) / 2, PAN_Y, blend);
    return { x, y };
  }

  updateCamera({ players, ball }, dt) {
    const { x, y } = this.cameraPosition(players, ball, dt);
    const changed = x !== this.panX || y !== this.panY;
    this.panX = x;
    this.panY = y;
    return changed;
  }

  updateMatch(match, ball, dt) {
    const { arena, phase } = match;
    const prevView = this.view;
    const prevPhys = prevView?.arena === arena ? prevView.phys : null;
    this.updateCamera({ players: arena.players, ball }, dt);
    const continuous = Boolean(dt && prevView?.arena === arena && prevView.tick + 1 === arena.tick &&
      (phase === 'playing' || phase === 'goal'));
    const phys = { x: arena.ball.x, y: arena.ball.y, vx: arena.ball.vx, vy: arena.ball.vy };
    const ox = ball.x - phys.x, oy = ball.y - phys.y;
    const plan = buildFlightPlan(arena, ball, phase);
    const event = arena.lastStepEvents?.tick === arena.tick ? arena.lastStepEvents : null;

    if (!continuous || arena.ball.lastWallBounceTick === arena.tick || event?.concedingTeam) {
      this.launch = null;
    } else if (arena.ball.lastKickTick === arena.tick) {
      const oLen = Math.hypot(ox, oy);
      const speed = Math.hypot(phys.vx, phys.vy);
      if (oLen > 1e-6 && speed > 1e-6) {
        const nx = phys.vx / speed, ny = phys.vy / speed;
        const stepX = prevPhys ? phys.x - prevPhys.x : 0;
        const stepY = prevPhys ? phys.y - prevPhys.y : 0;
        const travel = -Math.expm1(-physics.DAMPING * DT) / physics.DAMPING;
        // Preserve only forward momentum already moving along the shot; opposite
        // or sideways incoming motion must not inflate the launch easing lag.
        const carried = Math.max(0, stepX * nx + stepY * ny);
        const gain = Math.max(0, speed * travel - carried);
        const kickSpeed = gain / travel;
        this.launch = {
          kickTick: arena.tick,
          ox, oy,
          gainX: nx * gain, gainY: ny * gain,
          kickVx: nx * kickSpeed, kickVy: ny * kickSpeed,
          initialized: false,
          startClock: 0,
          ax: 0, ay: 0, bx: 0, by: 0
        };
      } else {
        this.launch = null;
      }
    } else if (this.launch && (event?.contactPlayerId != null || arena.tick - this.launch.kickTick > 18)) {
      this.launch = null;
    }

    this.view = {
      arena, phase, tick: arena.tick,
      ball: { ...ball }, phys, ox, oy,
      x: this.panX, y: this.panY,
      plan
    };
    if (!continuous) {
      this.lastClock = null;
      this.lastArena = null;
      this.lastSampled = null;
      this.phase60 = null;
      this.dtHistory = [];
      this.frameInterval = DT;
      this.drawnTick = -1;
    }
  }

  sampleView(elapsed) {
    const now = this.view;
    if (!now) return null;
    const clock = now.tick * DT + elapsed;
    const sameDraw = this.lastArena === now.arena && this.lastClock !== null &&
      Math.abs(clock - this.lastClock) < 1e-12;
    if (sameDraw && this.lastSampled) return this.lastSampled;

    const prevDrawnTick = this.drawnTick ?? -1;
    const sameTick = this.lastArena === now.arena && prevDrawnTick === now.tick;
    const tickJump = this.lastArena === now.arena && prevDrawnTick >= 0 && now.tick > prevDrawnTick + 2;
    if (this.lastArena === now.arena && this.lastClock !== null) {
      const frameDt = clock - this.lastClock;
      if (frameDt > 0.0005 && frameDt < 0.05) {
        if (!this.dtHistory) this.dtHistory = [];
        this.dtHistory.push(frameDt);
        if (this.dtHistory.length > 7) this.dtHistory.shift();
        const sorted = [...this.dtHistory].sort((a, b) => a - b);
        this.frameInterval = sorted[Math.floor(sorted.length / 2)];
      }
    }
    this.lastArena = now.arena;
    this.lastClock = clock;
    this.drawnTick = now.tick;

    const interval = this.frameInterval ?? DT;
    const isHighRefresh = interval < DT * 0.92;
    const plan = now.plan;
    const b = now.ball;

    // 60 Hz path: steady 60 Hz draws the exact fixed-tick pose (preserving the
    // calibrated launch sequence); if browser rAF jitter skips a tick, advance
    // smoothly along free flight so the ball never stalls or double-jumps.
    if (!isHighRefresh) {
      if (!sameTick) {
        this.phase60 = this.phase60 === null || tickJump ? elapsed : Math.min(this.phase60, elapsed);
      }
      const uRaw = Math.max(0, elapsed - (this.phase60 ?? elapsed));
      if (uRaw > 1e-6 && plan && plan.uSafe > 0) {
        const u = Math.min(uRaw, plan.uSafe);
        const pos = evalFlightPlan(now.arena, plan, u);
        const fade = pos.bounced ? 0 : (plan.straight ? 0.55 ** (u / DT) : Math.max(0, 1 - u / DT) * 0.55 ** (u / DT));
        const ballOut = { ...b, x: pos.x + plan.ox * fade, y: pos.y + plan.oy * fade };
        const cam = this.cameraPosition(now.arena.players, ballOut, u);
        this.lastSampled = { ball: ballOut, x: cam.x, y: cam.y };
        return this.lastSampled;
      }
      this.lastSampled = now;
      return now;
    }

    // High-refresh (>60 Hz) path: track continuous physical flight with zero
    // steady-state lag up to the player-safe horizon uSafe.
    const uUsed = plan && plan.uSafe > 0 && elapsed > 0 ? Math.min(elapsed, plan.uSafe) : 0;
    const pos = uUsed > 0 ? evalFlightPlan(now.arena, plan, uUsed) : { x: now.phys.x, y: now.phys.y, bounced: false };
    let outX = pos.x, outY = pos.y;

    const L = this.launch;
    if (L) {
      if (pos.bounced || (now.tick > L.kickTick && (!plan || plan.uSafe <= 1e-6))) {
        this.launch = null;
      } else {
        if (!L.initialized) {
          const r = Math.min(1, interval / DT);
          L.initialized = true;
          L.startClock = now.tick * DT + uUsed;
          const kickTravel0 = -Math.expm1(-physics.DAMPING * uUsed) / physics.DAMPING;
          L.ax = r * L.ox - L.kickVx * kickTravel0;
          L.ay = r * L.oy - L.kickVy * kickTravel0;
          const damp0 = Math.exp(-physics.DAMPING * uUsed);
          L.bx = LAUNCH_SLOPE * L.gainX - L.kickVx * damp0 * DT + LAUNCH_LAM * L.ax;
          L.by = LAUNCH_SLOPE * L.gainY - L.kickVy * damp0 * DT + LAUNCH_LAM * L.ay;
        }
        const effClock = now.tick * DT + uUsed;
        const s = Math.max(0, (effClock - L.startClock) / DT);
        const decay = Math.exp(-LAUNCH_LAM * s);
        const bounceFade = plan && !plan.straight ? Math.max(0, 1 - uUsed / DT) : 1;
        const dx = (L.ax + L.bx * s) * decay * bounceFade;
        const dy = (L.ay + L.by * s) * decay * bounceFade;
        if (Math.hypot(dx, dy) < 0.01 && s > 1) {
          this.launch = null;
        } else {
          let candX = outX + dx, candY = outY + dy;
          if (!insideBallBounds(candX, candY)) {
            let sc = 1;
            for (let i = 0; i < 8; i++) {
              sc *= 0.6;
              if (insideBallBounds(outX + dx * sc, outY + dy * sc)) break;
            }
            if (insideBallBounds(outX + dx * sc, outY + dy * sc)) {
              candX = outX + dx * sc;
              candY = outY + dy * sc;
            } else {
              candX = outX;
              candY = outY;
            }
          }
          // Never allow positive forward launch lead to enter a player's contact circle.
          if (dx * now.phys.vx + dy * now.phys.vy > 0) {
            const ballR = now.arena.ballRadius;
            for (const p of now.arena.players) {
              if (Math.hypot(candX - p.x, candY - p.y) < p.r + ballR - 0.01) {
                candX = outX;
                candY = outY;
                break;
              }
            }
          }
          outX = candX;
          outY = candY;
        }
      }
    } else if ((now.ox || now.oy) && !pos.bounced) {
      const fade = (plan && !plan.straight ? Math.max(0, 1 - uUsed / DT) : 1) * (0.55 ** (uUsed / DT));
      outX += now.ox * fade;
      outY += now.oy * fade;
    }

    const ballOut = { ...b, x: outX, y: outY };
    const cam = this.cameraPosition(now.arena.players, ballOut, elapsed);
    this.lastSampled = { ball: ballOut, x: cam.x, y: cam.y };
    return this.lastSampled;
  }

  render({ players, ball, time = 0, match, elapsed, hideHud = false, hideFinishedBanner = false }) {
    this.resize();

    const ctx = this.ctx;
    const dpr = this.dpr || 1;
    const cw = this.cssW || 1280;
    const ch = this.cssH || 720;

    ctx.save();
    ctx.scale(dpr, dpr);

    ctx.fillStyle = this.theme.pitch.backdrop;
    ctx.fillRect(0, 0, cw, ch);

    // Keep the touchlines in view even with a toolbar or a wide window.
    const scale = Math.min(cw * POV_SCALE / 1920, ch / (FIELD.height + 32));
    const marginY = (ch / scale - FIELD.height) / 2;
    const maxY = Math.max(0, marginY - 16);
    const spectator = match && !match.human;
    const view = elapsed === undefined ? { ball, x: this.panX, y: this.panY } : this.sampleView(elapsed);
    const pan = spectator ? { x: 0, y: 0 } : view;
    const offsetX = (cw - FIELD.width * scale) / 2 - pan.x * scale;
    const offsetY = (marginY - Math.max(-maxY, Math.min(maxY, pan.y))) * scale;
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    this._drawPitch(ctx);
    this._drawGoals(ctx, false);
    for (const player of players) {
      this._drawPlayerTrail(ctx, player);
    }
    const skin = match?.human && localPlayerSkins.get(this.canvas);
    for (const player of players) {
      const local = match?.human && player === players[0];
      const shown = local && skin ? { ...player, skin } : player;
      this._drawPlayer(ctx, shown, time, !match || local);
    }
    this._drawBall(ctx, view.ball);
    this._drawGoals(ctx, true);

    const overlayImg = this.assets.get(this.theme.assets.pitchOverlay);
    if (overlayImg) {
      ctx.drawImage(overlayImg, -VIEW_PAD_X, -VIEW_PAD_Y, VIEW_W, VIEW_H);
    }

    ctx.restore();
    if (match && !hideHud) drawHud(ctx, match, cw, ch, dpr, { hideFinishedBanner });
  }

  // Static lobby artwork. Arena geometry is reserved for the match.
  renderMenuStage(centerX, centerY) {
    this.resize();
    const { ctx, cssW: w, cssH: h, dpr } = this;
    const x = centerX ?? w / 2;
    const y = centerY ?? h / 2;
    const radius = Math.max(w, h) * 0.76;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius);
    light.addColorStop(0, '#aedb48');
    light.addColorStop(0.38, '#539830');
    light.addColorStop(0.8, '#15522d');
    light.addColorStop(1, '#0c3524');
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, w, h);

    // Diagonal bands like the fabric of a football shirt.
    const step = Math.max(w / 9, 110);
    ctx.fillStyle = 'rgba(255,255,190,.048)';
    for (let i = 0; i < w + h; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + step / 2, 0);
      ctx.lineTo(i + step / 2 - h * 0.65, h);
      ctx.lineTo(i - h * 0.65, h);
      ctx.fill();
    }
    ctx.restore();
  }

  _drawPitch(ctx) {
    const W = FIELD.width;
    const H = FIELD.height;
    const tp = this.theme.pitch;

    // Optional full custom pitch artwork override
    const customBg = this.assets.get(this.theme.assets.pitchBackground);
    if (customBg) {
      ctx.drawImage(customBg, -VIEW_PAD_X, -VIEW_PAD_Y, VIEW_W, VIEW_H);
      return;
    }

    // Outer grass apron (richer darker green surround)
    const apronPadX = 240;
    const apronPadY = 240;
    const apronGrad = ctx.createRadialGradient(
      W * 0.5, H * 0.5, 280,
      W * 0.5, H * 0.5, W * 0.78
    );
    apronGrad.addColorStop(0, tp.apronInner);
    apronGrad.addColorStop(1, tp.apronOuter);
    ctx.fillStyle = apronGrad;
    ctx.fillRect(-apronPadX, -apronPadY, W + apronPadX * 2, H + apronPadY * 2);

    // Subtle decorative stadium technical area marking at bottom edge (like reference!)
    if (tp.showBenchZone) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.34)';
      ctx.lineWidth = 4.5;
      ctx.setLineDash([14, 12]);
      ctx.beginPath();
      const bx0 = W * 0.5 - 125;
      const bx1 = W * 0.5 + 125;
      const byTop = H + 34;
      const byBot = H + 92;
      ctx.moveTo(bx0, byBot);
      ctx.lineTo(bx0 + 18, byTop);
      ctx.lineTo(bx1 - 18, byTop);
      ctx.lineTo(bx1, byBot);
      ctx.stroke();
      ctx.setLineDash([]);

      // Three subtle entry arrows inside technical zone
      ctx.fillStyle = 'rgba(255, 255, 255, 0.38)';
      for (const ox of [-30, 0, 30]) {
        const ax = W * 0.5 + ox;
        const ay = byTop + 16;
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(ax - 7, ay + 10);
        ctx.lineTo(ax - 2.5, ay + 10);
        ctx.lineTo(ax - 2.5, ay + 20);
        ctx.lineTo(ax + 2.5, ay + 20);
        ctx.lineTo(ax + 2.5, ay + 10);
        ctx.lineTo(ax + 7, ay + 10);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // 7 alternating vertical grass stripes inside white lines
    const stripeW = W / FIELD.stripesCount;
    for (let i = 0; i < FIELD.stripesCount; i++) {
      ctx.fillStyle = i % 2 === 0 ? tp.stripeLight : tp.stripeDark;
      ctx.fillRect(i * stripeW, 0, stripeW + 0.8, H);
    }

    // Organic worn goalkeeper turf patches inside both GK boxes (subtle authentic reference detail!)
    this._drawGkTurfWear(ctx, 'left', tp.wearColor);
    this._drawGkTurfWear(ctx, 'right', tp.wearColor);

    // Subtle stadium floodlight radiance + edge vignette
    const pitchGlow = ctx.createRadialGradient(W * 0.5, H * 0.42, 120, W * 0.5, H * 0.5, W * 0.68);
    pitchGlow.addColorStop(0, tp.floodlightGlow);
    pitchGlow.addColorStop(0.75, 'rgba(0, 0, 0, 0)');
    pitchGlow.addColorStop(1, tp.vignetteEdge);
    ctx.fillStyle = pitchGlow;
    ctx.fillRect(-apronPadX, -apronPadY, W + apronPadX * 2, H + apronPadY * 2);

    // Soft top & bottom stadium floodlight pools on apron edges
    const drawLightPool = (lx, ly, lr) => {
      const g = ctx.createRadialGradient(lx, ly, 10, lx, ly, lr);
      g.addColorStop(0, 'rgba(255, 255, 210, 0.16)');
      g.addColorStop(1, 'rgba(255, 255, 210, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, lr, 0, Math.PI * 2);
      ctx.fill();
    };
    drawLightPool(W * 0.18, -75, 260);
    drawLightPool(W * 0.50, -85, 310);
    drawLightPool(W * 0.82, -75, 260);

    // White pitch lines (crisp with micro-grounding shadow)
    ctx.save();
    ctx.strokeStyle = tp.lineColor;
    ctx.lineWidth = FIELD.lineWidth;
    ctx.lineJoin = 'miter';
    ctx.shadowColor = tp.lineShadow;
    ctx.shadowBlur = 3;
    ctx.shadowOffsetY = 1;

    // Outer pitch rectangle
    ctx.lineWidth = 9;
    ctx.strokeRect(0, 0, W, H);
    ctx.lineWidth = FIELD.lineWidth;

    // Halfway line
    ctx.beginPath();
    ctx.moveTo(W * 0.5, 0);
    ctx.lineTo(W * 0.5, H);
    ctx.stroke();

    // Center circle & center spot
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, FIELD.centerCircleR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = tp.lineColor;
    ctx.beginPath();
    ctx.arc(W * 0.5, H * 0.5, 7.5, 0, Math.PI * 2);
    ctx.fill();

    // Penalty boxes & penalty arcs
    const penTop = (H - FIELD.penaltyHeight) * 0.5;
    ctx.strokeRect(0, penTop, FIELD.penaltyDepth, FIELD.penaltyHeight);
    ctx.strokeRect(W - FIELD.penaltyDepth, penTop, FIELD.penaltyDepth, FIELD.penaltyHeight);

    const arcCenterX = FIELD.penaltyDepth - FIELD.penaltyArcInset;
    const arcAngle = Math.acos(FIELD.penaltyArcInset / FIELD.penaltyArcR);

    // Left penalty arc
    ctx.beginPath();
    ctx.arc(arcCenterX, H * 0.5, FIELD.penaltyArcR, -arcAngle, arcAngle);
    ctx.stroke();

    // Right penalty arc
    ctx.beginPath();
    ctx.arc(W - arcCenterX, H * 0.5, FIELD.penaltyArcR, Math.PI - arcAngle, Math.PI + arcAngle);
    ctx.stroke();
    ctx.restore();

    // Signature Colored GK Zones (Blue Left / Red Right!)
    const gkTop = (H - FIELD.gkHeight) * 0.5;
    ctx.save();
    ctx.lineWidth = 8;

    // Blue left GK zone
    ctx.fillStyle = tp.gkBlueFill;
    ctx.fillRect(0, gkTop, FIELD.gkDepth, FIELD.gkHeight);
    ctx.strokeStyle = tp.gkBlueLine;
    ctx.beginPath();
    ctx.moveTo(4, gkTop);
    ctx.lineTo(FIELD.gkDepth, gkTop);
    ctx.lineTo(FIELD.gkDepth, gkTop + FIELD.gkHeight);
    ctx.lineTo(4, gkTop + FIELD.gkHeight);
    ctx.stroke();

    // Red right GK zone
    ctx.fillStyle = tp.gkRedFill;
    ctx.fillRect(W - FIELD.gkDepth, gkTop, FIELD.gkDepth, FIELD.gkHeight);
    ctx.strokeStyle = tp.gkRedLine;
    ctx.beginPath();
    ctx.moveTo(W - 4, gkTop);
    ctx.lineTo(W - FIELD.gkDepth, gkTop);
    ctx.lineTo(W - FIELD.gkDepth, gkTop + FIELD.gkHeight);
    ctx.lineTo(W - 4, gkTop + FIELD.gkHeight);
    ctx.stroke();
    ctx.restore();
  }

  _drawGkTurfWear(ctx, side, color) {
    const W = FIELD.width;
    const H = FIELD.height;
    const isLeft = side === 'left';
    const cy = H * 0.5;
    const dir = isLeft ? 1 : -1;
    const gx = isLeft ? 4 : W - 4;

    ctx.save();
    ctx.fillStyle = color;

    // Organic irregular worn turf patch inside GK crease (matching ref_goal_left.png)
    const pts = [
      [0, -124], [32, -118], [52, -104], [46, -86], [70, -76],
      [78, -52], [94, -34], [88, -12], [98, 10], [84, 34],
      [90, 56], [72, 74], [64, 96], [42, 108], [26, 122], [0, 124]
    ];
    ctx.beginPath();
    ctx.moveTo(gx, cy + pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const mx = gx + dir * ((prev[0] + cur[0]) * 0.5);
      const my = cy + (prev[1] + cur[1]) * 0.5;
      ctx.quadraticCurveTo(gx + dir * prev[0], cy + prev[1], mx, my);
    }
    ctx.lineTo(gx, cy + 124);
    ctx.closePath();
    ctx.fill();

    // Subtle irregular scattered grass scuff marks outside the main patch
    const flecks = [
      [78, -92, 13, 8, 0.4],
      [96, -54, 11, 7, -0.3],
      [108, -16, 12, 9, 0.2],
      [104, 24, 10, 7, -0.5],
      [92, 66, 14, 8, 0.3],
      [68, 102, 11, 7, -0.2]
    ];
    for (const [dx, dy, rx, ry, rot] of flecks) {
      ctx.beginPath();
      ctx.ellipse(gx + dir * dx, cy + dy, rx, ry, dir * rot, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Compute exact 2.5D/3D standing goal geometry (matched to Megaball reference perspective!)
  _getGoalGeom(side) {
    const W = FIELD.width;
    const GD = FIELD.goalDepth;
    const GT = GOAL_TOP;
    const GB = GOAL_BOTTOM;
    const tg = this.theme.goals;

    const isLeft = side === 'left';
    const dir = isLeft ? -1 : 1; // outward direction away from pitch
    const gx = isLeft ? -FIELD.postOffset : W + FIELD.postOffset;

    // Ground footprint
    const gFrontTop = { x: gx, y: GT };
    const gFrontBot = { x: gx, y: GB };
    const gBackTop = { x: gx + dir * GD, y: GT };
    const gBackBot = { x: gx + dir * GD, y: GB };

    // Elevated standing front crossbar (rises UP & OUTWARD from goal line!)
    const crossTop = { x: gx + dir * tg.postHeightX, y: GT - tg.postHeightY };
    const crossBot = { x: gx + dir * tg.postHeightX, y: GB - tg.postHeightY };

    // Elevated rear net support bar
    const backTop = {
      x: gx + dir * (GD + tg.backTopShiftX),
      y: GT - tg.backTopShiftY
    };
    const backBot = {
      x: gx + dir * (GD + tg.backTopShiftX),
      y: GB - tg.backTopShiftY
    };

    return {
      isLeft,
      dir,
      gx,
      gFrontTop,
      gFrontBot,
      gBackTop,
      gBackBot,
      crossTop,
      crossBot,
      backTop,
      backBot
    };
  }

  _drawGoals(ctx, foreground) {
    // Check optional custom sprite overrides first
    if (!foreground) {
      const lBack = this.assets.get(this.theme.assets.goalLeftBack);
      const rBack = this.assets.get(this.theme.assets.goalRightBack);
      if (lBack) this._drawGoalSprite(ctx, lBack, 'left');
      else this._drawStandingGoalBack(ctx, 'left');

      if (rBack) this._drawGoalSprite(ctx, rBack, 'right');
      else this._drawStandingGoalBack(ctx, 'right');
      return;
    }

    const lFront = this.assets.get(this.theme.assets.goalLeftFront);
    const rFront = this.assets.get(this.theme.assets.goalRightFront);
    if (lFront) this._drawGoalSprite(ctx, lFront, 'left');
    else this._drawStandingGoalFront(ctx, 'left');

    if (rFront) this._drawGoalSprite(ctx, rFront, 'right');
    else this._drawStandingGoalFront(ctx, 'right');
  }

  _drawGoalSprite(ctx, img, side) {
    const GD = FIELD.goalDepth;
    const padX = 56;
    const padTop = 64;
    const padBot = 24;
    const drawW = GD + padX;
    const drawH = FIELD.goalHeight + padTop + padBot;
    const x = side === 'left' ? -GD - 42 : FIELD.width - 14;
    const y = GOAL_TOP - padTop;
    ctx.drawImage(img, x, y, drawW, drawH);
  }

  // Pass 1 (UNDER players & ball): cast turf shadow, goal floor, ground rails, back net wall
  _drawStandingGoalBack(ctx, side) {
    const g = this._getGoalGeom(side);
    const tg = this.theme.goals;

    ctx.save();

    // 1. Cast ground shadow of the standing 3D goal & net grid onto the grass!
    const shX = g.dir * 26;
    const shY = 14;
    ctx.save();
    ctx.fillStyle = tg.floorTint;
    ctx.beginPath();
    ctx.moveTo(g.gFrontTop.x, g.gFrontTop.y);
    ctx.lineTo(g.gBackTop.x, g.gBackTop.y);
    ctx.lineTo(g.gBackBot.x, g.gBackBot.y);
    ctx.lineTo(g.gFrontBot.x, g.gFrontBot.y);
    ctx.closePath();
    ctx.fill();

    // Shadow of the elevated roof net mesh & crossbar projected on turf
    ctx.strokeStyle = tg.netShadow;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    const sCT = { x: g.crossTop.x + shX, y: g.crossTop.y + shY };
    const sCB = { x: g.crossBot.x + shX, y: g.crossBot.y + shY };
    const sBT = { x: g.backTop.x + shX, y: g.backTop.y + shY };
    const sBB = { x: g.backBot.x + shX, y: g.backBot.y + shY };
    const rows = 13;
    for (let i = 0; i <= rows; i++) {
      const t = i / rows;
      ctx.moveTo(this._lerp(sCT.x, sCB.x, t), this._lerp(sCT.y, sCB.y, t));
      ctx.lineTo(this._lerp(sBT.x, sBB.x, t), this._lerp(sBT.y, sBB.y, t));
    }
    for (let j = 1; j <= 3; j++) {
      const u = j / 4;
      ctx.moveTo(this._lerp(sCT.x, sBT.x, u), this._lerp(sCT.y, sBT.y, u));
      ctx.lineTo(this._lerp(sCB.x, sBB.x, u), this._lerp(sCB.y, sBB.y, u));
    }
    ctx.stroke();

    // Shadow of standing posts & crossbar silhouette
    ctx.lineWidth = 11;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(g.gFrontTop.x, g.gFrontTop.y);
    ctx.lineTo(sCT.x, sCT.y);
    ctx.lineTo(sCB.x, sCB.y);
    ctx.lineTo(g.gFrontBot.x, g.gFrontBot.y);
    ctx.moveTo(sCT.x, sCT.y);
    ctx.lineTo(sBT.x, sBT.y);
    ctx.lineTo(sBB.x, sBB.y);
    ctx.lineTo(sCB.x, sCB.y);
    ctx.stroke();
    ctx.restore();

    // 2. Back vertical net wall (drawn UNDER players/ball so ball sits IN FRONT of back net!)
    this._drawQuadNet(ctx, g.backTop, g.gBackTop, g.gBackBot, g.backBot, 3, 13, tg.netBackStroke, 2.2, 0);

    // 3. Top side net wall (farther north from camera, slightly behind players near top post)
    this._drawQuadNet(ctx, g.crossTop, g.backTop, g.gBackTop, g.gFrontTop, 4, 4, tg.netBackStroke, 2.4, 0);

    // 4. Ground base pipes (top ground bar, back ground bar, bottom ground bar)
    const tubeW = this.theme.goalStyle === 'wood' ? 11 : 9.5;
    this._drawGoalTube(ctx, g.gFrontTop, g.gBackTop, tubeW);
    this._drawGoalTube(ctx, g.gBackTop, g.gBackBot, tubeW);
    this._drawGoalTube(ctx, g.gBackBot, g.gFrontBot, tubeW);

    // Rear vertical stanchion posts (back corners rising from ground to rear top rail)
    this._drawGoalTube(ctx, g.gBackTop, g.backTop, tubeW * 0.92);
    this._drawGoalTube(ctx, g.gBackBot, g.backBot, tubeW * 0.92);

    // Rear upper horizontal rail connecting top & bottom back stanchions
    this._drawGoalTube(ctx, g.backTop, g.backBot, tubeW * 0.88);

    ctx.restore();
  }

  // Pass 2 (OVER players & ball): roof net, bottom side net, standing front uprights, elevated crossbar & team pad!
  _drawStandingGoalFront(ctx, side) {
    const g = this._getGoalGeom(side);
    const tg = this.theme.goals;
    const isWood = this.theme.goalStyle === 'wood';

    ctx.save();

    // 1. Elevated roof net (stretching between elevated front crossbar & rear top rail — players go UNDER it!)
    this._drawQuadNet(ctx, g.crossTop, g.backTop, g.backBot, g.crossBot, 3, 14, tg.netStroke, 2.7, 3.2);

    // 2. Bottom side net face (fully facing camera on the south side of the goal!)
    this._drawQuadNet(ctx, g.crossBot, g.backBot, g.gBackBot, g.gFrontBot, 4, 4, tg.netStroke, 2.6, 0);

    // 3. Re-stroke bottom trapezoidal frame bars cleanly over the bottom side net cords (crisp enclosed metal window!)
    const sideTubeW = isWood ? 11.5 : 10;
    this._drawGoalTube(ctx, g.gBackBot, g.gFrontBot, sideTubeW * 0.96);
    this._drawGoalTube(ctx, g.gBackBot, g.backBot, sideTubeW * 0.94);

    // Upper side support bars (connecting elevated crossbar corners to rear top stanchions)
    this._drawGoalTube(ctx, g.crossTop, g.backTop, sideTubeW);
    this._drawGoalTube(ctx, g.crossBot, g.backBot, sideTubeW);

    // Standing front posts and elevated crossbar with the team-colored center pad
    const mainTubeW = isWood ? 20 : 2 * FIELD.postRadius;
    this._drawGoalTube(ctx, g.gFrontTop, g.crossTop, mainTubeW);
    this._drawGoalTube(ctx, g.gFrontBot, g.crossBot, mainTubeW);
    this._drawCrossbarWithPad(ctx, g.crossTop, g.crossBot, mainTubeW + 1.5, g.isLeft);

    // 6. Jungle wood theme extra details: knotted team-colored rope bindings at top & bottom corners!
    if (isWood) {
      this._drawWoodRopeKnot(ctx, g.crossTop, g.isLeft);
      this._drawWoodRopeKnot(ctx, g.crossBot, g.isLeft);
    }

    ctx.restore();
  }

  // Draws a perspective-mapped net mesh across any 4-corner quad (p00, p10, p11, p01)
  _drawQuadNet(ctx, p00, p10, p11, p01, cols, rows, strokeColor, lineWidth, sagPx = 0) {
    ctx.save();
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();

    // Horizontal/cross strands (between u=0 and u=1)
    for (let r = 1; r < rows; r++) {
      const v = r / rows;
      const ax = this._lerp(p00.x, p01.x, v);
      const ay = this._lerp(p00.y, p01.y, v);
      const bx = this._lerp(p10.x, p11.x, v);
      const by = this._lerp(p10.y, p11.y, v);
      ctx.moveTo(ax, ay);
      if (sagPx !== 0) {
        const mx = (ax + bx) * 0.5;
        const my = (ay + by) * 0.5 + sagPx;
        ctx.quadraticCurveTo(mx, my, bx, by);
      } else {
        ctx.lineTo(bx, by);
      }
    }

    // Longitudinal strands (between v=0 and v=1)
    for (let c = 1; c < cols; c++) {
      const u = c / cols;
      const ax = this._lerp(p00.x, p10.x, u);
      const ay = this._lerp(p00.y, p10.y, u);
      const bx = this._lerp(p01.x, p11.x, u);
      const by = this._lerp(p01.y, p11.y, u);
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }

    ctx.stroke();
    ctx.restore();
  }

  // Draws a 3D cylindrical shaded pipe/log segment with crisp outline & specular highlight
  _drawGoalTube(ctx, a, b, width) {
    const tg = this.theme.goals;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // Normal vector perpendicular to segment for cylindrical shading offset
    const nx = -dy / len;
    const ny = dx / len;
    // Prefer highlight toward top-left
    const sign = (nx + ny) < 0 ? 1 : -1;
    const hx = nx * sign;
    const hy = ny * sign;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 1. Crisp dark cartoon/vector outer border
    ctx.strokeStyle = tg.outlineColor;
    ctx.lineWidth = width + 4.4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // 2. Dark underside shade
    ctx.strokeStyle = tg.pipeDark;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    // 3. Main body tone shifted slightly toward light
    ctx.strokeStyle = tg.pipeMid;
    ctx.lineWidth = width * 0.78;
    ctx.beginPath();
    ctx.moveTo(a.x + hx * width * 0.08, a.y + hy * width * 0.08);
    ctx.lineTo(b.x + hx * width * 0.08, b.y + hy * width * 0.08);
    ctx.stroke();

    // 4. Crisp specular highlight strip along lit edge
    ctx.strokeStyle = tg.pipeLight;
    ctx.lineWidth = width * 0.30;
    ctx.beginPath();
    ctx.moveTo(a.x + hx * width * 0.24, a.y + hy * width * 0.24);
    ctx.lineTo(b.x + hx * width * 0.24, b.y + hy * width * 0.24);
    ctx.stroke();

    ctx.restore();
  }

  _drawCrossbarWithPad(ctx, a, b, width, isLeft) {
    const tg = this.theme.goals;

    // Draw full standing cylindrical crossbar first
    this._drawGoalTube(ctx, a, b, width);

    // Draw signature centered team-colored bumper pad (29% .. 71% of crossbar length)
    const p1 = { x: this._lerp(a.x, b.x, 0.29), y: this._lerp(a.y, b.y, 0.29) };
    const p2 = { x: this._lerp(a.x, b.x, 0.71), y: this._lerp(a.y, b.y, 0.71) };
    const padW = width + 1.8;

    const padLight = isLeft ? tg.bluePadLight : tg.redPadLight;
    const padMid = isLeft ? tg.bluePadMid : tg.redPadMid;
    const padDark = isLeft ? tg.bluePadDark : tg.redPadDark;

    ctx.save();
    ctx.lineCap = 'butt';

    // Pad dark outline
    ctx.strokeStyle = tg.outlineColor;
    ctx.lineWidth = padW + 4.2;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y - 1.5);
    ctx.lineTo(p2.x, p2.y + 1.5);
    ctx.stroke();

    // Pad cylindrical gradient across X (vertical crossbar)
    const grad = ctx.createLinearGradient(p1.x - padW * 0.5, p1.y, p1.x + padW * 0.5, p1.y);
    grad.addColorStop(0.0, padLight);
    grad.addColorStop(0.32, padLight);
    grad.addColorStop(0.68, padMid);
    grad.addColorStop(1.0, padDark);

    ctx.strokeStyle = grad;
    ctx.lineWidth = padW;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();

    // Crisp glossy vertical sheen on left edge of pad
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(p1.x - padW * 0.24, p1.y + 6);
    ctx.lineTo(p2.x - padW * 0.24, p2.y - 6);
    ctx.stroke();

    // Diagonal glossy reflection stripe (like ref_goal_left.png!)
    const ry = this._lerp(p1.y, p2.y, 0.22);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.moveTo(p1.x - padW * 0.34, ry + 7);
    ctx.lineTo(p1.x + padW * 0.16, ry - 4);
    ctx.stroke();

    ctx.restore();
  }

  _drawWoodRopeKnot(ctx, pt, isLeft) {
    const tg = this.theme.goals;
    const col = isLeft ? tg.bluePadMid : tg.redPadMid;
    const hi = isLeft ? tg.bluePadLight : tg.redPadLight;
    ctx.save();
    ctx.translate(pt.x, pt.y);
    ctx.fillStyle = col;
    ctx.strokeStyle = tg.outlineColor;
    ctx.lineWidth = 2.6;
    for (const dy of [-5, 3]) {
      ctx.beginPath();
      ctx.ellipse(0, dy, 10.5, 5.2, isLeft ? -0.25 : 0.25, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = hi;
    ctx.beginPath();
    ctx.ellipse(-2, -6, 4.5, 1.8, -0.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Tapered sprint trail drawn from the supplied trail points.
  _drawPlayerTrail(ctx, p) {
    const hist = p.sprintTrail;
    if (!hist || hist.length < 2) return;

    const tp = this.theme.players;
    const isBlue = p.team === 'blue';
    const [cr, cg, cb] = isBlue ? tp.blueTrailCore : tp.redTrailCore;
    const [hr, hg, hb] = isBlue ? tp.blueTrailHot : tp.redTrailHot;

    // Build clean spine starting at exact current player center up to trailMaxLen
    const spine = [{ x: p.x, y: p.y, life: Math.max(0.2, hist[0].life) }];
    let totalLen = 0;
    const maxLen = tp.trailMaxLen;

    for (let i = 0; i < hist.length; i++) {
      const prev = spine[spine.length - 1];
      const cur = hist[i];
      const seg = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      if (seg < 2.0) continue;
      if (totalLen + seg >= maxLen) {
        const remain = maxLen - totalLen;
        const frac = remain / seg;
        spine.push({
          x: prev.x + (cur.x - prev.x) * frac,
          y: prev.y + (cur.y - prev.y) * frac,
          life: cur.life
        });
        totalLen = maxLen;
        break;
      }
      spine.push({ x: cur.x, y: cur.y, life: cur.life });
      totalLen += seg;
    }

    if (spine.length < 2 || totalLen < 8) return;

    const headLife = Math.min(1, spine[0].life);
    const tailPt = spine[spine.length - 1];

    // Helper to build a smoothly tapered ribbon polygon along the spine
    const buildConePath = (widthScale) => {
      const leftPts = [];
      const rightPts = [];
      let dist = 0;

      for (let i = 0; i < spine.length; i++) {
        if (i > 0) {
          dist += Math.hypot(spine[i].x - spine[i - 1].x, spine[i].y - spine[i - 1].y);
        }
        const t = totalLen > 0 ? dist / totalLen : 0; // 0 at player -> 1 at tail tip

        // Tangent direction
        let tx, ty;
        if (i === 0) {
          tx = spine[1].x - spine[0].x;
          ty = spine[1].y - spine[0].y;
        } else if (i === spine.length - 1) {
          tx = spine[i].x - spine[i - 1].x;
          ty = spine[i].y - spine[i - 1].y;
        } else {
          tx = spine[i + 1].x - spine[i - 1].x;
          ty = spine[i + 1].y - spine[i - 1].y;
        }
        const tLen = Math.hypot(tx, ty) || 1;
        const nx = -ty / tLen;
        const ny = tx / tLen;

        // Wide right behind player circle (~0.90*r), tapering cleanly to rounded comet tip (~0.20*r)
        const halfW = p.r * (0.90 * (1 - t * 0.76) + 0.04) * widthScale;
        leftPts.push({ x: spine[i].x + nx * halfW, y: spine[i].y + ny * halfW });
        rightPts.push({ x: spine[i].x - nx * halfW, y: spine[i].y - ny * halfW });
      }

      // Compute tip tangent for rounded teardrop tail end
      const prevTail = spine[spine.length - 2];
      const tipDx = tailPt.x - prevTail.x;
      const tipDy = tailPt.y - prevTail.y;
      const tipAngle = Math.atan2(tipDy, tipDx);
      const tipR = p.r * 0.24 * widthScale;

      ctx.beginPath();
      ctx.moveTo(leftPts[0].x, leftPts[0].y);
      for (let i = 1; i < leftPts.length; i++) {
        ctx.lineTo(leftPts[i].x, leftPts[i].y);
      }
      ctx.arc(tailPt.x, tailPt.y, tipR, tipAngle - Math.PI * 0.5, tipAngle + Math.PI * 0.5, false);
      for (let i = rightPts.length - 1; i >= 0; i--) {
        ctx.lineTo(rightPts[i].x, rightPts[i].y);
      }
      ctx.closePath();
    };

    ctx.save();

    // Pass 1: Soft outer feathered aura glow (matches soft blurred comet edge in reference!)
    const outerGrad = ctx.createLinearGradient(p.x, p.y, tailPt.x, tailPt.y);
    outerGrad.addColorStop(0.0, `rgba(${cr}, ${cg}, ${cb}, ${(0.72 * headLife).toFixed(3)})`);
    outerGrad.addColorStop(0.65, `rgba(${cr}, ${cg}, ${cb}, ${(0.48 * headLife).toFixed(3)})`);
    outerGrad.addColorStop(1.0, `rgba(${cr}, ${cg}, ${cb}, 0)`);
    ctx.save();
    ctx.shadowColor = `rgba(${cr}, ${cg}, ${cb}, ${(0.80 * headLife).toFixed(3)})`;
    ctx.shadowBlur = 18;
    ctx.fillStyle = outerGrad;
    buildConePath(1.16);
    ctx.fill();
    ctx.restore();

    // Pass 2: Bold saturated comet core (rich solid color like РОНАЛДО 7 & Эль Манжо!)
    const coreGrad = ctx.createLinearGradient(p.x, p.y, tailPt.x, tailPt.y);
    coreGrad.addColorStop(0.0, `rgba(${cr}, ${cg}, ${cb}, ${(0.98 * headLife).toFixed(3)})`);
    coreGrad.addColorStop(0.70, `rgba(${cr}, ${cg}, ${cb}, ${(0.86 * headLife).toFixed(3)})`);
    coreGrad.addColorStop(0.92, `rgba(${cr}, ${cg}, ${cb}, ${(0.45 * headLife).toFixed(3)})`);
    coreGrad.addColorStop(1.0, `rgba(${cr}, ${cg}, ${cb}, ${(0.08 * headLife).toFixed(3)})`);
    ctx.fillStyle = coreGrad;
    buildConePath(0.96);
    ctx.fill();

    // Pass 3: Subtle bright inner energy streak
    const hotGrad = ctx.createLinearGradient(p.x, p.y, tailPt.x, tailPt.y);
    hotGrad.addColorStop(0.0, `rgba(${hr}, ${hg}, ${hb}, ${(0.48 * headLife).toFixed(3)})`);
    hotGrad.addColorStop(0.55, `rgba(${hr}, ${hg}, ${hb}, ${(0.22 * headLife).toFixed(3)})`);
    hotGrad.addColorStop(1.0, `rgba(${hr}, ${hg}, ${hb}, 0)`);
    ctx.fillStyle = hotGrad;
    buildConePath(0.50);
    ctx.fill();

    ctx.restore();
  }

  _drawPlayer(ctx, p, time, showBars) {
    const tp = this.theme.players;
    const isBlue = p.team === 'blue';
    const ringColor = isBlue ? tp.blueRing : tp.redRing;
    const darkRing = isBlue ? tp.blueRingDark : tp.redRingDark;
    const fillTop = isBlue ? tp.blueFillTop : tp.redFillTop;
    const fillBot = isBlue ? tp.blueFillBot : tp.redFillBot;

    ctx.save();

    // 1. Ground drop shadow (soft grounded ellipse)
    ctx.fillStyle = 'rgba(12, 34, 6, 0.26)';
    ctx.beginPath();
    ctx.ellipse(p.x + 1, p.y + p.r * 0.20, p.r * 0.98, p.r * 0.86, 0, 0, Math.PI * 2);
    ctx.fill();

    // Player ring and flash use presentation state from the scene.
    const { kickRing, strikeFlash } = p;
    if (kickRing || strikeFlash) {
      const isSuper = (kickRing ?? strikeFlash.kind) === 'super';
      const alpha = kickRing ? 1 : Math.min(1, (1 - strikeFlash.progress) * 2);
      const ringW = isSuper ? tp.superRingWidth : tp.kickRingWidth;
      const pulse = isSuper ? 1 + Math.sin(time * 26) * 0.08 : 1;
      // Hug right outside the player's team border with zero gap (like СВЕТИК in reference!)
      const ringRadius = p.r + ringW * 0.48 * pulse;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
      ctx.shadowColor = isSuper ? tp.superRingGlow : tp.kickRingGlow;
      ctx.shadowBlur = isSuper ? 26 : 16;

      ctx.beginPath();
      ctx.arc(p.x, p.y, ringRadius, 0, Math.PI * 2);
      ctx.strokeStyle = isSuper ? tp.superRingColor : tp.kickRingColor;
      ctx.lineWidth = ringW;
      ctx.stroke();

      // Bright crisp inner glow rim for extra punch (especially on super-kick!)
      if (isSuper) {
        ctx.shadowBlur = 0;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = tp.superRingInner;
        ctx.lineWidth = 4;
        ctx.stroke();
      }
      ctx.restore();
    }

    if (strikeFlash) {
      const { kind, progress } = strikeFlash;
      const isSuper = kind === 'super';
      const waveR = p.r + 12 + progress * (isSuper ? 28 : 16);
      ctx.save();
      ctx.beginPath();
      ctx.arc(p.x, p.y, waveR, 0, Math.PI * 2);
      ctx.strokeStyle = isSuper
        ? `rgba(255, 200, 20, ${(1 - progress) * 0.85})`
        : `rgba(255, 238, 40, ${(1 - progress) * 0.65})`;
      ctx.lineWidth = isSuper ? 6.5 : 4.0;
      ctx.stroke();
      ctx.restore();
    }

    drawPlayerMedallion(ctx, tp, this.assets, {
      ...p,
      avatarSrc:
        this.theme.assets.avatars[p.name] ||
        this.theme.assets.avatars[p.presetId] ||
        null
    });

    // Defender role shield badge (Section 2: visible role marker without changing hitbox)
    if (p.role === 'defender') {
      drawDefenderBadge(ctx, p.x + p.r * 0.72, p.y - p.r * 0.72, isBlue);
    }

    if (showBars && p.stamina !== undefined) {
      const top = p.y - p.r - 22;
      const barY = top < 0 ? p.y + p.r + 22 : top;
      ctx.fillStyle = '#17243f';
      ctx.fillRect(p.x - 26, barY, 52, 12);
      ctx.fillStyle = '#52e783';
      ctx.fillRect(p.x - 25, barY + 1, 50 * p.stamina, 4);
      ctx.fillStyle = p.charge >= 1 ? '#ffce43' : '#ff5757';
      ctx.fillRect(p.x - 25, barY + 7, 50 * p.charge, 4);
    }

    // Player nameplate
    const displayName = p.clubTag ? `[${p.clubTag}] ${p.name}` : p.name;
    ctx.font = '700 13px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = tp.nameplateStroke;
    ctx.strokeText(displayName, p.x, p.y + p.r + 4);
    ctx.fillStyle = tp.nameplateColor;
    ctx.fillText(displayName, p.x, p.y + p.r + 4);

    ctx.restore();
  }

  _drawBall(ctx, b) {
    const tb = this.theme.ball;
    const ballImg = this.assets.get(this.theme.assets.ballSprite);

    ctx.save();

    // Soft grounded turf shadow
    ctx.fillStyle = tb.shadow;
    ctx.beginPath();
    ctx.ellipse(b.x + 1.5, b.y + 4.8, b.r * 0.96, b.r * 0.76, 0, 0, Math.PI * 2);
    ctx.fill();

    if (ballImg) {
      ctx.drawImage(ballImg, b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
      ctx.restore();
      return;
    }

    // Crisp 3D sphere shading
    const grad = ctx.createRadialGradient(
      b.x - b.r * 0.32,
      b.y - b.r * 0.34,
      1.2,
      b.x,
      b.y,
      b.r
    );
    grad.addColorStop(0, tb.light);
    grad.addColorStop(0.72, tb.mid);
    grad.addColorStop(1, tb.shade);

    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();

    // Classic crisp soccer pentagon pattern (NO spin rotation — matches original Megaball!)
    ctx.save();
    ctx.beginPath();
    ctx.arc(b.x, b.y, b.r - 1.2, 0, Math.PI * 2);
    ctx.clip();

    ctx.translate(b.x, b.y);
    ctx.fillStyle = tb.patch;

    // Center pentagon
    this._drawPolygon(ctx, -0.8, -0.5, b.r * 0.42, 5);
    ctx.fill();

    // Outer patches + subtle seam lines
    ctx.strokeStyle = 'rgba(30, 41, 59, 0.32)';
    ctx.lineWidth = 1.0;
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI * 0.5;
      const ox = Math.cos(a) * b.r * 0.96;
      const oy = Math.sin(a) * b.r * 0.96;
      ctx.beginPath();
      ctx.moveTo(-0.8 + Math.cos(a) * b.r * 0.36, -0.5 + Math.sin(a) * b.r * 0.36);
      ctx.lineTo(ox * 0.78, oy * 0.78);
      ctx.stroke();

      this._drawPolygon(ctx, ox, oy, b.r * 0.37, 5);
      ctx.fill();
    }
    ctx.restore();

    // Crisp dark outer outline
    ctx.beginPath();
    ctx.lineWidth = 2.4;
    ctx.arc(b.x, b.y, b.r - ctx.lineWidth * 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = tb.outline;
    ctx.stroke();

    ctx.restore();
  }

  _lerp(a, b, t) {
    return a + (b - a) * t;
  }

  _drawPolygon(ctx, cx, cy, r, sides) {
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
      const a = (i * Math.PI * 2) / sides - Math.PI * 0.5;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }
}

function resolvePlayerInitials(name, presetId) {
  if (presetId === 'kerzhakov') return 'КР';
  if (presetId === 'buffon') return 'БФ';
  if (presetId === 'dida') return 'ДД';
  const clean = String(name || '').replace(/[^\p{L}\p{N}]/gu, '');
  return clean.slice(0, 2).toUpperCase() || 'ИГ';
}

const TEAM_BAND = 5.5;
const AURA_SIZE = 5;

function skinRadius(radius, skin) {
  return radius - TEAM_BAND - skin.outlineWidth;
}

// Only the team supplies the outer colour. A short radial fade keeps it
// legible on grass without blurring the sprite or changing its play radius.
function drawTeamAura(ctx, p, color) {
  const outer = p.r + AURA_SIZE;
  // Fade on both sides so the team colour does not fill the gap next to the pattern.
  const glow = ctx.createRadialGradient(p.x, p.y, p.r - TEAM_BAND, p.x, p.y, outer);
  glow.addColorStop(0, color + '00');
  glow.addColorStop(0.44, color + '48');
  glow.addColorStop(0.67, color + '1c');
  glow.addColorStop(0.84, color + '08');
  glow.addColorStop(1, color + '00');
  ctx.fillStyle = glow;
  ctx.fillRect(p.x - outer, p.y - outer, 2 * outer, 2 * outer);
}

function drawPlayerMedallion(ctx, tp, assets, p) {
  const isBlue = p.team !== 'red';
  const ringColor = isBlue ? tp.blueRing : tp.redRing;
  const darkRing = isBlue ? tp.blueRingDark : tp.redRingDark;
  const fillTop = isBlue ? tp.blueFillTop : tp.redFillTop;
  const fillBot = isBlue ? tp.blueFillBot : tp.redFillBot;

  const avatarSrc = p.avatarSrc || null;
  const avatarImg = avatarSrc && assets ? assets.get(avatarSrc) : null;

  ctx.save();
  if (!p.kickRing && !p.strikeFlash) drawTeamAura(ctx, p, ringColor);
  ctx.beginPath();
  // Keep oversized layers out of the translucent team band.
  ctx.arc(p.x, p.y, p.r - TEAM_BAND, 0, Math.PI * 2);
  ctx.clip();

  if (p.skin) {
    drawSkin(ctx, p.skin, p.x, p.y, skinRadius(p.r, p.skin));
    drawSkinOutline(ctx, p.skin, p.x, p.y, p.r - TEAM_BAND);
    drawFacingDot(ctx, p);
  } else if (avatarImg) {
    ctx.drawImage(avatarImg, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
  } else {
    const bodyGrad = ctx.createRadialGradient(
      p.x - p.r * 0.32,
      p.y - p.r * 0.36,
      p.r * 0.08,
      p.x,
      p.y,
      p.r
    );
    bodyGrad.addColorStop(0, fillTop);
    bodyGrad.addColorStop(1, fillBot);
    ctx.fillStyle = bodyGrad;
    ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
    ctx.beginPath();
    ctx.moveTo(p.x - p.r, p.y - p.r * 0.25);
    ctx.lineTo(p.x + p.r, p.y - p.r * 0.72);
    ctx.lineTo(p.x + p.r, p.y - p.r * 0.12);
    ctx.lineTo(p.x - p.r, p.y + p.r * 0.35);
    ctx.closePath();
    ctx.fill();

    const sheenGrad = ctx.createLinearGradient(p.x, p.y - p.r, p.x, p.y);
    sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0.32)');
    sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = sheenGrad;
    ctx.beginPath();
    ctx.ellipse(p.x, p.y - p.r * 0.52, p.r * 0.78, p.r * 0.44, 0, 0, Math.PI * 2);
    ctx.fill();

    drawFacingDot(ctx, p);

    const initials = resolvePlayerInitials(p.name, p.presetId);
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1.5;
    ctx.font = '900 20px "Rubik", "Arial Black", "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials, p.x, p.y + 1);
  }
  ctx.restore();

  // A dark separator keeps even a red outline on a blue player unambiguous.
  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r - 2.1, 0, Math.PI * 2);
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = ringColor + 'a6';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(p.x, p.y, p.r - TEAM_BAND, 0, Math.PI * 2);
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = p.skin ? '#111927' : 'rgba(255, 255, 255, 0.42)';
  ctx.stroke();

  ctx.beginPath();
  ctx.lineWidth = 1.15;
  ctx.arc(p.x, p.y, p.r - ctx.lineWidth * 0.5, 0, Math.PI * 2);
  ctx.strokeStyle = darkRing + 'ad';
  ctx.stroke();
}

function drawFacingDot(ctx, p) {
  const faceDist = p.skin ? skinRadius(p.r, p.skin) * 0.8 : p.r * 0.69;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.beginPath();
  ctx.arc(p.x + (p.facingX ?? 0) * faceDist, p.y + (p.facingY ?? 1) * faceDist, 3.8, 0, Math.PI * 2);
  if (p.skin) {
    // Keep the direction marker legible on white patterns.
    ctx.strokeStyle = 'rgba(10, 23, 40, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
  ctx.fill();
}

const showcaseAssetStore = createAssetStore();

/**
 * Render a 1:1 procedural player token onto a dedicated showcase canvas
 * (used for the central skin showcase and flanking party slots).
 */
export function renderPlayerShowcaseCanvas(canvas, themeId = 'stadium', {
  name = 'Игрок',
  presetId = 'kerzhakov',
  skin = null,
  team = 'blue',
  clubTag = '',
  fit = 'stage'
} = {}) {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(24, Math.round(rect.width || canvas.clientWidth || 156));
  const cssH = Math.max(24, Math.round(rect.height || canvas.clientHeight || 156));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const theme = THEMES[themeId] || THEMES.stadium;
  const tp = theme.players;
  const baseRadius = 35.5;
  const isBadge = fit === 'badge' || fit === 'preview';
  const fitScale = fit === 'preview' ? 0.5 * baseRadius / (baseRadius + AURA_SIZE)
    : isBadge ? 0.49 : 0.39;
  const targetRadius = Math.min(cssW, cssH) * fitScale;
  const scale = targetRadius / baseRadius;

  ctx.translate(cssW * 0.5, cssH * (isBadge ? 0.5 : 0.47));
  ctx.scale(scale, scale);

  if (!isBadge) {
    // Ground drop shadow matched to pitch token
    ctx.fillStyle = 'rgba(8, 22, 6, 0.36)';
    ctx.beginPath();
    ctx.ellipse(1.5, baseRadius * 0.28, baseRadius * 1.04, baseRadius * 0.88, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  const avatarSrc =
    theme.assets?.avatars?.[name] ||
    theme.assets?.avatars?.[presetId] ||
    null;

  drawPlayerMedallion(ctx, tp, showcaseAssetStore, {
    x: 0,
    y: 0,
    r: baseRadius,
    team,
    name,
    presetId,
    skin,
    clubTag,
    facingX: 0,
    facingY: 1,
    avatarSrc
  });

  ctx.restore();
  // CSS pixels per 100 editor units, for pointer movement on the preview.
  return skin ? skinRadius(baseRadius, skin) * scale : targetRadius;
}

const HUD_DARK_OUTLINE = '#262d2c';

function easeOutBack(t, overshoot = 1.7) {
  const x = t - 1;
  return 1 + (overshoot + 1) * x * x * x + overshoot * x * x;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function drawDefenderBadge(ctx, cx, cy, isBlue) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.moveTo(0, -10.5);
  ctx.lineTo(9.2, -6.8);
  ctx.lineTo(7.8, 3.4);
  ctx.quadraticCurveTo(4.5, 8.6, 0, 10.6);
  ctx.quadraticCurveTo(-4.5, 8.6, -7.8, 3.4);
  ctx.lineTo(-9.2, -6.8);
  ctx.closePath();

  ctx.fillStyle = isBlue ? '#1574e8' : '#d61c24';
  ctx.fill();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = '#ffd84d';
  ctx.stroke();

  ctx.lineWidth = 1.1;
  ctx.strokeStyle = '#182028';
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(0, -4.5);
  ctx.lineTo(3.6, -2.5);
  ctx.lineTo(2.8, 2.5);
  ctx.lineTo(0, 4.4);
  ctx.lineTo(-2.8, 2.5);
  ctx.lineTo(-3.6, -2.5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawHud(ctx, match, w, h, dpr, opts = {}) {
  const { phase, seconds, score, human, scorer, overtime, overtimeBannerTicks } = match;
  const scale = Math.min(w / 550, Math.max(0.75, Math.min(w / 1280, h / 720)));
  ctx.save();
  ctx.scale(dpr * scale, dpr * scale);

  const vw = w / scale;
  const vh = h / scale;
  const goalElapsed = phase === 'goal' ? Math.max(0, 3 - match.delay * DT) : -1;
  drawTopScoreboard(ctx, seconds, score, scorer, goalElapsed, Boolean(overtime));

  if (phase === 'countdown') {
    const countdownElapsed = Math.max(0, 3 - match.delay * DT);
    const digit = Math.max(1, Math.min(3, Math.ceil(match.delay * DT)));
    drawCountdownDigit(ctx, vw * 0.5, vh * 0.5 - 78, digit, countdownElapsed % 1);
  } else if (phase === 'playing' && overtime && overtimeBannerTicks > 0) {
    const t = Math.max(0, 2.2 - overtimeBannerTicks * DT);
    drawGoldenGoalBanner(ctx, vw * 0.5, vh * 0.5 - 42, t);
  } else if (phase === 'playing' && match.arena.tick * DT < 0.96) {
    drawStartBanner(ctx, vw * 0.5, vh * 0.5 - 42, match.arena.tick * DT);
  } else if (phase === 'goal') {
    drawGoalBanner(ctx, vw * 0.5, vh * 0.5 - 56, match, goalElapsed);
  } else if (phase === 'finished' && !opts.hideFinishedBanner) {
    drawFinishedBanner(ctx, vw * 0.5, vh * 0.5 - 52, score, human);
  }

  ctx.restore();
}

function drawTopScoreboard(ctx, seconds, score, scorer, goalElapsed, overtime = false) {
  const pad = n => String(n).padStart(2, '0');
  const x = 14;
  const y = 12;
  const w = 178;
  const h = 38;
  const capW = 38;
  const r = 9;

  ctx.save();
  // Subtle drop shadow under the pill
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.32)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
  ctx.restore();

  // Left blue score cap (matches blue team on the left side of the pitch)
  const blueGrad = ctx.createLinearGradient(0, y, 0, y + h);
  blueGrad.addColorStop(0, '#1fc0ff');
  blueGrad.addColorStop(1, '#0296e0');
  ctx.fillStyle = blueGrad;
  ctx.beginPath();
  ctx.roundRect(x, y, capW, h, [r, 0, 0, r]);
  ctx.fill();

  // Right red score cap (matches red team on the right side of the pitch)
  const redGrad = ctx.createLinearGradient(0, y, 0, y + h);
  redGrad.addColorStop(0, '#f0161e');
  redGrad.addColorStop(1, '#cf0008');
  ctx.fillStyle = redGrad;
  ctx.beginPath();
  ctx.roundRect(x + w - capW, y, capW, h, [0, r, r, 0]);
  ctx.fill();

  // Subtle top glossy highlight inside caps
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.beginPath();
  ctx.roundRect(x + 1, y + 1, w - 2, h * 0.42, [r - 1, r - 1, 2, 2]);
  ctx.fill();

  // Vertical separators and outer dark border
  ctx.strokeStyle = overtime ? '#ffd83b' : '#16202b';
  ctx.lineWidth = overtime ? 2.2 : 1.6;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.moveTo(x + capW, y);
  ctx.lineTo(x + capW, y + h);
  ctx.moveTo(x + w - capW, y);
  ctx.lineTo(x + w - capW, y + h);
  ctx.stroke();

  // Score digits with brief pop animation when a goal is scored
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const pop = goalElapsed >= 0 && goalElapsed < 0.24
    ? 1 + 0.24 * Math.sin((goalElapsed / 0.24) * Math.PI)
    : 1;

  const drawScoreNum = (val, cx, boosted) => {
    ctx.save();
    ctx.translate(cx, y + h * 0.5 + 1);
    if (boosted) ctx.scale(pop, pop);
    ctx.font = '900 22px "Trebuchet MS", "Arial Black", sans-serif';
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fillText(val, 0, 1.5);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(val, 0, 0);
    ctx.restore();
  };

  drawScoreNum(score.blue, x + capW * 0.5, scorer === 'blue');
  drawScoreNum(score.red, x + w - capW * 0.5, scorer === 'red');

  // Center translucent timer text
  const clock = (overtime ? '+' : '') + pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);
  ctx.font = overtime ? '800 18px "Trebuchet MS", "Segoe UI", Arial, sans-serif' : '800 21px "Trebuchet MS", "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = 'rgba(0, 0, 0, 0.40)';
  ctx.fillText(clock, x + w * 0.5, y + h * 0.5 + 2.5);
  ctx.fillStyle = overtime ? '#ffe066' : '#ffffff';
  ctx.fillText(clock, x + w * 0.5, y + h * 0.5 + 1);

  if (overtime) {
    ctx.fillStyle = 'rgba(18, 26, 34, 0.88)';
    ctx.beginPath();
    ctx.roundRect(x + 22, y + h + 4, w - 44, 18, 5);
    ctx.fill();
    ctx.strokeStyle = '#ffd83b';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.font = '900 10px "Trebuchet MS", Arial, sans-serif';
    ctx.fillStyle = '#ffe066';
    ctx.fillText('ЗОЛОТОЙ ГОЛ', x + w * 0.5, y + h + 13.5);
  }
  ctx.restore();
}

function drawOutlinedText(ctx, text, x, y, font, outlineWidth, outlineColor = HUD_DARK_OUTLINE) {
  ctx.save();
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.shadowColor = 'rgba(10, 28, 6, 0.36)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 3;
  ctx.lineWidth = outlineWidth;
  ctx.strokeStyle = outlineColor;
  ctx.strokeText(text, x, y);
  ctx.shadowColor = 'transparent';
  const grad = ctx.createLinearGradient(0, y - 34, 0, y + 34);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(1, '#eef3f7');
  ctx.fillStyle = grad;
  ctx.fillText(text, x, y);
  ctx.restore();
}

function drawBlockyPolygon(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
}

function drawCountdownDigit(ctx, cx, cy, digit, frac) {
  let alpha = 1;
  let offsetY = 0;
  let s = 1;
  if (frac < 0.16) {
    const p = frac / 0.16;
    alpha = clamp01(p * 1.4);
    offsetY = -36 * (1 - p) * (1 - p);
    s = 0.78 + 0.22 * easeOutBack(p, 1.4);
  } else if (frac > 0.64 && frac <= 0.84) {
    const p = (frac - 0.64) / 0.20;
    alpha = 1 - p;
    offsetY = 26 * p * p;
    s = 1 - 0.12 * p;
  } else if (frac > 0.84) {
    return;
  }

  ctx.save();
  ctx.globalAlpha = clamp01(alpha);
  ctx.translate(cx, cy + offsetY);
  ctx.rotate(-0.04);
  ctx.scale(s, s);

  if (digit === 3) {
    drawBlockyPolygon(ctx, [
      [-40, -56], [36, -56], [42, -24], [14, -10], [42, 6],
      [42, 54], [-38, 56], [-38, 22], [2, 22], [2, 8],
      [-22, 8], [-22, -20], [2, -20], [2, -28], [-40, -28]
    ]);
  } else if (digit === 2) {
    drawBlockyPolygon(ctx, [
      [-40, -56], [22, -56], [42, -34], [42, -4], [-4, 28],
      [42, 28], [42, 56], [-42, 56], [-42, 22], [4, -14],
      [4, -26], [-40, -26]
    ]);
  } else {
    drawBlockyPolygon(ctx, [
      [-8, -56], [28, -56], [28, 56], [-10, 56],
      [-10, -18], [-30, -10], [-30, -36]
    ]);
  }

  ctx.save();
  ctx.shadowColor = 'rgba(10, 28, 6, 0.36)';
  ctx.shadowBlur = 7;
  ctx.shadowOffsetY = 4;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 12;
  ctx.strokeStyle = HUD_DARK_OUTLINE;
  ctx.stroke();
  ctx.restore();

  const fillGrad = ctx.createLinearGradient(0, -56, 0, 56);
  fillGrad.addColorStop(0, '#ffffff');
  fillGrad.addColorStop(1, '#edf2f7');
  ctx.fillStyle = fillGrad;
  ctx.fill();
  ctx.restore();
}

function drawStartBanner(ctx, cx, cy, t) {
  let alpha = 1;
  let s = 1;
  if (t < 0.14) {
    const p = t / 0.14;
    alpha = clamp01(p * 2);
    s = 0.45 + 0.55 * easeOutBack(p, 1.9);
  } else if (t > 0.72) {
    alpha = clamp01((0.96 - t) / 0.24);
    s = 1 + 0.06 * (1 - alpha);
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  drawOutlinedText(ctx, 'СТАРТ!', 0, 0, '900 78px "Arial Black", "Impact", sans-serif', 13);
  ctx.restore();
}

function drawGoldenGoalBanner(ctx, cx, cy, t) {
  let alpha = 1;
  let s = 1;
  if (t < 0.16) {
    const p = t / 0.16;
    alpha = clamp01(p * 2);
    s = 0.55 + 0.45 * easeOutBack(p, 1.8);
  } else if (t > 1.75) {
    alpha = clamp01((2.2 - t) / 0.45);
  }
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.scale(s, s);
  drawOutlinedText(ctx, 'ЗОЛОТОЙ ГОЛ!', 0, 0, '900 58px "Arial Black", "Impact", sans-serif', 12, '#3a2204');
  ctx.restore();
}

function drawGoalBanner(ctx, cx, cy, match, t) {
  let alpha = 1;
  let s = 1;
  if (t < 0.28) {
    const p = t / 0.28;
    alpha = clamp01(p * 2.2);
    s = 0.15 + 0.85 * easeOutBack(p, 1.85);
  } else if (t > 2.82) {
    const p = clamp01((3.0 - t) / 0.18);
    alpha = p;
    s = 0.7 + 0.3 * p;
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);
  ctx.scale(s, s);

  if (match.ownGoal) {
    drawAutogoalCrest(ctx, t);
  } else if (match.human && match.scorer === 'red') {
    drawOpponentGoalCrest(ctx, t);
  } else {
    drawCelebrationGoalCrest(ctx, t, match.scorer === 'red' ? 'red' : 'blue');
  }

  if (match.lastGoal) {
    const g = match.lastGoal;
    let label = 'Командный гол';
    if (g.kind === 'goal') {
      label = g.scorerName || 'Гол';
      if (g.assistName) label += ` · пас: ${g.assistName}`;
    } else if (g.kind === 'own_goal') {
      label = g.ownGoalPlayerName ? `Автогол: ${g.ownGoalPlayerName}` : 'Автогол';
    }
    ctx.font = '800 15px "Inter", "Segoe UI", sans-serif';
    const textW = ctx.measureText(label).width;
    const pillW = Math.max(150, textW + 32);
    const pillY = 66;
    ctx.fillStyle = 'rgba(13, 22, 32, 0.88)';
    ctx.beginPath();
    ctx.roundRect(-pillW * 0.5, pillY, pillW, 30, 8);
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = g.kind === 'own_goal' ? '#94a3b8' : '#ffd84d';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, 0, pillY + 15.5);
  }
  ctx.restore();
}

function drawMiniSoccerBall(ctx, cx, cy, r) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#222831';
  ctx.stroke();

  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, r - 1.2, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = '#232b36';
  const poly = (px, py, pr) => {
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5 - Math.PI * 0.5;
      const vx = px + Math.cos(a) * pr;
      const vy = py + Math.sin(a) * pr;
      if (i === 0) ctx.moveTo(vx, vy);
      else ctx.lineTo(vx, vy);
    }
    ctx.closePath();
    ctx.fill();
  };
  poly(0, 0, r * 0.42);
  for (let i = 0; i < 5; i++) {
    const a = (i * Math.PI * 2) / 5 - Math.PI * 0.5;
    poly(Math.cos(a) * r * 0.96, Math.sin(a) * r * 0.96, r * 0.36);
  }
  ctx.restore();
  ctx.restore();
}

function drawTrumpetCluster(ctx, side, pulse) {
  ctx.save();
  ctx.scale(side, 1);
  const drawHorn = (ox, oy, ang, len, bellW, bellH, back) => {
    ctx.save();
    ctx.translate(ox + pulse * 6, oy);
    ctx.rotate(ang + pulse * 0.04);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#24180c';

    // Horn cone body
    const g = ctx.createLinearGradient(0, -bellH * 0.6, 0, bellH * 0.6);
    g.addColorStop(0, back ? '#e59f24' : '#ffd24c');
    g.addColorStop(0.5, back ? '#c97e14' : '#f29f1f');
    g.addColorStop(1, back ? '#99570c' : '#c97412');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.quadraticCurveTo(len * 0.55, -8, len, -bellH);
    ctx.lineTo(len, bellH);
    ctx.quadraticCurveTo(len * 0.55, 8, 0, 6);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Bell rim
    ctx.beginPath();
    ctx.ellipse(len, 0, bellW, bellH, 0, 0, Math.PI * 2);
    ctx.fillStyle = back ? '#d89a2c' : '#ffe384';
    ctx.fill();
    ctx.stroke();

    // Dark crimson inner mouth
    ctx.beginPath();
    ctx.ellipse(len, 0, bellW * 0.68, bellH * 0.72, 0, 0, Math.PI * 2);
    ctx.fillStyle = back ? '#4f0c0e' : '#691014';
    ctx.fill();
    ctx.restore();
  };

  drawHorn(82, -16, -0.44, 62, 13, 25, true);
  drawHorn(82, 26, 0.50, 56, 12, 22, true);
  drawHorn(88, 6, -0.02, 74, 17, 36, false);
  ctx.restore();
}

function drawArchedCrestShield(ctx, topFill, botFill) {
  ctx.save();
  ctx.lineJoin = 'round';
  const traceShield = (inset = 0) => {
    const w = 98 - inset;
    const shoulderY = -28 + inset * 0.4;
    const peakY = -60 + inset * 0.7;
    const botY = 48 - inset;
    ctx.beginPath();
    ctx.moveTo(-w, shoulderY);
    ctx.lineTo(-42, shoulderY - 8);
    ctx.quadraticCurveTo(0, peakY, 42, shoulderY - 8);
    ctx.lineTo(w, shoulderY);
    ctx.lineTo(w - 6, botY);
    ctx.lineTo(-w + 6, botY);
    ctx.closePath();
  };

  // Outer drop shadow + dark outline + golden bevel rim
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 5;
  traceShield(-6);
  ctx.fillStyle = '#251c10';
  ctx.fill();
  ctx.restore();

  traceShield(-4);
  const goldGrad = ctx.createLinearGradient(0, -64, 0, 52);
  goldGrad.addColorStop(0, '#ffe37a');
  goldGrad.addColorStop(0.5, '#f4ae22');
  goldGrad.addColorStop(1, '#c97e10');
  ctx.fillStyle = goldGrad;
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#2a1c0a';
  ctx.stroke();

  // Inner team-colored field
  traceShield(2.5);
  const bodyGrad = ctx.createLinearGradient(0, -56, 0, 46);
  bodyGrad.addColorStop(0, topFill);
  bodyGrad.addColorStop(1, botFill);
  ctx.fillStyle = bodyGrad;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#99600a';
  ctx.stroke();

  // Subtle top glossy sweep inside shield
  ctx.save();
  traceShield(3.5);
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.fillRect(-105, -62, 210, 48);
  ctx.restore();
  ctx.restore();
}

function drawCelebrationGoalCrest(ctx, t, team) {
  const pulse = Math.sin(t * 9.5) * 0.5 + 0.5;
  drawTrumpetCluster(ctx, -1, pulse);
  drawTrumpetCluster(ctx, 1, pulse);

  const isRed = team === 'red';
  drawArchedCrestShield(ctx, isRed ? '#f44336' : '#3a9dff', isRed ? '#b71219' : '#1256d1');

  // Top golden medallion cradling a soccer ball
  ctx.beginPath();
  ctx.arc(0, -58, 25, 0, Math.PI * 2);
  ctx.fillStyle = '#f8bb2c';
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#2a1c0a';
  ctx.stroke();
  drawMiniSoccerBall(ctx, 0, -58, 19);

  drawOutlinedText(ctx, 'ГОЛ!', 0, 12, '900 58px "Arial Black", "Impact", sans-serif', 9, '#192231');
}

function drawCannonCluster(ctx, side, pulse) {
  ctx.save();
  ctx.scale(side, 1);
  const drawCannon = (ox, oy, ang, sx, sy, dark) => {
    ctx.save();
    ctx.translate(ox - pulse * 3, oy);
    ctx.rotate(ang);
    ctx.scale(sx, sy);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#181e29';

    // Barrel body
    const g = ctx.createLinearGradient(0, -28, 0, 28);
    g.addColorStop(0, dark ? '#3c4966' : '#57688c');
    g.addColorStop(0.55, dark ? '#2a344a' : '#3e4c6b');
    g.addColorStop(1, dark ? '#1d2436' : '#2a344b');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(24, 0, 44, 24, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Flared muzzle collar
    ctx.beginPath();
    ctx.ellipse(62, 0, 14, 26, 0, 0, Math.PI * 2);
    ctx.fillStyle = dark ? '#556585' : '#7c8eb5';
    ctx.fill();
    ctx.stroke();

    // Dark bore
    ctx.beginPath();
    ctx.ellipse(64, 0, 7.5, 16, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#141923';
    ctx.fill();
    ctx.restore();
  };

  drawCannon(82, 24, 0.38, 0.72, 0.72, true);
  drawCannon(76, -16, -0.34, 1.0, 1.0, false);
  ctx.restore();
}

function drawCartoonSkull(ctx, cx, cy) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2.4;
  ctx.strokeStyle = '#222222';

  // Gold medallion backing
  ctx.beginPath();
  ctx.arc(0, 0, 25, 0, Math.PI * 2);
  ctx.fillStyle = '#f8bb2c';
  ctx.fill();
  ctx.stroke();

  // Cranium + jaw
  ctx.fillStyle = '#f4f6f8';
  ctx.beginPath();
  ctx.arc(0, -3, 17, Math.PI * 0.85, Math.PI * 0.15, false);
  ctx.lineTo(11, 14);
  ctx.lineTo(11, 20);
  ctx.lineTo(-11, 20);
  ctx.lineTo(-11, 14);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  // Eye sockets
  ctx.fillStyle = '#262b33';
  ctx.beginPath();
  ctx.ellipse(-6.5, -1, 4.5, 5.5, -0.15, 0, Math.PI * 2);
  ctx.ellipse(6.5, -1, 4.5, 5.5, 0.15, 0, Math.PI * 2);
  ctx.fill();

  // Nasal triangle & tooth lines
  ctx.beginPath();
  ctx.moveTo(0, 4);
  ctx.lineTo(-2.5, 9);
  ctx.lineTo(2.5, 9);
  ctx.closePath();
  ctx.fill();

  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-4, 14); ctx.lineTo(-4, 20);
  ctx.moveTo(0, 14); ctx.lineTo(0, 20);
  ctx.moveTo(4, 14); ctx.lineTo(4, 20);
  ctx.stroke();
  ctx.restore();
}

function drawOpponentGoalCrest(ctx, t) {
  const pulse = Math.sin(t * 8) * 0.5 + 0.5;
  drawCannonCluster(ctx, -1, pulse);
  drawCannonCluster(ctx, 1, pulse);
  drawArchedCrestShield(ctx, '#ef242c', '#b50b12');
  drawCartoonSkull(ctx, 0, -58);

  drawOutlinedText(ctx, 'ПРОТИВНИК', 0, -4, '900 28px "Arial Black", "Impact", sans-serif', 6, '#1e1010');
  drawOutlinedText(ctx, 'ЗАБИВАЕТ', 0, 26, '900 28px "Arial Black", "Impact", sans-serif', 6, '#1e1010');
}

function drawAutogoalCrest(ctx, t) {
  ctx.save();
  const sway = Math.sin(t * 6) * 2;

  // Smoke puff cloud behind the broken post
  ctx.fillStyle = '#333b3f';
  const puffs = [[-58, 6, 36], [-24, -22, 42], [22, -26, 48], [62, 2, 36], [10, 18, 40], [-32, 20, 34]];
  ctx.beginPath();
  for (const [px, py, pr] of puffs) {
    ctx.moveTo(px + pr, py);
    ctx.arc(px, py, pr, 0, Math.PI * 2);
  }
  ctx.fill();

  ctx.fillStyle = '#454f54';
  for (const [px, py, pr] of [[-18, -16, 30], [20, -18, 34], [48, 2, 24], [-44, 6, 24]]) {
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Broken wooden goal post corners sticking out left & right
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.scale(side, 1);
    ctx.translate(0, sway * 0.4);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#3a1a08';
    ctx.fillStyle = '#a84f1d';
    ctx.beginPath();
    ctx.moveTo(80, -12);
    ctx.lineTo(116, -42);
    ctx.lineTo(136, -32);
    ctx.lineTo(154, 18);
    ctx.lineTo(132, 28);
    ctx.lineTo(114, -6);
    ctx.lineTo(80, 16);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Bandage / rope cross wrap
    ctx.fillStyle = '#ebd7aa';
    ctx.beginPath();
    ctx.roundRect(108, -32, 24, 10, 3);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(128, 6, 22, 9, 3);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  // Steel-grey arched plaque
  ctx.lineJoin = 'round';
  const trace = (inset = 0) => {
    const w = 98 - inset;
    ctx.beginPath();
    ctx.moveTo(-w, -24 + inset * 0.4);
    ctx.quadraticCurveTo(0, -40 + inset * 0.6, w, -24 + inset * 0.4);
    ctx.lineTo(w - 4, 34 - inset);
    ctx.lineTo(-w + 4, 34 - inset);
    ctx.closePath();
  };

  trace(-4);
  ctx.fillStyle = '#c0cbd6';
  ctx.fill();
  ctx.lineWidth = 2.6;
  ctx.strokeStyle = '#20272b';
  ctx.stroke();

  trace(2.5);
  const steelGrad = ctx.createLinearGradient(0, -36, 0, 34);
  steelGrad.addColorStop(0, '#5a6673');
  steelGrad.addColorStop(1, '#39424b');
  ctx.fillStyle = steelGrad;
  ctx.fill();

  drawOutlinedText(ctx, 'АВТОГОЛ', 0, 7, '900 34px "Arial Black", "Impact", sans-serif', 7, '#1b2226');
  ctx.restore();
}

function drawFinishedBanner(ctx, cx, cy, score, human) {
  const won = score.blue > score.red;
  const draw = score.blue === score.red;
  const title = draw ? 'НИЧЬЯ' : human
    ? (won ? 'ПОБЕДА!' : 'ПОРАЖЕНИЕ')
    : (won ? 'ПОБЕДА СИНИХ' : 'ПОБЕДА КРАСНЫХ');

  ctx.save();
  // Top-center match-over badge (ТАЙМ ОКОНЧЕН)
  ctx.save();
  ctx.translate(cx, 30);
  ctx.fillStyle = 'rgba(14, 28, 42, 0.86)';
  ctx.beginPath();
  ctx.roundRect(-84, -15, 168, 30, 8);
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = '#1b2836';
  ctx.stroke();
  ctx.font = '800 14px "Trebuchet MS", Arial, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ТАЙМ ОКОНЧЕН', 0, 1);
  ctx.restore();

  // Center result crest
  ctx.translate(cx, cy);
  if (!draw && (!human || won)) {
    drawArchedCrestShield(ctx, won ? '#3a9dff' : '#ef242c', won ? '#1256d1' : '#b50b12');
    ctx.beginPath();
    ctx.arc(0, -58, 24, 0, Math.PI * 2);
    ctx.fillStyle = '#f8bb2c';
    ctx.fill();
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = '#2a1c0a';
    ctx.stroke();
    drawMiniSoccerBall(ctx, 0, -58, 18);
  } else {
    drawArchedCrestShield(ctx, '#4f5d6b', '#2b343d');
  }

  const fontSize = title.length > 9 ? 28 : 38;
  drawOutlinedText(ctx, title, 0, 8, `900 ${fontSize}px "Arial Black", "Impact", sans-serif`, 7, '#192231');

  // Final score summary pill below crest
  const pillY = 82;
  ctx.fillStyle = 'rgba(12, 24, 38, 0.90)';
  ctx.beginPath();
  ctx.roundRect(-86, pillY - 22, 172, 44, 10);
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#1d2b3a';
  ctx.stroke();

  ctx.fillStyle = '#0fb2f5';
  ctx.beginPath();
  ctx.roundRect(-86, pillY - 22, 56, 44, [10, 0, 0, 10]);
  ctx.fill();
  ctx.fillStyle = '#e60008';
  ctx.beginPath();
  ctx.roundRect(30, pillY - 22, 56, 44, [0, 10, 10, 0]);
  ctx.fill();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 24px "Trebuchet MS", Arial, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(score.blue, -58, pillY + 1);
  ctx.fillText(':', 0, pillY);
  ctx.fillText(score.red, 58, pillY + 1);
  ctx.restore();
}
