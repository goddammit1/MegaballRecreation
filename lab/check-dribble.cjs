const P=require('./physics.js'), lab=require('./dribble.js'),assert=require('node:assert/strict');
const W=P.REFERENCE;
function distance(s){return Math.hypot(...s.ball.position.map((x,i)=>x-s.player.position[i]))*W}
console.log('scenario,refine,e,contact_px,median_px,max_px,away_px,touch_ticks,entries,entries_per_second');
for(const scenario of ['approach','dribble'])for(const refine of [false,true])
for(const gap of lab.separation)for(const e of lab.restitution){
 const contact={separation:gap/W,restitution:e};
 const s=P.makeState(scenario,contact),sample=lab.measure();
 assert.ok(Math.abs(distance(s)-(scenario==='approach'?90:gap))<1e-8);
 for(let i=0;i<180&&sample.size<90;i++){
  const prev=s.contactTicks, count=s.contactCount;
  P.step(s,{direction:[1,0],refine});
  if(s.firstImpactMs!==null)sample.add(distance(s),s.contactTicks>prev,s.contactCount>count);
  assert.ok(distance(s)>=gap-.011);
 }
 assert.equal(sample.size,90);
 const m=sample.values();
 assert.equal(m.touches,s.contactTicks);
 assert.equal(m.entries,s.contactCount);
 if(scenario==='dribble')assert.ok(m.maximum<gap+.01);
 if(scenario==='approach'&&!refine)assert.ok(m.maximum>gap+.3);
 console.log([scenario,+refine,e,gap,m.median,m.maximum,m.maximum-gap,m.touches,m.entries,m.frequency]
  .map(x=>typeof x==='number'?+x.toFixed(5):x).join(','));
 // An isolated head-on impact verifies the restitution for both time paths.
 const r=P.makeState('range',contact);
 r.ball.position[0]=r.player.position[0]+(gap+1)/W;
 r.ball.velocity[0]=-300/W;
 P.step(r,{direction:[0,0],refine});
 assert.equal(r.contactCount,1);
 assert.ok(!refine||r.firstImpactMs<1000/60);
 const hit=300*Math.exp(-P.DAMPING*r.firstImpactMs/1000);
 const v=r.ball.velocity[0]*Math.exp(P.DAMPING*(P.DT-r.firstImpactMs/1000));
 assert.ok(Math.abs((v-r.player.velocity[0])*W-e*hit)<1e-6);
}
