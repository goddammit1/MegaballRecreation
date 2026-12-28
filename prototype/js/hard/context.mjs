import { features, X, Y } from './vision.mjs';

export const CONTEXT=112;
const clip=v=>Math.max(-2,Math.min(2,v));
const distance=Math.hypot;
export function context(scene,history,side,i,age){
  const p=scene.own[i], b=scene.ball, sign=side?-1:1;
  const [x0,y0]=history[15][6], [x1,y1]=history[0][6];
  const [px,py]=history[10][i+side*3];
  const mates=scene.own.filter(q=>q!==p);
  const a=mates[0],c=mates[1];
  const lane=q=>q.y-b.y*Math.max(0,Math.min(1,(q.x+X)/Math.max(1,b.x+X)));
  const cover=q=>Math.min(1,Math.max(0,(b.x-q.x+15)/136))*Math.max(0,1-Math.abs(lane(q))/210);
  const nearest=Math.min(a.d,c.d);
  const out=features(scene,p);
  out.push(
    p.x/X,p.y/Y,clip((p.x-Math.min(a.x,c.x))/255),clip(lane(p)/157),
    cover(p),Math.max(cover(a),cover(c)),
    clip((p.d-nearest)/85),+(p.d<=nearest),clip((scene.opp[0].d-nearest)/130),
    clip(Math.min(distance(p.x-a.x,p.y-a.y),distance(p.x-c.x,p.y-c.y))/155),
    clip((p.x-sign*px)/90),clip((p.y-py)/90),
    clip((b.x-sign*x0)/90),clip((b.y-y0)/90),
    clip((b.x-sign*x1)/240),clip((b.y-y1)/240),
    clip(distance(b.x-sign*x0,b.y-y0)/30),clip(distance(b.x-sign*x1,b.y-y1)/70),
    1-age/20,Math.max(0,1-age/7),
    Math.abs(b.x)/X,Math.abs(b.y)/Y
  );
  return out;
}
