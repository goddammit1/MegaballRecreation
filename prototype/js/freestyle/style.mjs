// Local observations only. As in H1, +x is always the direction of attack.
// Use a second reflection so each flank can teach the other one.
import { observe, features } from '../hard/vision.mjs';

export const mirror = [0,1,8,7,6,5,4,3,2];
export const directions = Array.from({length: 9}, (_, d) => {
  const r = (d-1)*Math.PI/4;
  const x = Math.round(Math.cos(r)), y = Math.round(Math.sin(r)), n = Math.hypot(x, y);
  return d ? [x/n, y/n] : [0, 0];
});
export const clip = (x, bound = 1) => Math.max(-bound, Math.min(bound, x));

export function readScene(history, side, extra, validCount) {
  const scene = observe(history[20], history[19], history[18], extra, side);
  const flip = scene.ball.y < 0;
  if (flip) {
    for (const p of [...scene.own, ...scene.opp, scene.ball]) {
      p.y *= -1;
      p.vy *= -1;
      p.uy *= -1;
      p.dy *= -1;
    }
  }
  for (const [i,p] of scene.own.entries()) {
    // Number of consecutive 50 ms samples with the ball within reach.
    let near = 0;
    for (let j=20; j>=21-validCount; j--) {
      const [x,y] = history[j][3*side+i], [bx,by] = history[j][6];
      if (Math.hypot(bx-x,by-y) > 76) break;
      near++;
    }
    p.near = near;
  }
  // A motion submodel that assumes free flight is less reliable in a pin.
  const [bx,by] = history[20][6];
  let spread = 0;
  for (let j=4;j<=20;j+=2) {
    const [x,y] = history[j][6];
    spread = Math.max(spread, Math.hypot(x-bx,y-by));
  }
  const confined = validCount>=17 ? Math.max(0,clip((57-spread)/30)) : 0;
  return {...scene, flip, confined};
}

export function localLogits(logits, flip) {
  if (!flip) return logits;
  const h = logits.slice();
  for (let i=0; i<9; i++) h[i] = logits[mirror[i]];
  return h;
}

export function styleInput(scene, i, logits) {
  const p = scene.own[i], b = scene.ball, q = scene.opp[0];
  const a = features(scene, p);
  const d = Math.max(1,p.d), vd = Math.max(1,Math.hypot(p.ux,p.uy));
  const top = Math.max(...logits.subarray(0,9));
  a.push(clip(p.near/10), clip((q.d-p.d)/150), clip((p.d-60)/40),
    clip((p.dx*p.ux+p.dy*p.uy)/(d*vd)), clip((p.dx*p.uy-p.dy*p.ux)/(d*vd)),
    clip((p.ux-b.ux)/200), clip((p.uy-b.uy)/200), clip((q.dx*q.ux+q.dy*q.uy)/(q.d*210 || 1)),
    clip((382-b.y)/96), clip(Math.hypot(b.ux,b.uy)/440));
  for (let j=0; j<9; j++) a.push(clip((logits[j]-top)/4, 2));
  a.push(clip(logits[9]/4,2), clip(logits[10]/4,2));
  return a;
}

// Position of a potential runner with respect to the ball carrier, the
// third player and the moving defensive line. The slot number is never fed
// to either network.
export function supportInput(scene, i, carrier, logits) {
  const {ball:b, own, opp} = scene;
  const p = own[i], c = own[carrier], r = own[3-i-carrier];
  const a = styleInput(scene,i,logits);
  const scale = Math.max(50,p.d);
  const lane = q => {
    const along = (q.dx*p.dx+q.dy*p.dy)/scale;
    return [along/260,(q.dx*p.dy-q.dy*p.dx)/(scale*155)];
  };
  a.push(p.x/815, p.y/405, p.ux/220, p.uy/220,
    c.dx/75, c.dy/75, c.vx/220, c.vy/220, clip(c.near/10),
    (p.x-r.x)/315, (p.y-r.y)/320, r.ux/220, r.uy/220, ...lane(c));
  for (const q of opp) {
    a.push(...lane(q), (p.x-q.x)/220, (p.y-q.y)/220, q.ux/220, q.uy/220);
  }
  for (let j=111; j<a.length; j++) a[j] = clip(a[j],2);
  return a;
}
