// Match tuning approved in player-study/blind/Play.html and player-study/weight-study/Weight-Play.html.
// Sources: pov_fit.json, accel_rates.json, accel_launch.json, RESEARCH.md,
// player-study/weight-study/README.md and player-study/weight-study/DIRECTION_CHANGE.md.
export const SPRINT_MULTIPLIER = 1.3;
export const SPRINT_SECONDS = 1.4699272967614017;
export const RECOVERY_SECONDS = 1.99603043334436;
export const START_RATE = 20;
export const SHIFT_RATE = 25.5;
export const QUICK_KICK = 0.334;
export const MOVEMENT_PRESETS = {
  new: { id: 'new', label: 'Новый (8; 5,5)', turnResponseRate: 8, reverseResponseRate: 5.5 },
  old: { id: 'old', label: 'Старый (16; 16)', turnResponseRate: null, reverseResponseRate: null }
};
export const DEFAULT_MOVEMENT_PRESET = 'new';
export const CONTACT_PRESETS = {
  m8_e15_r120: {
    id: 'm8_e15_r120',
    label: 'Новый (M=8, e=0,15, R=12)',
    restitution: 0.15,
    playerInverseMass: 0.125,
    ballRadiusPx: 12.0,
    carryRangePx: 48.5,
    carryRun: 0.108,
    carryCharge: 0.09638
  },
  m8_e25: {
    id: 'm8_e25',
    label: 'Старый (M=8, e=0,25, R=9,8)',
    restitution: 0.25,
    playerInverseMass: 0.125,
    ballRadiusPx: 9.8,
    carryRangePx: 50,
    carryRun: 0.108,
    carryCharge: 0.09636
  }
};
export const DEFAULT_CONTACT_PRESET = 'm8_e15_r120';
export const CARRY_RANGE_PX = CONTACT_PRESETS[DEFAULT_CONTACT_PRESET].carryRangePx;
export const CARRY = {
  run: CONTACT_PRESETS[DEFAULT_CONTACT_PRESET].carryRun,
  charge: CONTACT_PRESETS[DEFAULT_CONTACT_PRESET].carryCharge
};
export const END_WALL_BOUNCE = 0.76;
export const DEDUP_KICK_NET_GAIN = false;
export const MATCH_CONTACT = {
  restitution: CONTACT_PRESETS[DEFAULT_CONTACT_PRESET].restitution,
  playerInverseMass: CONTACT_PRESETS[DEFAULT_CONTACT_PRESET].playerInverseMass
};

// Predict forward steps only on aligned forward kicks, decaying smoothly and
// clearing on direction reversals, wall bounces, and opposing passive bounces.
export function createDisplayBall() {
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

const displayByMatch = new WeakMap();

export function displayBall(previous, match, dt, damping) {
  let stepDisplay = displayByMatch.get(match);
  if (!stepDisplay) {
    stepDisplay = createDisplayBall();
    displayByMatch.set(match, stepDisplay);
  }
  return stepDisplay(previous, match, dt, damping);
}
