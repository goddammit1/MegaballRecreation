import assert from 'node:assert/strict';
import { PLAYER_MOVEMENT as config } from '../prototype/js/config.js';
import { stepPlayerMovement } from '../prototype/js/player_movement.js';
import lab from '../lab/physics.js';
assert.deepEqual(lab.PLAYER_MOVEMENT, config);
const near=(x,y)=>assert.ok(Math.abs(x-y)<1e-12, [x,y].join(' vs '));
function check(custom, legacyNull = false) {
  const s=lab.makeState();
  s.player.position=[.35,.35];
  s.ball.position=[.9,.45];
  const p={x:550,y:390,vx:0,vy:0,r:35,runSpeed:config.runSpeed,sprintSpeed:config.sprintSpeed,sprintTrail:[]};
  const tick=(x,y,shift,k,normalized=true,matchRate=k)=>{
    const dir=normalized ? Math.hypot(x,y)||1 : 1;
    const goal=[x,y].map(v=>v*(shift?config.sprintSpeed:config.runSpeed)/dir);
    const predict=(velocity,rate)=>velocity.map((v,i)=>goal[i]+(v-goal[i])*Math.exp(-rate/60));
    const expected=predict([p.vx,p.vy],matchRate);
    const practice=predict(s.player.velocity,k);
    stepPlayerMovement(p,x,y,shift,1/60);
    lab.step(s,{direction:[x,y],sprint:shift});
    for (let i=0;i<2;i++) {
      near([p.vx,p.vy][i],expected[i]);
      near(s.player.velocity[i],practice[i]);
    }
  };
  tick(1,1,false,16,true,20);
  tick(1,1,true,custom?21:16,!custom);
  tick(0,0,false,custom?7:10);
  tick(0,0,false,custom?7:10);
  tick(0,1,false,custom?12:(legacyNull?16:(config.turnResponseRate??16)));
  tick(1,0,false,custom?12:(legacyNull?16:(config.turnResponseRate??16)));
  tick(1,0,false,custom?12:(legacyNull?16:(config.turnResponseRate??16)));
  tick(-1,0,false,custom?14:(legacyNull?16:(config.reverseResponseRate??16)));
  tick(0,0,true,10);
}
check(false);
const saved = { ...config };
for (const c of [lab.PLAYER_MOVEMENT, config]) Object.assign(c, { turnResponseRate: null, reverseResponseRate: null });
check(false, true);
for(const c of [lab.PLAYER_MOVEMENT,config]) Object.assign(c,{
  sprintResponseRate:21,sprintCoastDampingRate:7,turnResponseRate:12,
  reverseResponseRate:14,normalizeSprintDiagonal:false
});
check(true);
for (const c of [lab.PLAYER_MOVEMENT, config]) Object.assign(c, saved);
console.log('Prototype and lab velocity checks passed.');
