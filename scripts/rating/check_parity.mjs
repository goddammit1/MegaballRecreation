// Parity & invariant checker between JS and Python feature extractors
// and (once exported) between PyTorch ValueNet and JS nn_value.js runtime.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { FIELD } from '../../prototype/js/config.js';
import { createMatch } from '../../prototype/js/match.js';
import {
  extractFeatures,
  FIELD_W,
  FIELD_H,
  BALL_DIM,
  PLAYER_DIM,
  MAX_TEAM_PLAYERS
} from '../../prototype/js/rating/features.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function seeded(seed) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) / 4294967296;
  };
}

function findPython() {
  const venv = resolve(ROOT, 'scratch/h1_freestyle/env/Scripts/python.exe');
  return existsSync(venv) ? venv : 'python';
}

function makeTestCases() {
  const rand = seeded(20260401);
  const cases = [];

  // Deterministic edge cases covering 1v1, 2v2, 3v3, solo (0 opp), posts, fast shots, kickLock object vs bool.
  cases.push({
    label: 'kickoff_3v3',
    team: 'blue',
    snapshot: {
      tick: 1,
      episodeId: 0,
      ball: { x: FIELD_W / 2, y: FIELD_H / 2, vx: 0, vy: 0 },
      players: [
        { id: 'blue0', team: 'blue', x: 676, y: 405, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'blue1', team: 'blue', x: 595, y: 506, vx: 0, vy: 0, stamina: 1, kickLock: null },
        { id: 'blue2', team: 'blue', x: 595, y: 304, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'red3', team: 'red', x: 954, y: 405, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'red4', team: 'red', x: 1035, y: 304, vx: 0, vy: 0, stamina: 1, kickLock: false },
        { id: 'red5', team: 'red', x: 1035, y: 506, vx: 0, vy: 0, stamina: 1, kickLock: false }
      ]
    }
  });
  cases.push({
    label: 'fast_shot_on_target_1v1',
    team: 'blue',
    snapshot: {
      tick: 120,
      episodeId: 1,
      ball: { x: 1380, y: 390, vx: 650, vy: 45 },
      players: [
        { id: 'blue0', team: 'blue', x: 1320, y: 395, vx: 190, vy: -20, stamina: 0.42, kickLock: { tick: 120, reboundsAtKick: 0 } },
        { id: 'red1', team: 'red', x: 1520, y: 410, vx: -80, vy: 30, stamina: 0.85, kickLock: false }
      ]
    }
  });
  cases.push({
    label: 'fast_shot_on_target_1v1_red_view',
    team: 'red',
    snapshot: cases[1].snapshot
  });
  cases.push({
    label: 'solo_no_opponents',
    team: 'blue',
    snapshot: {
      tick: 5,
      episodeId: 0,
      ball: { x: 1000, y: 405, vx: 120, vy: -80 },
      players: [
        { id: 'blue0', team: 'blue', x: 950, y: 420, vx: 140, vy: 10, stamina: 0.9, kickLock: false }
      ]
    }
  });

  // 180 randomized snapshots across 1v1, 2v2, 3v3 and both teams
  for (let i = 0; i < 180; i++) {
    const teamSize = [1, 2, 3][i % 3];
    const team = i % 2 === 0 ? 'blue' : 'red';
    const ball = {
      x: 20 + rand() * (FIELD_W - 40),
      y: 25 + rand() * (FIELD_H - 50),
      vx: (rand() * 2 - 1) * 780,
      vy: (rand() * 2 - 1) * 780
    };
    const players = [];
    for (let s = 0; s < 2; s++) {
      const sideTeam = s === 0 ? 'blue' : 'red';
      for (let k = 0; k < teamSize; k++) {
        players.push({
          id: sideTeam + (s * teamSize + k),
          team: sideTeam,
          x: 40 + rand() * (FIELD_W - 80),
          y: 40 + rand() * (FIELD_H - 80),
          vx: (rand() * 2 - 1) * 240,
          vy: (rand() * 2 - 1) * 240,
          stamina: rand(),
          kickLock: rand() < 0.15 ? (rand() < 0.5 ? true : { tick: i, reboundsAtKick: 0 }) : false
        });
      }
    }
    cases.push({
      label: `rand_${i}_${teamSize}v${teamSize}_${team}`,
      team,
      snapshot: { tick: i * 6, episodeId: i % 5, ball, players }
    });
  }
  return cases;
}

function collectRealGameSnapshots() {
  const snaps = [];
  for (const [format, tags, seed] of [
    ['1v1', ['H1', 'easy'], 101],
    ['2v2', ['hard', 'H1'], 202],
    ['3v3', ['hard', 'hard'], 303]
  ]) {
    const m = createMatch(format, false, 15, seeded(seed), { seed, botTags: tags });
    let ep = 0;
    let live = 0;
    while (m.phase !== 'finished' && snaps.length < (format === '1v1' ? 40 : format === '2v2' ? 80 : 120)) {
      const wasPlaying = m.phase === 'playing';
      m.step();
      if (!wasPlaying) continue;
      live++;
      const a = m.arena;
      if (a.lastStepEvents?.concedingTeam) {
        ep++;
        continue;
      }
      if (live % 18 === 0) {
        snaps.push({
          tick: a.tick,
          episodeId: ep,
          ball: { x: a.ball.x, y: a.ball.y, vx: a.ball.vx, vy: a.ball.vy },
          players: a.players.map(p => ({
            id: p.id,
            team: p.team,
            x: p.x,
            y: p.y,
            vx: p.vx * FIELD.width,
            vy: p.vy * FIELD.width,
            stamina: p.stamina,
            kickLock: Boolean(p.kickLock),
            role: p.role ?? 'field'
          }))
        });
      }
    }
  }
  return snaps;
}

function toRawRow(snapshot) {
  const row = new Array(44).fill(0);
  row[0] = snapshot.ball.x;
  row[1] = snapshot.ball.y;
  row[2] = snapshot.ball.vx;
  row[3] = snapshot.ball.vy;
  const blue = snapshot.players.filter(p => p.team === 'blue');
  const red = snapshot.players.filter(p => p.team === 'red');
  for (let i = 0; i < Math.min(3, blue.length); i++) {
    const p = blue[i];
    const off = 4 + i * 6;
    row[off] = p.x; row[off + 1] = p.y; row[off + 2] = p.vx; row[off + 3] = p.vy;
    row[off + 4] = p.stamina; row[off + 5] = p.kickLock ? 1 : 0;
  }
  for (let i = 0; i < Math.min(3, red.length); i++) {
    const p = red[i];
    const off = 22 + i * 6;
    row[off] = p.x; row[off + 1] = p.y; row[off + 2] = p.vx; row[off + 3] = p.vy;
    row[off + 4] = p.stamina; row[off + 5] = p.kickLock ? 1 : 0;
  }
  row[40] = blue.length;
  return row;
}

function yFlipSnapshot(snapshot) {
  return {
    ...snapshot,
    ball: {
      x: snapshot.ball.x,
      y: FIELD_H - snapshot.ball.y,
      vx: snapshot.ball.vx,
      vy: -snapshot.ball.vy
    },
    players: snapshot.players.map(p => ({
      ...p,
      y: FIELD_H - p.y,
      vy: -p.vy
    }))
  };
}

function maxDiff(a, b) {
  assert.equal(a.length, b.length, `Length mismatch: ${a.length} vs ${b.length}`);
  let m = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > m) m = d;
  }
  return m;
}

async function run() {
  const { values: opts } = parseArgs({
    options: {
      'features-only': { type: 'boolean', default: false },
      weights: { type: 'string', default: resolve(ROOT, 'prototype/js/rating/value_weights.json') },
      checkpoint: { type: 'string', default: resolve(ROOT, 'scratch/rating/model/best.pt') }
    }
  });

  const cases = makeTestCases();
  const py = findPython();

  // 1. Feature extractor parity (JS vs Python scalar AND vectorized batch)
  const pyFeatureScript = `
import json, sys
import numpy as np
sys.path.insert(0, ${JSON.stringify(resolve(ROOT, 'scripts/rating'))})
from features import extract_snapshot_features, extract_batch_from_raw

payload = json.loads(sys.stdin.read())
out = []
for item in payload["cases"]:
    f = extract_snapshot_features(item["snapshot"], item["team"])
    out.append({
        "ball": f["ball"].tolist(),
        "own": f["own"].reshape(-1).tolist(),
        "ownMask": f["own_mask"].tolist(),
        "opp": f["opp"].reshape(-1).tolist(),
        "oppMask": f["opp_mask"].tolist(),
        "format": float(f["format"])
    })

raw_rows = np.array(payload["rawRows"], dtype=np.float32)
batch_blue = extract_batch_from_raw(raw_rows, "blue", y_flip=False)
batch_red = extract_batch_from_raw(raw_rows, "red", y_flip=False)
batch_blue_flip = extract_batch_from_raw(raw_rows, "blue", y_flip=True)
print(json.dumps({
    "scalar": out,
    "batchBlue": {k: v.reshape(len(raw_rows), -1).tolist() for k, v in batch_blue.items()},
    "batchRed": {k: v.reshape(len(raw_rows), -1).tolist() for k, v in batch_red.items()},
    "batchBlueFlip": {k: v.reshape(len(raw_rows), -1).tolist() for k, v in batch_blue_flip.items()}
}))
`;

  const symmetricCases = cases.filter(c => {
    const b = c.snapshot.players.filter(p => p.team === 'blue').length;
    const r = c.snapshot.players.filter(p => p.team === 'red').length;
    return b === r && b >= 1 && b <= 3;
  });

  const pyRes = spawnSync(py, ['-c', pyFeatureScript], {
    input: JSON.stringify({
      cases,
      rawRows: symmetricCases.map(c => toRawRow(c.snapshot))
    }),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
  if (pyRes.status !== 0) {
    throw Error(`Python feature parity script failed:\n${pyRes.stderr}\n${pyRes.stdout}`);
  }
  const pyOut = JSON.parse(pyRes.stdout);

  let maxScalarDiff = 0;
  for (let i = 0; i < cases.length; i++) {
    const js = extractFeatures(cases[i].snapshot, cases[i].team);
    const pyItem = pyOut.scalar[i];
    maxScalarDiff = Math.max(
      maxScalarDiff,
      maxDiff(js.ball, pyItem.ball),
      maxDiff(js.own, pyItem.own),
      maxDiff(js.ownMask, pyItem.ownMask),
      maxDiff(js.opp, pyItem.opp),
      maxDiff(js.oppMask, pyItem.oppMask),
      Math.abs(js.format - pyItem.format)
    );
  }
  assert.ok(maxScalarDiff < 1e-5, `JS vs Python scalar feature mismatch: ${maxScalarDiff}`);

  let maxBatchDiff = 0;
  for (let i = 0; i < symmetricCases.length; i++) {
    const snap = symmetricCases[i].snapshot;
    const jsB = extractFeatures(snap, 'blue');
    const jsR = extractFeatures(snap, 'red');
    const jsBF = extractFeatures(yFlipSnapshot(snap), 'blue');
    for (const [js, bObj] of [[jsB, pyOut.batchBlue], [jsR, pyOut.batchRed], [jsBF, pyOut.batchBlueFlip]]) {
      maxBatchDiff = Math.max(
        maxBatchDiff,
        maxDiff(js.ball, bObj.ball[i]),
        maxDiff(js.own, bObj.own[i]),
        maxDiff(js.ownMask, bObj.own_mask[i]),
        maxDiff(js.opp, bObj.opp[i]),
        maxDiff(js.oppMask, bObj.opp_mask[i]),
        Math.abs(js.format - bObj.format[i][0])
      );
    }
  }
  assert.ok(maxBatchDiff < 1e-5, `JS vs Python batch feature mismatch: ${maxBatchDiff}`);
  console.log(
    `Feature parity PASSED (${cases.length} cases): scalar_max_diff=${maxScalarDiff.toExponential(2)}, batch_max_diff=${maxBatchDiff.toExponential(2)}`
  );

  if (opts['features-only']) return;

  // 2. Model inference parity (PyTorch vs JS nn_value.js)
  if (!existsSync(opts.weights)) {
    throw Error(`Weights file not found: ${opts.weights} (run with --features-only before training)`);
  }
  const { createNNValueProvider, loadNNValueProvider, VALUE_WEIGHTS_SHA } = await import('../../prototype/js/rating/nn_value.js');
  const { createHash } = await import('node:crypto');
  const { readFile } = await import('node:fs/promises');
  const rawBytes = readFileSync(opts.weights);
  const actualSha = createHash('sha256').update(rawBytes).digest('hex');
  if (VALUE_WEIGHTS_SHA && resolve(opts.weights) === resolve(ROOT, 'prototype/js/rating/value_weights.json')) {
    assert.equal(actualSha, VALUE_WEIGHTS_SHA, `VALUE_WEIGHTS_SHA mismatch: ${actualSha} vs ${VALUE_WEIGHTS_SHA}`);
    // Verify async loader with SHA-256 & corrupt-hash rejection
    const loaded = await loadNNValueProvider(() => readFile(opts.weights));
    assert.equal(loaded.sha, VALUE_WEIGHTS_SHA);
    await assert.rejects(
      loadNNValueProvider(async () => Buffer.concat([rawBytes, Buffer.from(' ')]), { expectedSha: VALUE_WEIGHTS_SHA }),
      /SHA-256 mismatch/
    );
  }
  const weights = JSON.parse(rawBytes.toString('utf8'));
  const provider = createNNValueProvider(weights);

  const pyModelScript = `
import json, sys, base64
import numpy as np
import torch
sys.path.insert(0, ${JSON.stringify(resolve(ROOT, 'scripts/rating'))})
from features import extract_snapshot_features
from train_value import ValueNet

payload = json.loads(sys.stdin.read())
w = json.loads(open(payload["weightsPath"], "r", encoding="utf-8").read())

def run_model(model, temps, activation):
    model.eval()
    results = []
    with torch.no_grad():
        for item in payload["cases"]:
            f = extract_snapshot_features(item["snapshot"], item["team"])
            ball = torch.from_numpy(f["ball"]).unsqueeze(0)
            own = torch.from_numpy(f["own"]).unsqueeze(0)
            own_m = torch.from_numpy(f["own_mask"]).unsqueeze(0)
            opp = torch.from_numpy(f["opp"]).unsqueeze(0)
            opp_m = torch.from_numpy(f["opp_mask"]).unsqueeze(0)
            fmt = torch.tensor([float(f["format"])], dtype=torch.float32)
            logits = model(ball, own, own_m, opp, opp_m, fmt)[0].numpy()
            if activation == "softmax3":
                zs = float(logits[0]) / float(temps[0])
                zc = float(logits[1]) / float(temps[1])
                m = max(0.0, zs, zc)
                es, ec, en = np.exp(zs - m), np.exp(zc - m), np.exp(0.0 - m)
                denom = es + ec + en
                results.append([float(es / denom), float(ec / denom)])
            else:
                ps = float(1.0 / (1.0 + np.exp(-float(logits[0]) / float(temps[0]))))
                pc = float(1.0 / (1.0 + np.exp(-float(logits[1]) / float(temps[1]))))
                results.append([ps, pc])
    return results

def decode_tensor(obj):
    if isinstance(obj, list):
        return np.array(obj, dtype=np.float32)
    raw = np.frombuffer(base64.b64decode(obj["data"]), dtype="<i2").astype(np.float32).reshape(obj["shape"])
    if "scales" in obj:
        scales = np.array(obj["scales"], dtype=np.float32)[:, None]
        return raw * scales
    return raw * np.float32(obj["scale"])

# Reconstruct from exported JSON
m_json = ValueNet()
def load_seq(seq, layers):
    linears = [m for m in seq if isinstance(m, torch.nn.Linear)]
    for lin, item in zip(linears, layers):
        with torch.no_grad():
            lin.weight.copy_(torch.from_numpy(decode_tensor(item["weight"])).view_as(lin.weight))
            lin.bias.copy_(torch.from_numpy(decode_tensor(item["bias"])).view_as(lin.bias))
load_seq(m_json.own_enc, w["ownEnc"])
load_seq(m_json.opp_enc, w["oppEnc"])
load_seq(m_json.head, w["head"])
res_json = run_model(m_json, w["temperature"], w["activation"])

res_ckpt = None
ckpt_path = payload.get("ckptPath")
if ckpt_path:
    import os
    if os.path.exists(ckpt_path):
        ckpt = torch.load(ckpt_path, map_location="cpu", weights_only=False)
        m_ckpt = ValueNet()
        m_ckpt.load_state_dict(ckpt["state_dict"])
        res_ckpt = run_model(m_ckpt, ckpt["temperature"], ckpt.get("activation", "sigmoid"))

print(json.dumps({"fromJson": res_json, "fromCkpt": res_ckpt}))
`;

  const pyInf = spawnSync(py, ['-c', pyModelScript], {
    input: JSON.stringify({
      cases,
      weightsPath: opts.weights,
      ckptPath: opts.checkpoint
    }),
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024
  });
  if (pyInf.status !== 0) {
    throw Error(`Python inference parity failed:\n${pyInf.stderr}\n${pyInf.stdout}`);
  }
  const pyPreds = JSON.parse(pyInf.stdout);

  let maxJsonDiff = 0;
  let maxCkptDiff = 0;
  for (let i = 0; i < cases.length; i++) {
    const jsPred = provider.evaluateState(cases[i].snapshot, cases[i].team);
    assert.ok(Number.isFinite(jsPred.pScore) && jsPred.pScore >= 0 && jsPred.pScore <= 1);
    assert.ok(Number.isFinite(jsPred.pConcede) && jsPred.pConcede >= 0 && jsPred.pConcede <= 1);
    const [pyS, pyC] = pyPreds.fromJson[i];
    maxJsonDiff = Math.max(maxJsonDiff, Math.abs(jsPred.pScore - pyS), Math.abs(jsPred.pConcede - pyC));
    if (pyPreds.fromCkpt) {
      const [cS, cC] = pyPreds.fromCkpt[i];
      maxCkptDiff = Math.max(maxCkptDiff, Math.abs(jsPred.pScore - cS), Math.abs(jsPred.pConcede - cC));
    }
  }
  assert.ok(maxJsonDiff < 1e-5, `JS vs exported-JSON PyTorch mismatch: ${maxJsonDiff}`);
  if (pyPreds.fromCkpt) {
    assert.ok(maxCkptDiff < 1e-4, `JS vs raw-checkpoint PyTorch mismatch: ${maxCkptDiff}`);
  }

  // 3. Permutation invariance (all cases) + symmetry on real live match states (1v1/2v2/3v3)
  let maxPermDiff = 0;
  for (const c of symmetricCases) {
    const baseBlue = provider.evaluateState(c.snapshot, 'blue');
    const shuffled = {
      ...c.snapshot,
      players: [...c.snapshot.players].reverse()
    };
    const permBlue = provider.evaluateState(shuffled, 'blue');
    maxPermDiff = Math.max(
      maxPermDiff,
      Math.abs(baseBlue.pScore - permBlue.pScore),
      Math.abs(baseBlue.pConcede - permBlue.pConcede)
    );
  }
  assert.ok(maxPermDiff < 1e-6, `Permutation invariance failed: ${maxPermDiff}`);

  const realSnaps = collectRealGameSnapshots();
  let sumSymDiff = 0;
  let maxSymDiff = 0;
  let sumFlipDiff = 0;
  let maxFlipDiff = 0;
  for (const snap of realSnaps) {
    const baseBlue = provider.evaluateState(snap, 'blue');
    const baseRed = provider.evaluateState(snap, 'red');
    const flipped = provider.evaluateState(yFlipSnapshot(snap), 'blue');
    const sd = Math.max(
      Math.abs(baseBlue.pScore - baseRed.pConcede),
      Math.abs(baseBlue.pConcede - baseRed.pScore)
    );
    sumSymDiff += sd;
    if (sd > maxSymDiff) maxSymDiff = sd;
    const fd = Math.max(
      Math.abs(baseBlue.pScore - flipped.pScore),
      Math.abs(baseBlue.pConcede - flipped.pConcede)
    );
    sumFlipDiff += fd;
    if (fd > maxFlipDiff) maxFlipDiff = fd;
  }
  const meanSymDiff = sumSymDiff / realSnaps.length;
  const meanFlipDiff = sumFlipDiff / realSnaps.length;
  assert.ok(meanSymDiff < 0.01, `Real-game team symmetry degraded: mean=${meanSymDiff}`);
  assert.ok(meanFlipDiff < 0.01, `Real-game Y-flip symmetry degraded: mean=${meanFlipDiff}`);

  // Football sanity scenarios
  const openShot = provider.evaluateState({
    tick: 100, episodeId: 0,
    ball: { x: 1450, y: 405, vx: 580, vy: 0 },
    players: [
      { id: 'blue0', team: 'blue', x: 1390, y: 405, vx: 150, vy: 0, stamina: 0.8, kickLock: true },
      { id: 'blue1', team: 'blue', x: 900, y: 300, vx: 40, vy: 0, stamina: 0.9, kickLock: false },
      { id: 'blue2', team: 'blue', x: 600, y: 500, vx: 0, vy: 0, stamina: 1.0, kickLock: false },
      { id: 'red3', team: 'red', x: 1100, y: 200, vx: 100, vy: 80, stamina: 0.7, kickLock: false },
      { id: 'red4', team: 'red', x: 1200, y: 650, vx: 80, vy: -80, stamina: 0.7, kickLock: false },
      { id: 'red5', team: 'red', x: 900, y: 450, vx: 50, vy: 0, stamina: 0.8, kickLock: false }
    ]
  }, 'blue');
  const blockedShot = provider.evaluateState({
    tick: 100, episodeId: 0,
    ball: { x: 1380, y: 405, vx: 450, vy: 0 },
    players: [
      { id: 'blue0', team: 'blue', x: 1320, y: 405, vx: 120, vy: 0, stamina: 0.8, kickLock: true },
      { id: 'blue1', team: 'blue', x: 900, y: 300, vx: 40, vy: 0, stamina: 0.9, kickLock: false },
      { id: 'blue2', team: 'blue', x: 600, y: 500, vx: 0, vy: 0, stamina: 1.0, kickLock: false },
      { id: 'red3', team: 'red', x: 1520, y: 405, vx: -50, vy: 0, stamina: 0.9, kickLock: false },
      { id: 'red4', team: 'red', x: 1480, y: 380, vx: -30, vy: 20, stamina: 0.9, kickLock: false },
      { id: 'red5', team: 'red', x: 1200, y: 450, vx: 50, vy: 0, stamina: 0.8, kickLock: false }
    ]
  }, 'blue');
  const ownCorner = provider.evaluateState({
    tick: 100, episodeId: 0,
    ball: { x: 140, y: 740, vx: -50, vy: 40 },
    players: [
      { id: 'blue0', team: 'blue', x: 220, y: 710, vx: -80, vy: 30, stamina: 0.8, kickLock: false },
      { id: 'blue1', team: 'blue', x: 400, y: 450, vx: 0, vy: 0, stamina: 0.9, kickLock: false },
      { id: 'blue2', team: 'blue', x: 700, y: 300, vx: 0, vy: 0, stamina: 1.0, kickLock: false },
      { id: 'red3', team: 'red', x: 180, y: 690, vx: -60, vy: 40, stamina: 0.8, kickLock: false },
      { id: 'red4', team: 'red', x: 500, y: 420, vx: -50, vy: 0, stamina: 0.9, kickLock: false },
      { id: 'red5', team: 'red', x: 950, y: 400, vx: 0, vy: 0, stamina: 1.0, kickLock: false }
    ]
  }, 'blue');
  assert.ok(openShot.pScore > blockedShot.pScore, `Expected openShot (${openShot.pScore}) > blockedShot (${blockedShot.pScore})`);
  assert.ok(openShot.pScore > 0.5, `Expected high pScore on clear open shot, got ${openShot.pScore}`);
  assert.ok(openShot.pScore > ownCorner.pScore + 0.35, `Expected openShot >> ownCorner`);
  assert.ok(ownCorner.pConcede > ownCorner.pScore, `Expected ownCorner pConcede > pScore`);

  // Throughput benchmark (3000 snapshots)
  const benchSnap = cases[0].snapshot;
  const t0 = performance.now();
  let acc = 0;
  for (let i = 0; i < 3000; i++) {
    const res = provider.evaluateState(benchSnap, i & 1 ? 'red' : 'blue');
    acc += res.pScore - res.pConcede;
  }
  const elapsedMs = performance.now() - t0;

  console.log(
    `Inference parity PASSED (${cases.length} cases): ` +
    `js_vs_json=${maxJsonDiff.toExponential(2)}, ` +
    `js_vs_ckpt=${maxCkptDiff.toExponential(2)}, ` +
    `perm_max=${maxPermDiff.toExponential(2)}, ` +
    `sym_mean=${meanSymDiff.toFixed(4)} (max=${maxSymDiff.toFixed(4)}), ` +
    `yflip_mean=${meanFlipDiff.toFixed(4)} (max=${maxFlipDiff.toFixed(4)})`
  );
  console.log(
    `Sanity PASSED: openShot=(${openShot.pScore.toFixed(3)}, ${openShot.pConcede.toFixed(3)}), ` +
    `blockedShot=(${blockedShot.pScore.toFixed(3)}, ${blockedShot.pConcede.toFixed(3)}), ` +
    `ownCorner=(${ownCorner.pScore.toFixed(3)}, ${ownCorner.pConcede.toFixed(3)}), ` +
    `3000 evals=${elapsedMs.toFixed(1)}ms (checksum=${acc.toFixed(3)})`
  );
}

await run();
