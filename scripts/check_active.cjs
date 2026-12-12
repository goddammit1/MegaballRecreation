// Isolate the kick by comparing the same tick with and without the command.
const P=require('../lab/physics.js'),assert=require('node:assert/strict');
const spec=require('../data/megaball_physics_v1.json');
const J=spec.kick_velocity_increment_field_per_s;
let n=0,maxSpeed=0;
for(const refine of [false,true]) for(const sprint of [false,true])
for(const distance of [44,47,50,59,61,63]) for(const vx of [-.13,0,.1,.2])
for(const vy of [-.12,0,.12]) for(const direction of [[0,0],[1,0],[0,1],[-1,1]]){
  const s=P.makeState();
  s.player.position=[.45,.31];
  s.ball.position=[.45+distance/P.REFERENCE,.31];
  s.ball.velocity=[vx,vy];
  const k=structuredClone(s);
  // Active kicks bypass experimental entry refinement. Use the same solver in the control.
  P.step(s,{direction,refine:false,sprint});
  P.step(k,{direction,refine,sprint,kick:true});
  assert.deepEqual(k.player,s.player);
  assert.deepEqual(k.ball.position,s.ball.position);
  const delta=s.ball.position.map((x,i)=>x-s.player.position[i]);
  const d=Math.hypot(...delta);
  const hit=d*P.REFERENCE<=spec.kick_range_center_distance_ref_px+1e-9;
  assert.equal(k.kick.hit,hit);
  for(let i=0;i<2;i++){
    const change=k.ball.velocity[i]-s.ball.velocity[i];
    assert.ok(Math.abs(change-(hit?J*delta[i]/d:0))<1e-10,JSON.stringify({J,change,delta,d,hit,refine,kick:k.kick}));
  }
  if(hit)maxSpeed=Math.max(maxSpeed,Math.hypot(...k.ball.velocity));
  n++;
}
assert.ok(maxSpeed>.5);
console.log({n,maxSpeed});

// Stabilization against a wall can rotate the line between the centers.
const wall=P.makeState();
const separation=P.PLAYER_RADIUS+P.BALL_RADIUS;
wall.ball.position=[P.WIDTH-P.INSET,.31];
wall.player.position=[
  wall.ball.position[0]-separation*Math.cos(Math.PI/6),
  wall.ball.position[1]-separation*Math.sin(Math.PI/6),
];
wall.player.velocity=[.154,0];
const wallKick=structuredClone(wall);
const push={direction:[1,0],sprint:true};
P.step(wall,push);
P.step(wallKick,{...push,kick:true});
assert.ok(wallKick.kick.hit);
const wallOffset=wall.ball.position.map((x,i)=>x-wall.player.position[i]);
const wallDistance=Math.hypot(...wallOffset);
for(let i=0;i<2;i++){
  const impulse=wallKick.ball.velocity[i]-wall.ball.velocity[i];
  assert.ok(Math.abs(impulse-J*wallOffset[i]/wallDistance)<1e-10,
    'Kick at the wall must follow the centers after stabilization');
}
