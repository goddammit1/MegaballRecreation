// Canonical feature extractor for the VAEP/EPV state value network.
// Must remain bit-compatible (within float32 tolerance) with scripts/rating/features.py.

export const FIELD_W = 1630;
export const FIELD_H = 810;
export const HALF_W = FIELD_W / 2;
export const HALF_H = FIELD_H / 2;
export const GOAL_HALF = 163; // FIELD.goalHeight / 2 (326 / 2)
export const BALL_DAMPING = 1.33; // lab/physics.js DAMPING
export const BALL_SPEED_NORM = 600;
export const PLAYER_SPEED_NORM = 230;

export const BALL_DIM = 14;
export const PLAYER_DIM = 12;
export const MAX_TEAM_PLAYERS = 3;
export const FORMAT_DIM = 1;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function goalSubtendedAngle(bx, by, targetX) {
  const dx = Math.max(1, Math.abs(targetX - bx));
  const a1 = Math.atan2(GOAL_HALF - by, dx);
  const a2 = Math.atan2(-GOAL_HALF - by, dx);
  return Math.max(0, a1 - a2) / Math.PI;
}

function goalThreat(bx, by, bvx, bvy, targetX) {
  const dir = targetX > 0 ? 1 : -1;
  const vToward = bvx * dir;
  if (vToward <= 10) return [0, 0];

  const distX = Math.max(0, (targetX - bx) * dir);
  const projY = by + bvy * (distX / vToward);
  const aim = clamp((240 - Math.abs(projY)) / 100, 0, 1);

  const maxReach = vToward / BALL_DAMPING;
  const reach = clamp((maxReach - distX + 120) / 280, 0, 1);
  const speedFactor = clamp((vToward - 30) / 180, 0, 1);
  const onTarget = aim * reach * speedFactor;

  let urgency = 0;
  if (maxReach > distX + 1e-3) {
    const r = distX / maxReach;
    const tCross = -Math.log(Math.max(1e-6, 1 - r)) / BALL_DAMPING;
    urgency = Math.exp(-tCross / 1.2) * aim;
  }
  return [onTarget, urgency];
}

function corridorCoverage(px, py, bx, by, gx) {
  const vx = gx - bx;
  const vy = -by;
  const len = Math.hypot(vx, vy);
  if (len < 1e-3) return 0;

  const ux = vx / len;
  const uy = vy / len;
  const rx = px - bx;
  const ry = py - by;
  const along = rx * ux + ry * uy;
  const frac = clamp(along / len, 0, 1);

  const alongScore =
    clamp((along + 35) / 85, 0, 1) *
    clamp((len + 25 - along) / 75, 0, 1);
  const perp = Math.abs(rx * uy - ry * ux);
  const halfWidth = 110 + 50 * frac;
  const laneScore = clamp(1 - perp / halfWidth, 0, 1);
  return alongScore * laneScore;
}

function writePlayerFeatures(out, offset, p, sign, bx, by) {
  const px = sign * (p.x - HALF_W);
  const py = p.y - HALF_H;
  const pvx = sign * (p.vx ?? 0);
  const pvy = p.vy ?? 0;
  const dx = bx - px;
  const dy = by - py;
  const distToBall = Math.hypot(dx, dy);

  out[offset] = px / HALF_W;
  out[offset + 1] = py / HALF_H;
  out[offset + 2] = clamp(pvx / PLAYER_SPEED_NORM, -2, 2);
  out[offset + 3] = clamp(pvy / PLAYER_SPEED_NORM, -2, 2);
  out[offset + 4] = dx / HALF_W;
  out[offset + 5] = dy / HALF_H;
  out[offset + 6] = distToBall / FIELD_W;
  out[offset + 7] = Math.exp(-distToBall / 90);
  out[offset + 8] = clamp(p.stamina ?? 1, 0, 1);
  out[offset + 9] = p.kickLock ? 1 : 0;
  out[offset + 10] = corridorCoverage(px, py, bx, by, -HALF_W);
  out[offset + 11] = corridorCoverage(px, py, bx, by, HALF_W);
}

/**
 * Allocates reusable typed buffers for zero-GC feature extraction during batch evaluation.
 */
export function createFeatureBuffers() {
  return {
    ball: new Float32Array(BALL_DIM),
    own: new Float32Array(MAX_TEAM_PLAYERS * PLAYER_DIM),
    ownMask: new Uint8Array(MAX_TEAM_PLAYERS),
    opp: new Float32Array(MAX_TEAM_PLAYERS * PLAYER_DIM),
    oppMask: new Uint8Array(MAX_TEAM_PLAYERS),
    ownCount: 0,
    oppCount: 0,
    format: 0
  };
}

/**
 * Canonicalizes a RatingSnapshot relative to `team` ('blue' | 'red') so that
 * +x always points toward the opponent's goal and the pitch center is (0, 0).
 *
 * @param {object} snapshot RatingSnapshot { ball: {x,y,vx,vy}, players: [...] }
 * @param {'blue'|'red'} team Perspective team
 * @param {object} [buffers] Optional pre-allocated buffers from createFeatureBuffers()
 */
export function extractFeatures(snapshot, team, buffers = createFeatureBuffers()) {
  if (team !== 'blue' && team !== 'red') {
    throw Error('Expected team "blue" or "red", got: ' + team);
  }
  const sign = team === 'blue' ? 1 : -1;
  const ball = snapshot.ball;
  const bx = sign * (ball.x - HALF_W);
  const by = ball.y - HALF_H;
  const bvx = sign * (ball.vx ?? 0);
  const bvy = ball.vy ?? 0;
  const speed = Math.hypot(bvx, bvy);

  const [onTargetOpp, urgencyOpp] = goalThreat(bx, by, bvx, bvy, HALF_W);
  const [onTargetOwn, urgencyOwn] = goalThreat(bx, by, bvx, bvy, -HALF_W);

  const bOut = buffers.ball;
  bOut[0] = bx / HALF_W;
  bOut[1] = by / HALF_H;
  bOut[2] = clamp(bvx / BALL_SPEED_NORM, -2.5, 2.5);
  bOut[3] = clamp(bvy / BALL_SPEED_NORM, -2.5, 2.5);
  bOut[4] = clamp(speed / BALL_SPEED_NORM, 0, 2.5);
  bOut[5] = Math.hypot(HALF_W - bx, by) / FIELD_W;
  bOut[6] = Math.hypot(-HALF_W - bx, by) / FIELD_W;
  bOut[7] = goalSubtendedAngle(bx, by, HALF_W);
  bOut[8] = goalSubtendedAngle(bx, by, -HALF_W);
  bOut[9] = onTargetOpp;
  bOut[10] = onTargetOwn;
  bOut[11] = urgencyOpp;
  bOut[12] = urgencyOwn;
  bOut[13] = clamp((bx + bvx / BALL_DAMPING) / HALF_W, -1.2, 1.2);

  buffers.own.fill(0);
  buffers.ownMask.fill(0);
  buffers.opp.fill(0);
  buffers.oppMask.fill(0);

  let ownCount = 0;
  let oppCount = 0;
  const players = snapshot.players || [];
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (p.team === team) {
      if (ownCount < MAX_TEAM_PLAYERS) {
        writePlayerFeatures(buffers.own, ownCount * PLAYER_DIM, p, sign, bx, by);
        buffers.ownMask[ownCount] = 1;
        ownCount++;
      }
    } else {
      if (oppCount < MAX_TEAM_PLAYERS) {
        writePlayerFeatures(buffers.opp, oppCount * PLAYER_DIM, p, sign, bx, by);
        buffers.oppMask[oppCount] = 1;
        oppCount++;
      }
    }
  }

  buffers.ownCount = ownCount;
  buffers.oppCount = oppCount;
  buffers.format = (ownCount + oppCount) / (2 * MAX_TEAM_PLAYERS);
  return buffers;
}
