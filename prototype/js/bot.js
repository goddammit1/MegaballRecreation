import { FIELD, GOAL_TOP, GOAL_BOTTOM } from './config.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class SparringBot {
  constructor() {
    this.mode = 'sparring'; // 'sparring' | 'gk' | 'dummy'
    this.kickPulseCooldown = 0;
    this.kickHoldTicks = 0;
  }

  computeInput(world, botPlayer, humanPlayer, dt) {
    if (this.mode === 'dummy' || world.goalPauseTimer > 0) {
      return { dx: 0, dy: 0, sprint: false, kickNormal: false, kickSuper: false };
    }

    if (this.kickPulseCooldown > 0) this.kickPulseCooldown -= dt;
    if (this.kickHoldTicks > 0) this.kickHoldTicks--;

    const b = world.ball;
    const W = FIELD.width;
    const H = FIELD.height;
    const targetGoalX = 0;
    const targetGoalY = H * 0.5;

    // Predict ball slightly ahead (0.18s)
    const predX = clamp(b.x + b.vx * 0.16, 20, W - 20);
    const predY = clamp(b.y + b.vy * 0.16, 20, H - 20);

    const distToBall = Math.hypot(b.x - botPlayer.x, b.y - botPlayer.y);
    const kickReach = botPlayer.r + b.r + world.config.kickGap;

    let targetX = predX;
    let targetY = predY;
    let wantSprint = false;
    let wantNormalKick = false;
    let wantSuperKick = false;

    if (this.mode === 'gk') {
      // Goalkeeper mode: defend right goal mouth and clear danger
      const ballThreat = b.x > W - 310 && Math.abs(b.y - H * 0.5) < 250;
      if (ballThreat && distToBall < 220) {
        targetX = predX + 18;
        targetY = predY;
        wantSprint = distToBall > 70 && botPlayer.stamina > 0.25;
      } else {
        targetX = W - 56;
        // Track ball Y projected toward goal line
        const t = b.vx > 30 ? clamp((W - 50 - b.x) / b.vx, 0, 0.45) : 0.12;
        const projY = b.y + b.vy * t;
        targetY = clamp(projY, GOAL_TOP + 34, GOAL_BOTTOM - 34);
        wantSprint = Math.abs(targetY - botPlayer.y) > 95 && botPlayer.stamina > 0.35;
      }

      if (distToBall <= kickReach + 4 && botPlayer.x >= b.x - 10) {
        if (this.kickPulseCooldown <= 0) {
          wantSuperKick = botPlayer.superCooldown <= 0 && botPlayer.stamina > 0.35;
          wantNormalKick = !wantSuperKick;
          this.kickPulseCooldown = 0.24;
          this.kickHoldTicks = 3;
        }
      }
    } else {
      // Full 1v1 Sparring mode (with wall-safe 2-stage wrap & wall-bank lift/shot!)
      const { wallBounceNormal: eN, wallBounceTangent: eT } = world.config;

      // Check if human is directly blocking our line to the left goal
      const humanBlocking =
        humanPlayer.x < predX - 15 &&
        humanPlayer.x > predX - 280 &&
        Math.abs(humanPlayer.y - predY) < 95;

      let aimX = targetGoalX;
      let aimY = targetGoalY + (humanPlayer.y < H * 0.5 ? 72 : -72);

      // If blocked ahead or near top/bottom wall, use wall-bank lift/shot!
      if (humanBlocking || predY < 95 || predY > H - 95) {
        const wallY = predY < H * 0.5 ? world.ballWallInset : H - world.ballWallInset;
        const tgtX = Math.max(40, predX - 360);
        const tgtY = predY < H * 0.5 ? 190 : H - 190;
        const d1 = Math.abs(predY - wallY);
        const d2 = Math.abs(tgtY - wallY);
        if (d1 >= 6 && d1 * eN + d2 * eT > 1) {
          aimX = clamp(predX + (tgtX - predX) * ((d1 * eN) / (d1 * eN + d2 * eT)), 36, W - 36);
          aimY = wallY;
        }
      }

      const toGoalX = aimX - predX;
      const toGoalY = aimY - predY;
      const toGoalLen = Math.hypot(toGoalX, toGoalY) || 1;
      const gx = toGoalX / toGoalLen;
      const gy = toGoalY / toGoalLen;

      // Check if bot is on the wrong side (closer to left goal than the ball)
      const wrongSide = botPlayer.x < predX - 14;

      if (wrongSide) {
        // Wall-safe 2-stage wrap: NEVER wrap into top/bottom wall, detach laterally FIRST!
        let wrapSign;
        if (predY < 105) wrapSign = 1;
        else if (predY > H - 105) wrapSign = -1;
        else wrapSign = botPlayer.y < predY ? -1 : 1;

        const latClear = (botPlayer.y - predY) * wrapSign;
        const minClear = botPlayer.r + b.r + 20;
        if (latClear < minClear && distToBall < 155) {
          targetX = clamp(botPlayer.x - 16, 30, W - 30);
          targetY = clamp(predY + wrapSign * (minClear + 26), 32, H - 32);
        } else {
          targetX = clamp(predX + 78, 40, W + 24);
          targetY = clamp(predY + wrapSign * (minClear + 10), 28, H - 28);
        }
        wantSprint = botPlayer.stamina > 0.25 && distToBall > 75;
      } else {
        // Line up slightly behind the ball along attack/wall-bank vector
        const approachOffset = clamp(distToBall * 0.26, 10, 52);
        targetX = clamp(predX - gx * approachOffset, -28, W + 28);
        targetY = clamp(predY - gy * approachOffset, -16, H + 16);

        // If ball is very close to own goal, defend aggressively
        if (b.x > W - 280) {
          targetX = predX + 22;
          targetY = predY;
        }

        const humanDist = Math.hypot(b.x - humanPlayer.x, b.y - humanPlayer.y);
        const contesting5050 = humanDist < 180 && distToBall < 220;
        wantSprint =
          (contesting5050 && botPlayer.stamina > 0.15) ||
          (distToBall > 160 && botPlayer.stamina > 0.38);
      }

      // Kick decision: aligned with aim vector, 2-click wall pinch, or safe clear
      if (distToBall <= kickReach + 4) {
        const kickDirX = (b.x - botPlayer.x) / Math.max(1, distToBall);
        const kickDirY = (b.y - botPlayer.y) / Math.max(1, distToBall);
        const align = kickDirX * gx + kickDirY * gy;
        const can2ClickWall =
          world.tick - b.lastWallBounceTick <= 16 &&
          b.lastWallKickerId === botPlayer.id &&
          b.lastKickTick <= b.lastWallBounceTick &&
          kickDirX < -0.05;
        const alignedAttack = kickDirX < -0.22 && align > 0.68;
        const safeClear = kickDirX < 0.08 && b.x > W - 260;

        if ((can2ClickWall || alignedAttack || safeClear) && this.kickPulseCooldown <= 0) {
          const goodShotLine =
            b.x < W * 0.68 &&
            kickDirX < -0.35 &&
            Math.abs(b.y + kickDirY * (b.x / Math.max(0.25, -kickDirX)) - H * 0.5) < 210;

          if ((goodShotLine || can2ClickWall) && botPlayer.superCooldown <= 0 && botPlayer.stamina > 0.35) {
            wantSuperKick = true;
          } else {
            wantNormalKick = true;
          }
          this.kickPulseCooldown = can2ClickWall ? 0.20 : 0.26;
          this.kickHoldTicks = 2;
        }
      }
    }

    const dx = targetX - botPlayer.x;
    const dy = targetY - botPlayer.y;
    const dLen = Math.hypot(dx, dy);

    return {
      dx: dLen > 8 ? dx / dLen : 0,
      dy: dLen > 8 ? dy / dLen : 0,
      sprint: wantSprint,
      kickNormal: wantNormalKick || (this.kickHoldTicks > 0 && !wantSuperKick),
      kickSuper: wantSuperKick
    };
  }
}
