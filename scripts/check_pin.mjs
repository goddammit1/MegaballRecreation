import assert from 'node:assert/strict';
import {physics as P} from '../prototype/js/arena.js';
import {FIELD, GOAL_TOP, GOAL_BOTTOM} from '../prototype/js/config.js';

const W = FIELD.width;
const extents = [1, FIELD.height/W];
const goal = {top:GOAL_TOP/W + P.BALL_RADIUS, bottom:GOAL_BOTTOM/W - P.BALL_RADIUS};
const separation = P.PLAYER_RADIUS + P.BALL_RADIUS;
let trials = 0, drift = 0, falseBounces = 0;
for (const axis of [0,1]) for (const sign of [-1,1]) {
  const edge = sign < 0 ? P.INSET : extents[axis]-P.INSET;
  const start = () => {
    const position = [.5,.10];
    position[axis] = edge;
    return {ball:{position, velocity:[0,0], goal}, extents, rebounds:0};
  };
  for (const speed of [.108,.154]) for (const sides of [[0],[-1,1],[1,-1]]) {
    const state = start();
    const bodies = sides.map(side => {
      const position = state.ball.position.slice();
      position[axis] -= sign * separation * (side ? .6 : 1);
      position[1-axis] += side * .8 * separation;
      return {id:String(side),position,velocity:[0,0],inset:0};
    });
    for (let t=0;t<360;t++) {
      if (t<300) for (const body of bodies) {
        const d = body.position.map((v,j)=>state.ball.position[j]-v);
        body.velocity = d.map(v=>speed*v/Math.hypot(...d));
        body.position = body.position.map((v,j)=>v+P.DT*body.velocity[j]);
      }
      P.stepArena(state,t<300 ? bodies : [],0);
      drift = Math.max(drift, W*Math.abs(state.ball.position[axis]-edge));
      assert.ok(!state.concedingTeam);
    }
    falseBounces += state.rebounds;
    trials++;
  }
  // Control: a real incoming ball must register one impact and leave the wall.
  const real = start();
  real.ball.position[axis] -= sign * .002;
  real.ball.velocity[axis] = sign * .33;
  for (let i=0;i<10;i++) P.stepArena(real,[],0);
  assert.equal(real.rebounds,1);
  assert.ok(real.ball.velocity[axis]*sign<0);
}
console.log({trials,drift,falseBounces});
assert.equal(falseBounces,0);
assert.ok(drift < .01);
