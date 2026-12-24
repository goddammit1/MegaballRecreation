const assert = require('node:assert/strict');
const lab = require("../lab/physics.js");
const P = process.env.REFINE === "1" ? { ...lab, step: (state, input, dt) => lab.step(state, {...input, refine:true}, dt) } : lab;
const R = P.REFERENCE, D = P.PLAYER_RADIUS + P.BALL_RADIUS;
const limits = [P.WIDTH, P.HEIGHT];
const idle = {direction: [0, 0]};
const near = (x, y, tolerance = 1e-8) =>
  assert.ok(Math.abs(x - y) <= tolerance, `${x} differs from ${y}`);
function pin(direction) {
  const s = P.makeState();
  const length = Math.hypot(...direction);
  s.ball.position = direction.map((v, i) => {
    const inset = i === 0 ? P.END_INSET : P.INSET;
    return v > 0 ? limits[i] - inset : v < 0 ? inset : limits[i]/2;
  });
  s.player.position = direction.map((v,i) => s.ball.position[i] - D*v/length);
  return s;
}
function separation(s) {
  return Math.hypot(...s.player.position.map((x,i) => x-s.ball.position[i]));
}
let pins = 0, sweeps = 0, maxOverlap = 0;
for (const x of [-1,0,1]) for (const y of [-1,0,1]) {
  if (!x && !y) continue;
  const direction = [x,y];
  for (const sprint of [false,true]) for (const hz of [30,60,120]) {
    const s = pin(direction);
    const start = [...s.ball.position];
    for (let tick = 0; tick < hz; tick++) {
      P.step(s,{direction,sprint},1/hz);
      near((D - separation(s))*R,0,0.01);
      near(Math.hypot(...s.ball.velocity)*R,0,0.01);
      near(Math.hypot(...s.player.velocity)*R,0,0.01);
      assert.deepEqual(s.ball.position,start);
    }
    assert.equal(s.contactCount,1);
    assert.equal(s.contactTicks,hz);
    assert.equal(s.rebounds,0);
    P.step(s,{direction:[-x,-y]});
    assert.ok(separation(s)>D);
    for(let i=0;i<5;i++) P.step(s,{direction});
    assert.equal(s.contactCount,2);
    pins++;
  }
  if (x && y) continue;
  const i = x ? 0 : 1, j = 1-i, sign = x || y;
  // A deliberate kick into the wall must survive projection.
  const k = pin(direction);
  P.step(k,{direction,kick:true});
  assert.ok(k.kick.hit);
  near(k.ball.velocity[i]*sign,.334);
  P.step(k,idle);
  assert.equal(k.rebounds,1);
  // A free impact keeps its restitution and applies tangential loss once.
  const f = pin(direction);
  f.player.position = [.5,.31];
  f.ball.position[i] -= sign/R;
  f.ball.velocity[i] = sign*.3;
  f.ball.velocity[j] = .12;
  P.step(f,idle);
  assert.equal(f.rebounds,1);
  near(f.ball.velocity[i],-sign*.3*P.WALL_BOUNCE[i]*Math.exp(-1.33*P.DT));
  near(f.ball.velocity[j],.12*.98*Math.exp(-1.33*P.DT));
  // Arrange exact tangential alignment at impact to isolate friction.
  const g = pin(direction);
  g.ball.velocity[j] = .1;
  g.player.position[j] += .1*(-Math.expm1(-1.33*P.DT))/1.33;
  P.step(g,{direction});
  near(g.ball.velocity[j],.1*Math.exp(-1.33*P.DT));
  assert.equal(g.rebounds,0);
  // Oblique pressure and steering along both tangential directions.
  for(let deg=-72;deg<=72;deg++) for(const turn of [-1,0,1]) {
    const s=pin(direction), angle=deg*Math.PI/180;
    s.player.position[i]=s.ball.position[i]-sign*D*Math.cos(angle);
    s.player.position[j]-=D*Math.sin(angle);
    const input=[...direction];
    input[j]=turn;
    for(let t=0;t<120;t++){
      P.step(s,{direction:input,sprint:true});
      const overlap=(D-separation(s))*R;
      maxOverlap=Math.max(maxOverlap,overlap);
      assert.ok(overlap<=.010001);
      for(const a of [0,1]){
        const inset = a === 0 ? P.END_INSET : P.INSET;
        assert.ok(s.ball.position[a]>=inset && s.ball.position[a]<=limits[a]-inset);
        assert.ok(s.player.position[a]>=P.PLAYER_INSET && s.player.position[a]<=limits[a]-P.PLAYER_INSET);
      }
    }
    sweeps++;
  }
}
console.log({pins,sweeps,maxOverlap});
if(process.argv[2]) {
  const old=require(require('node:path').resolve(process.argv[2]));
  for(const mode of ['dribble','range','rebound']) {
    const a=old.makeState(mode), b=P.makeState(mode);
    for(let t=0;t<180;t++){
      const input={direction:mode==='dribble'?[1,0]:[0,0],kick:t===0 && mode==='range'};
      old.step(a,input);P.step(b,input);
      for(const key of ['player','ball','kick','rebounds']) assert.deepEqual(a[key],b[key]);
    }
    console.log(mode,'180 steps match');
  }
}

// Reflect the original local grid, including the input, across both axes.
// The swapped grid starts against the other wall at the same corner.
const unit = degrees => [Math.cos(degrees*Math.PI/180), Math.sin(degrees*Math.PI/180)];
const corners = [];
for (const sx of [1,-1]) for (const sy of [1,-1]) for (const swap of [false,true]) {
  const corner = (sy>0?'top':'bottom') + (sx>0?'Left':'Right');
  const signs = [sx,sy];
  const transform = ([x,y]) => swap ? [sx*y,sy*x] : [sx*x,sy*y];
  let cases=0, depthCases=0, closingCases=0, depthTicks=0, closingTicks=0;
  let maxDepth=0, maxClosing=0;
  for(let a=0;a<360;a+=3) for(let b=0;b<360;b+=15) {
    const normal = transform(unit(a));
    const input = {direction:transform(unit(b)),sprint:true};
    for (const gap of [0,1,3,7,10,15,20,25,30,40,50]) {
      const s=P.makeState();
      s.ball.position=transform([P.INSET,P.INSET+gap/R]).map((v,i)=>signs[i]>0?v:limits[i]+v);
      s.player.position=s.ball.position.map((v,i)=>v-normal[i]*D);
      if (s.player.position.some((v,i)=>v<P.PLAYER_INSET || v>limits[i]-P.PLAYER_INSET)) continue;
      cases++;
      let deep=false, closingFast=false;
      for(let t=0;t<60;t++) {
        P.step(s,input);
        for(let i=0;i<2;i++) {
          const p=s.player.position[i], q=s.ball.position[i];
          assert.ok(p>=P.PLAYER_INSET && p<=limits[i]-P.PLAYER_INSET);
          const inset = i === 0 ? P.END_INSET : P.INSET;
          assert.ok(q>=inset && q<=limits[i]-inset);
        }
        const d=separation(s);
        if(d>D) continue;
        const depth=(D-d)*R;
        const closing=s.ball.position.reduce((sum,v,i)=>sum+
          (v-s.player.position[i])*(s.player.velocity[i]-s.ball.velocity[i])/d,0)*R;
        maxDepth=Math.max(maxDepth,depth);
        maxClosing=Math.max(maxClosing,closing);
        if(depth>.01) {deep=true;depthTicks++;}
        if(closing>.01) {closingFast=true;closingTicks++;}
      }
      if(deep) depthCases++;
      if(closingFast) closingCases++;
    }
  }
  corners.push({corner,start:swap?'Y':'X',cases,depthCases,depthTicks,closingCases,closingTicks,maxDepth,maxClosing});
}
console.table(corners);

// No steering along the wall. All lateral motion must come from the normal impulse.
const offsets=[];
for(const i of [0,1]) for(const sign of [-1,1]) for(const side of [-1,1])
for(const sprint of [false,true]) for(const h of [0,.01,.1,1,2,5,10,15,20,25,30,35,40,43]) {
  const j=1-i, direction=[0,0];
  direction[i]=sign;
  const s=pin(direction), start=[...s.ball.position];
  s.player.position[i]=start[i]-sign*Math.sqrt(D*D-(h/R)**2);
  s.player.position[j]=start[j]-side*h/R;
  let peak=0,last=0,half=0,one=0,firstFree=0,decayError=0;
  for(let t=1;t<=120;t++) {
    const prev=s.ball.velocity[j];
    P.step(s,{direction,sprint});
    const v=s.ball.velocity[j]*side*R, pos=(s.ball.position[j]-start[j])*side*R;
    near((s.ball.position[i]-start[i])*R,0);
    near(s.ball.velocity[i]*R,0);
    assert.ok(v>=-1e-8 && pos>=last-1e-8);
    if(!s.touching) {
      if(!firstFree) firstFree=t;
      decayError=Math.max(decayError,Math.abs(s.ball.velocity[j]-prev*Math.exp(-1.33/60))*R);
    }
    peak=Math.max(peak,v);
    last=pos;
    if(t===30) half=pos;
    if(t===60) one=pos;
  }
  assert.equal(s.rebounds,0);
  assert.ok(decayError<1e-8);
  if(h===0) near(peak,0);
  else {
    assert.ok(firstFree && peak>0 && peak<(sprint ? P.PLAYER_MOVEMENT.sprintSpeed : P.PLAYER_MOVEMENT.runSpeed)*R);
    if(h>=5 && h<=35) assert.ok(half>9);
  }
  offsets.push({axis:i,sign,side,sprint,h,peak,half,one,two:last,firstFree,rebounds:s.rebounds,decayError});
}
console.log('offset tests', offsets.length);
if(process.env.RESULTS) require('node:fs').writeFileSync(process.env.RESULTS,JSON.stringify({corners,offsets},null,2));
assert.ok(corners.every(r=>r.cases>=7128));
if (process.env.EXPECT_ONE_PASS_FAILURES !== '1') {
  assert.ok(corners.every(r=>!r.depthCases && !r.closingCases));
}

// Both walls must actually reflect a free ball, in either order. The pressure
// grid alone need not trigger the two different restitution coefficients.
let doubleHits=0;
for(const sx of [-1,1]) for(const sy of [-1,1]) {
  for(let dx=1;dx<=32;dx++) for(let dy=1;dy<=32;dy++) {
    const s=P.makeState();
    s.player.position=[.5,.31];
    s.ball.position=[dx,dy].map((gap,i)=>{
      const nearEdge=(i === 0 ? P.END_INSET : P.INSET)+gap/R;
      return [sx,sy][i]>0 ? nearEdge : limits[i]-nearEdge;
    });
    s.ball.velocity=[-sx*.31,-sy*.23];
    for(let tick=0;tick<10;tick++) P.step(s,idle);
    assert.equal(s.rebounds,2);
    const decay=Math.exp(-1.33*10/60);
    near(s.ball.velocity[0],sx*.31*P.WALL_BOUNCE[0]*.98*decay);
    near(s.ball.velocity[1],sy*.23*.77*.98*decay);
    doubleHits++;
  }
}
console.log('double reflections',doubleHits);

// Glancing player contact in open space. At the end of free flight the
// normal runs along X. No impulse should change Y, even at high slip.
for(const v of [-.25,-.1,.1,.25]) {
  const s=P.makeState('dribble');
  s.ball.velocity=[-.1,v];
  s.ball.position[1]-=v*(-Math.expm1(-1.33*P.DT))/1.33;
  P.step(s,idle);
  if (process.env.REFINE === '1') {
    // Refined contact can already have separated by the end of the tick.
    assert.equal(s.contactTicks,1);
    const t=s.firstImpactMs/1000;
    assert.ok(t>0 && t<P.DT);
    const travel=u=>-Math.expm1(-1.33*u)/1.33;
    const dx=D-.1*travel(t), dy=v*(travel(t)-travel(P.DT));
    near(Math.hypot(dx,dy),D);
    near((s.player.velocity[1]*dx-s.player.velocity[0]*dy)/D,0);
    const vt=(s.ball.velocity[1]*dx-s.ball.velocity[0]*dy)/D;
    near(vt,(v*dx+.1*dy)*Math.exp(-1.33*P.DT)/D);
    continue;
  }
  assert.ok(s.touching);
  near(s.ball.velocity[1],v*Math.exp(-1.33*P.DT));
  near(s.player.velocity[1],0);
}
