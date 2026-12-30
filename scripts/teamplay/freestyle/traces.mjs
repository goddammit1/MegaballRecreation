import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { root } from '../hard/rollouts.mjs';

export const work = resolve(root, 'scratch/h1_freestyle');
export function list(directory) {
  const folder = resolve(work, directory);
  return readdirSync(folder).filter(n => n.endsWith('.bin')).sort().map(name => join(folder, name));
}
export function readMatch(file) {
  const bytes = readFileSync(file);
  const end = bytes.indexOf(10);
  const meta = JSON.parse(bytes.subarray(0, end).toString('utf8'));
  const body = bytes.subarray(end+1);
  if (meta.hz !== 60 || meta.width !== 48 || meta.frames*192 !== body.byteLength ||
      createHash('sha256').update(body).digest('hex') !== meta.sha) throw Error('Bad capture');
  const data = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset+body.byteLength));
  const frame = k => data.subarray(k*48, (k+1)*48);
  function pose(k) {
    const row = frame(k);
    const xy = [];
    for (let j=4;j<40;j+=6) xy.push([row[j], row[j+1]]);
    xy.push([row[0], row[1]]);
    return xy;
  }
  function observation(k) {
    const row = frame(k);
    const validCount = Math.min(21, row[40]/3+1);
    if (!Number.isInteger(validCount) || row[44] !== -1) throw Error('Not a decision frame');
    // Reconstruct kickoff coordinates at t=0 from the first available frame
    // only for harvesting. No training examples use that approximate frame.
    const history = Array.from({length:21}, (_,j) => pose(Math.max(k-row[40]+1, k-(20-j)*3)));
    const extra = [];
    for (let j=4;j<40;j+=6) {
      const d = Math.hypot(row[j]-row[0], row[j+1]-row[1]);
      extra.push([row[j+4], 1, +(!row[j+5] && d <= 62), 1]);
    }
    return {history, extra, validCount};
  }
  return {meta, data, frame, observation};
}

export function* referenceExamples() {
  const ref = join(work, 'reference');
  const meta = JSON.parse(readFileSync(join(ref,'human-rows.json')));
  const bytes = readFileSync(join(ref,'human.f32'));
  const xy = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength/4);
  if (xy.length !== meta.length*37*14 || !xy.every(Number.isFinite)) throw Error('Bad reference windows');
  for (const e of meta) {
    const slot = e.slot, side = +(slot >= 3), sign = 1 - 2*side;
    const x = e.id*37*14;
    const at = (t,i) => x + t*14 + i*2;
    const point = (t,i) => [xy[at(t,i)], xy[at(t,i)+1]];
    const gap = (t,i) => Math.hypot(xy[at(t,i)]-xy[at(t,6)], xy[at(t,i)+1]-xy[at(t,6)+1]);
    // Also retain clean pro-human steep lifts, corner end-wall escapes, switches and open back-passes.
    let extraTag = '';
    if (e.action === 'release' && e.dx <= 89 && !e.lift) {
      const bx0 = xy[at(20,6)]*sign, by0 = xy[at(20,6)+1];
      const opps = side ? [0,1,2] : [3,4,5];
      const mates = (side ? [3,4,5] : [0,1,2]).filter(j => j !== slot);
      let hor = 12, minMate = 999, minOpp = 999, maxAy = 0, minAyAfter = 999, maxAx = -999, minAxAfter = 999, maxDy = 0;
      for (let h=1; h<=12; h++) {
        const t = 20 + h;
        const od = Math.min(...opps.map(o => gap(t, o)));
        if (od < 58) { hor = h - 1; break; }
        minOpp = Math.min(minOpp, od);
        minMate = Math.min(minMate, ...mates.map(m => gap(t, m)));
        const bx = xy[at(t,6)]*sign, by = xy[at(t,6)+1];
        const ay = Math.abs(by);
        if (ay > maxAy) { maxAy = ay; minAyAfter = ay; } else minAyAfter = Math.min(minAyAfter, ay);
        if (bx > maxAx) { maxAx = bx; minAxAfter = bx; } else minAxAfter = Math.min(minAxAfter, bx);
        maxDy = Math.max(maxDy, Math.abs(by - by0));
      }
      if (hor < 4) continue;
      const steepLift = Math.abs(by0) > 255 && maxAy >= 360 && maxAy - minAyAfter >= 85 && e.dx > -140;
      const cornerEnd = bx0 > 480 && Math.abs(by0) > 155 && maxAx >= 765 && maxAx - minAxAfter >= 55;
      const switchPass = maxDy >= 175 && (minMate < 85 || minOpp >= 85);
      const backPass = e.dx > -380 && e.dx < 20 && bx0 > -600 && minMate < 80 && minOpp >= 72;
      if (steepLift) extraTag = 'steepLift';
      else if (cornerEnd) extraTag = 'cornerEnd';
      else if (switchPass) extraTag = 'switchPass';
      else if (backPass) extraTag = 'backPass';
      else continue;
    }
    const weight = e.lift ? 3.8 : extraTag === 'steepLift' ? 3.4 : extraTag === 'cornerEnd' ? 3.2 :
      e.lead ? 2.7 : extraTag === 'switchPass' ? 2.2 : e.cut ? 2.2 : extraTag === 'backPass' ? 2.0 :
      e.turn ? 1.65 : e.space ? 1.4 : 1;
    const release = e.action === 'release';
    // The sample before the peak of an impulse is less contaminated by
    // the outgoing velocity. Do not assign a key press to an observed frame.
    for (let t = Math.max(20-e.past+3, 8); t <= (release ? 19 : 23); t++) {
      if (gap(t,slot) > 148 || gap(t,slot) < 33) continue;
      if (!release && gap(t,slot) > 76) continue;
      const pose = n => Array.from({length:7}, (_,i) => point(n,i));
      const validCount = Math.min(21, 1 + t - (20-e.past));
      const history = Array.from({length:21}, (_,j) => pose(Math.max(20-e.past, t-20+j)));
      // Displayed stamina is missing from broadcast tracks. No stamina
      // targets or simulated input edges are taken from the footage.
      const extra = Array.from({length:6}, (_,i) => [0, 0, +(gap(t,i) <= 62), 1]);
      const target = point(t+4,slot).map((a,j) => (a-xy[at(t,slot)+j])*5);
      if (Math.hypot(...target) > 295) continue;
      const support = Array.from({length:3}, (_,i) => {
        const j = side*3+i;
        return point(t+6,j).map((a,k) => (a-xy[at(t,j)+k])*(20/6));
      });
      yield {e, slot, side, t, validCount, weight, extraTag, history, extra, target, support};
    }
  }
}
