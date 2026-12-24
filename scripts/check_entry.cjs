// Construct trajectories backwards from a known collision time and normal.
const P = require('../lab/physics.js');
const assert = require('node:assert/strict');
const D = P.PLAYER_RADIUS + P.BALL_RADIUS, R = P.REFERENCE, dt = P.DT;
const flight = t => -Math.expm1(-1.33*t)/1.33;
const err = (x,y) => Math.hypot(x[0]-y[0],x[1]-y[1])*R;
const plus = (x,v,t) => x.map((a,i)=>a+v[i]*t);
const rows = [];
const impulseFactor = (1 + P.CONTACT_RESTITUTION) / (1 + P.PLAYER_INVERSE_MASS);
for (const speed of [0, P.PLAYER_MOVEMENT.runSpeed, P.PLAYER_MOVEMENT.sprintSpeed]) for (let angle=0;angle<360;angle+=15) {
  const n = [Math.cos(angle*Math.PI/180),Math.sin(angle*Math.PI/180)];
  const p = [.5,.31], b=plus(p,n,D);
  for(const slip of [-.22,-.1,0,.1,.22]) for(let ms=1;ms<=16;ms++) {
    const t=ms/1000, tail=dt-t;
    const vp=n.map(a=>a*speed);
    const vb=plus(n.map(a=>a*(speed-.32)),[-n[1],n[0]],slip);
    const vin=vb.map(x=>x*Math.exp(1.33*t));
    const dp=plus(vp,n,-.32*impulseFactor*P.PLAYER_INVERSE_MASS),db=plus(vb,n,.32*impulseFactor);
    const result={speed,angle,slip,ms};
    for (const refine of [false,true]) {
      const s=P.makeState();
      s.player={position:plus(p,vp,-t),velocity:[...vp]};
      s.ball={position:plus(b,vin,-flight(t)),velocity:[...vin]};
      P.step(s,{direction:speed?n:[0,0],sprint:speed>.11,refine});
      const key=refine?'inside':'end';
      assert.equal(s.contactCount,1);
      const bp=err(s.ball.position,plus(b,db,flight(tail)));
      const pp=err(s.player.position,plus(p,dp,tail));
      const pe=err(s.player.velocity,dp);
      const be=err(s.ball.velocity,db.map(x=>x*Math.exp(-1.33*tail)));
      result[key]=[bp,pp,be,pe];
      if(refine) {
        assert.ok(Math.abs(s.firstImpactMs-ms)<.000002);
        assert.ok(Math.max(bp,pp,be,pe)<.0001);
      }
    }
    rows.push(result);
  }
}
console.log('Analytic cases',rows.length);
for (const key of ['end','inside']) {
  console.log(key,'max errors (ball px, player px, ball px/s, player px/s)',
    [0,1,2,3].map(i=>Math.max(...rows.map(r=>r[key][i]))));
}
for(const mode of ['dribble','range','rebound']) {
  const a=P.makeState(mode), b=P.makeState(mode);
  for(let i=0;i<180;i++) {
    const input={direction:mode==='dribble'?[1,0]:[0,0],kick:mode==='range' && !i};
    P.step(a,input);
    P.step(b,{...input,refine:true});
    assert.deepEqual(a,b);
  }
}
// First overlap coinciding with a kick or a ball pinned against a wall.
for(const kick of [false,true]) {
  const a=P.makeState();
  a.ball.position[0]=kick ? .5 : 1-P.INSET;
  a.player.position[0]=a.ball.position[0]-D-.2/R;
  const b=structuredClone(a);
  for(const [s,refine] of [[a,false],[b,true]]) P.step(s,{direction:[1,0],kick,refine});
  assert.equal(a.contactCount,1);
  assert.deepEqual(a,b);
}
