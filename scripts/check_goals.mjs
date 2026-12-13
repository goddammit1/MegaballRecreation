import assert from 'node:assert/strict';
import { physics as P, DT, goal } from '../prototype/js/arena.js';
import { FIELD, BALL_RADIUS } from '../prototype/js/config.js';
import { createMatch } from '../prototype/js/match.js';
import { GameRenderer } from '../prototype/js/renderer.js';
import { displayBall } from '../prototype/js/gameplay.js';

const W = FIELD.width;
const extents = [1, FIELD.height/W];
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-8, a+' vs '+b);
near(goal.endInset * P.REFERENCE,19);
near(P.INSET * P.REFERENCE,22.6);
let checked = 0;
for (const sign of [-1,1]) {
  const edge = sign < 0 ? 0 : 1;
  const cx = edge + sign*goal.offset;
  for (const cy of [goal.top, goal.bottom]) {
    const inward = cy===goal.top ? 1 : -1;
    const dist = b => Math.hypot(b.position[0]-cx,b.position[1]-cy);
    const shot = (offset, vx, vy) => ({
      ball:{position:[edge-sign*46/W,cy+inward*offset/W],velocity:[sign*vx,inward*vy],goal},
      extents, rebounds:0
    });
    // A shot through the centre must bounce even when an entire post fits in one step.
    for (const v of [.42,1,4]) {
      const s = shot(0,v,0);
      P.advanceBall(s,.1,extents);
      assert.equal(s.concedingTeam,undefined);
      assert.equal(s.rebounds,1);
      near(s.ball.velocity[0],-sign*v*.68*Math.exp(-P.DAMPING*.1));
    }
    const clean = shot(24,.5,0);
    P.advanceBall(clean,.1,extents);
    assert.equal(clean.concedingTeam,sign>0?'red':'blue');
    assert.equal(clean.rebounds,0);
    // Compare one long prediction with 12 game ticks, including oblique rebounds.
    for (let offset=-30;offset<=55;offset++) for(let j=-12;j<=12;j++) {
      const s = shot(offset,.46,j*.038);
      const full = structuredClone(s);
      P.advanceBall(full,12*DT,extents);
      for (let t=0;t<12 && !s.concedingTeam;t++) {
        P.advanceBall(s,DT,extents);
        assert.ok(dist(s.ball)>=goal.clearance-1e-9);
      }
      assert.equal(s.concedingTeam,full.concedingTeam);
      assert.equal(s.rebounds,full.rebounds);
      for (const k of [0,1]) {
        near(s.ball.position[k],full.ball.position[k]);
        near(s.ball.velocity[k],full.ball.velocity[k]);
      }
      checked++;
    }
    const pinned = shot(0,0,0);
    pinned.ball.position[0]=edge-sign*20/W;
    const player = {id:'p',position:[edge-sign*50/W,cy],velocity:[sign*.1,0],inset:0};
    pinned.contact = {restitution:0};
    P.solveContacts(pinned,[player]);
    assert.ok(dist(pinned.ball)>=goal.clearance-1e-9);
    player.position=[edge,cy];
    P.solveContacts(pinned,[player],false);
    assert.ok(dist(player)>=P.PLAYER_RADIUS+goal.postRadius-1e-9);
  }
  // Check the whole banner, including the first contact with either net face.
  for (const dy of [0, 5, -5, 8.5, -8.5, 8.9, -8.9]) {
    const m = createMatch('solo',true);
    while (m.phase!=='playing') m.step();
    const {ball,players:[p]} = m.arena;
    for (let i=0;i<3;i++) {
      p.x=ball.x+ball.vx*DT-sign*54;
      p.y=ball.y+ball.vy*DT-dy;
      m.step({action:'quick'});
    }
    let incoming;
    for (let i=0;i<180 && m.phase==='playing';i++) {
      incoming = {...ball};
      m.step();
    }
    assert.equal(m.phase,'goal');
    const {x,y,vx,vy} = incoming;
    const camera = Object.assign(Object.create(GameRenderer.prototype), {panX: sign*40, panY: 15});
    const screenX = x-camera.panX, screenY = y-camera.panY;
    const back = edge*W+sign*(FIELD.postOffset+FIELD.goalDepth-BALL_RADIUS);
    const side = Math.sqrt(goal.clearance**2-goal.offset**2);
    const limitY = W*(vy>0 ? goal.bottom-side : goal.top+side);
    const contact = Math.min((back-x)/vx,vy ? (limitY-y)/vy : Infinity);
    assert.ok(contact>0);
    for (let t=1;m.phase==='goal';t++) {
      const travel = -Math.expm1(-P.DAMPING*DT*t)/P.DAMPING;
      const path = Math.min(contact,travel);
      near(ball.x,x+vx*path);
      near(ball.y,y+vy*path);
      const shown = displayBall(incoming,m,DT,P.DAMPING);
      camera.updateCamera({players:m.arena.players,ball:shown},DT,m.phase);
      near(shown.x-camera.panX,screenX+vx*path);
      near(shown.y-camera.panY,screenY+vy*path);
      near(ball.speed,travel>=contact ? 0 : Math.hypot(vx,vy)*Math.exp(-P.DAMPING*DT*t));
      assert.equal(m.score.blue+m.score.red,1);
      m.step();
    }
    near(ball.vx,0);
    near(ball.vy,0);
  }
}
console.log(checked,'angled shots, 14 full goal sequences and post contacts passed');
