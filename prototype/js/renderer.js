import { DT } from './arena.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';
import { THEMES, createAssetStore } from './theme.js';

// Asset bounds are independent of the camera viewport.
const VIEW_PAD_X = 128;
const VIEW_PAD_Y = 78;
const VIEW_W = FIELD.width + VIEW_PAD_X * 2;
const VIEW_H = FIELD.height + VIEW_PAD_Y * 2;

// Player-view recordings at 1920 × 1080. Convert all offsets to scene units.
const POV_SCALE = 1669.5 / FIELD.width;
const PAN_X = 60 / POV_SCALE;
const PAN_Y = 108 / POV_SCALE;

function follow(current, target, limit, blend) {
  const next = current + (target - current) * blend;
  const settled = Math.abs(target - next) < 0.05 ? target : next;
  return Math.max(-limit, Math.min(limit, settled));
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

  updateCamera({ players, ball }, dt, phase) {
    // Keep the net still while the ball completes its shot and settles.
    if (phase === 'goal') return false;
    // Smooth the midpoint before limiting travel at the sides of the pitch.
    const blend = dt === undefined ? 1 : -Math.expm1(-2.25 * dt);
    const x = follow(this.panX, (players[0].x + ball.x - FIELD.width) / 2, PAN_X, blend);
    const y = follow(this.panY, (players[0].y + ball.y - FIELD.height) / 2, PAN_Y, blend);
    const changed = x !== this.panX || y !== this.panY;
    this.panX = x;
    this.panY = y;
    return changed;
  }

  render({ players, ball, time = 0, match }) {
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
    const offsetX = (cw - FIELD.width * scale) / 2 - (spectator ? 0 : this.panX) * scale;
    const offsetY = (marginY - Math.max(-maxY, Math.min(maxY, spectator ? 0 : this.panY))) * scale;
    ctx.translate(offsetX, offsetY);
    ctx.scale(scale, scale);

    this._drawPitch(ctx);
    this._drawGoals(ctx, false);
    for (const player of players) {
      this._drawPlayerTrail(ctx, player);
    }
    for (const player of players) {
      this._drawPlayer(ctx, player, time, !match || (match.human && player === players[0]));
    }
    this._drawBall(ctx, ball);
    this._drawGoals(ctx, true);

    const overlayImg = this.assets.get(this.theme.assets.pitchOverlay);
    if (overlayImg) {
      ctx.drawImage(overlayImg, -VIEW_PAD_X, -VIEW_PAD_Y, VIEW_W, VIEW_H);
    }

    ctx.restore();
    if (match) drawScore(ctx, match, cw, ch, dpr);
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

    // Main circular player body
    const avatarSrc =
      this.theme.assets.avatars[p.name] ||
      this.theme.assets.avatars[p.presetId] ||
      null;
    const avatarImg = this.assets.get(avatarSrc);

    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 2.5, 0, Math.PI * 2);
    ctx.clip();

    if (avatarImg) {
      ctx.drawImage(avatarImg, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
    } else {
      // Rich procedural sports-medallion avatar backdrop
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

      // Subtle jersey V-stripe motif inside badge
      ctx.fillStyle = 'rgba(255, 255, 255, 0.11)';
      ctx.beginPath();
      ctx.moveTo(p.x - p.r, p.y - p.r * 0.25);
      ctx.lineTo(p.x + p.r, p.y - p.r * 0.72);
      ctx.lineTo(p.x + p.r, p.y - p.r * 0.12);
      ctx.lineTo(p.x - p.r, p.y + p.r * 0.35);
      ctx.closePath();
      ctx.fill();

      // Top glossy curved sheen
      const sheenGrad = ctx.createLinearGradient(p.x, p.y - p.r, p.x, p.y);
      sheenGrad.addColorStop(0, 'rgba(255, 255, 255, 0.32)');
      sheenGrad.addColorStop(1, 'rgba(255, 255, 255, 0.0)');
      ctx.fillStyle = sheenGrad;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y - p.r * 0.52, p.r * 0.78, p.r * 0.44, 0, 0, Math.PI * 2);
      ctx.fill();

      // Subtle facing direction chevron/dot near rim
      const faceDist = p.r * 0.69;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.beginPath();
      ctx.arc(p.x + p.facingX * faceDist, p.y + p.facingY * faceDist, 3.8, 0, Math.PI * 2);
      ctx.fill();

      // Crisp centered initials
      const initials =
        p.presetId === 'kerzhakov'
          ? 'КР'
          : p.presetId === 'buffon'
            ? 'БФ'
            : p.presetId === 'dida'
              ? 'ДД'
              : 'КС';
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 4;
      ctx.shadowOffsetY = 1.5;
      ctx.font = '800 20px "Inter", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initials, p.x, p.y + 1);
    }
    ctx.restore();

    // 4. Crisp reference-style saturated team border ring (with subtle 3D rim & dark outer hairline)
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 3.4, 0, Math.PI * 2);
    ctx.lineWidth = 5.4;
    ctx.strokeStyle = ringColor;
    ctx.stroke();

    // Subtle inner light highlight ring
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r - 5.8, 0, Math.PI * 2);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.42)';
    ctx.stroke();

    // Crisp outer dark hairline so player pops cleanly off lime turf & yellow kick halo
    ctx.beginPath();
    ctx.lineWidth = 1.6;
    ctx.arc(p.x, p.y, p.r - ctx.lineWidth * 0.5, 0, Math.PI * 2);
    ctx.strokeStyle = darkRing;
    ctx.stroke();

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
    ctx.font = '700 13px "Inter", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = tp.nameplateStroke;
    ctx.strokeText(p.name, p.x, p.y + p.r + 4);
    ctx.fillStyle = tp.nameplateColor;
    ctx.fillText(p.name, p.x, p.y + p.r + 4);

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

function drawScore(ctx, match, w, h, dpr) {
  const { phase, seconds, score, human, scorer } = match;
  const scale = Math.min(w / 550, Math.max(0.75, Math.min(w / 1280, h / 720)));
  const red = '#d62840', blue = '#008ada';
  const pad = n => String(n).padStart(2, '0');
  ctx.save();
  ctx.scale(dpr * scale, dpr * scale);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  function panel(x, y, width, height, color, label, size) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 9);
    ctx.fill();
    ctx.font = 'bold ' + size + 'px Arial, sans-serif';
    ctx.fillStyle = 'white';
    ctx.fillText(label, x + width / 2, y + height / 2 + 1);
  }
  panel(16, 12, 184, 40, '#0c1c2ee8', pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60), 21);
  panel(16, 12, 42, 40, red, score.red, 24);
  panel(158, 12, 42, 40, blue, score.blue, 24);
  ctx.translate(w / (2 * scale), h / (2 * scale));
  if (phase === 'countdown') {
    panel(-33, -99, 66, 60, '#102337ed', Math.ceil(match.delay * DT), 38);
  } else if (phase === 'playing' && match.arena.tick * DT < 0.65) {
    ctx.globalAlpha = Math.min(1, (0.65 - match.arena.tick * DT) * 4);
    panel(-80, -94, 160, 50, '#102337ed', 'СТАРТ!', 30);
  } else if (phase === 'goal') {
    panel(-135, -38, 270, 76, scorer === 'red' ? red : blue,
      match.ownGoal ? 'АВТОГОЛ' : 'ГОЛ!', 28);
  } else if (phase === 'finished') {
    const won = score.blue > score.red;
    const result = score.blue === score.red ? 'НИЧЬЯ' : human
      ? (won ? 'ПОБЕДА' : 'ПОРАЖЕНИЕ') : (won ? 'ПОБЕДА СИНИХ' : 'ПОБЕДА КРАСНЫХ');
    panel(-174, -62, 348, 124, '#0c1c2ef5', '', 20);
    panel(-160, -52, 320, 52, 'transparent', result, 28);
    panel(-74, 6, 66, 42, red, score.red, 25);
    panel(8, 6, 66, 42, blue, score.blue, 25);
  }
  ctx.restore();
}
