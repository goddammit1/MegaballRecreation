// Analytical StateValueProvider (xT + open goal corridor + ball flight + possession).
// Implements evaluateState(snapshot, team) -> { pScore, pConcede } with exact
// blue/red and vertical (Y) symmetry across 1v1, 2v2 and 3v3 formats.
import {
  extractFeatures,
  createFeatureBuffers,
  PLAYER_DIM
} from './features.js';

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function sigmoid(x) {
  return x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x));
}

/**
 * Symmetric probability that the attacking side scores within ~8 seconds.
 * attackDir = +1 evaluates team's own attack toward +HALF_W;
 * attackDir = -1 evaluates opponent's attack toward -HALF_W.
 */
function attackProbability(f, attackDir) {
  const ball = f.ball;
  const att = attackDir === 1 ? f.own : f.opp;
  const attCount = attackDir === 1 ? f.ownCount : f.oppCount;
  const def = attackDir === 1 ? f.opp : f.own;
  const defCount = attackDir === 1 ? f.oppCount : f.ownCount;

  // Canonical ball features aligned so +1 is toward the target goal.
  const x = attackDir * ball[0];
  const y = Math.abs(ball[1]);
  const distTarget = attackDir === 1 ? ball[5] : ball[6];
  const goalAngle = attackDir === 1 ? ball[7] : ball[8];
  const onTarget = attackDir === 1 ? ball[9] : ball[10];
  const urgency = attackDir === 1 ? ball[11] : ball[12];
  const projX = attackDir * ball[13];

  // Defender coverage of the shooting corridor toward target goal.
  // In features.js: idx 10 is coverage toward -HALF_W, idx 11 is coverage toward +HALF_W.
  const coverIdx = attackDir === 1 ? 11 : 10;
  let openLaneProd = 1;
  let defProxMax = 0;
  let defSecondProx = 0;
  for (let i = 0; i < defCount; i++) {
    const o = i * PLAYER_DIM;
    const cov = def[o + coverIdx];
    openLaneProd *= 1 - 0.70 * cov;
    const prox = def[o + 7];
    if (prox > defProxMax) {
      defSecondProx = defProxMax;
      defProxMax = prox;
    } else if (prox > defSecondProx) {
      defSecondProx = prox;
    }
  }
  const block = 1 - openLaneProd;
  const openGoal = 1 - 0.76 * block;

  // Attacker proximity and readiness (positioned behind ball facing target goal).
  let attProxMax = 0;
  let attReadyMax = 0;
  let attSupport = 0;
  for (let i = 0; i < attCount; i++) {
    const o = i * PLAYER_DIM;
    const prox = att[o + 7];
    const dxNorm = attackDir * att[o + 4]; // > 0 means attacker is behind ball
    const behindFactor = 0.72 + 0.28 * clamp(dxNorm * 8, -1, 1);
    const ready = prox * behindFactor;
    if (prox > attProxMax) attProxMax = prox;
    if (ready > attReadyMax) attReadyMax = ready;
    // Teammate positioned ahead in an attacking zone adds passing threat.
    const px = attackDir * att[o];
    if (px > x - 0.1 && px > 0.15) {
      attSupport = Math.max(attSupport, clamp((px - 0.1) * 0.9, 0, 0.8));
    }
  }

  // 1. Live shot / ball-in-flight threat (works even if attCount === 0, e.g. own-goal kick).
  const shotThreat = (0.50 * onTarget + 0.50 * urgency) * (0.28 + 0.72 * openGoal);

  if (attCount === 0) {
    return clamp(0.84 * shotThreat, 0.002, 0.92);
  }

  // 2. Continuous possession share in (0, 1).
  const attControl = attReadyMax;
  const defControl = defProxMax + 0.25 * defSecondProx;
  const possession = (attControl + 0.09) / (attControl + defControl + 0.18);

  // 3. Expected Threat (xT) surface calibrated to 8-second scoring probability:
  // own half ~0.02-0.04, midfield ~0.06-0.09, open box ~0.25-0.42, clear shot ~0.65-0.85.
  const zoneX = sigmoid((x - 0.30) * 2.8);
  const angleFactor = clamp(goalAngle * 2.2, 0, 1);
  const centralPenalty = 1 - 0.25 * y * y;
  const baseZone = (0.44 * zoneX + 0.56 * angleFactor) * centralPenalty;

  // Moderate ball momentum toward/away from target goal (avoid over-crediting routine midfield kicks).
  const momentum = clamp((projX - x) * 0.24, -0.10, 0.14);
  const distBonus = clamp((0.32 - distTarget) * 0.55, 0, 0.18);

  const rawPosThreat = clamp(
    baseZone + momentum * (0.30 + 0.70 * possession) + distBonus * possession + 0.04 * attSupport * possession,
    0.01,
    0.90
  );

  // Scale positional threat by who controls the ball and how open the goal is.
  const controlWeight = 0.24 + 0.76 * possession;
  const laneWeight = 0.32 + 0.68 * openGoal;
  // Fewer players on pitch (1v1 / 2v2) -> slightly higher conversion per open attack.
  const formatScale = 1 + 0.14 * (1 - f.format);
  const posThreat = clamp(rawPosThreat * controlWeight * laneWeight * formatScale, 0.004, 0.75);

  // Probabilistic union of immediate shot threat and ongoing positional threat.
  const p = 1 - (1 - 0.44 * posThreat) * (1 - 0.84 * shotThreat);
  return clamp(p, 0.004, 0.94);
}

export function evaluateStaticState(snapshot, team, buffers = createFeatureBuffers()) {
  const f = extractFeatures(snapshot, team, buffers);
  const pScore = attackProbability(f, 1);
  const pConcede = attackProbability(f, -1);
  return { pScore, pConcede };
}

export function createStaticValueProvider() {
  const buffers = createFeatureBuffers();
  return {
    source: 'static',
    evaluateState(snapshot, team) {
      return evaluateStaticState(snapshot, team, buffers);
    }
  };
}
