import assert from 'node:assert/strict';
import { physics as P, DT, goal, createGoal, createArena } from '../prototype/js/arena.js';
import { FIELD, GOAL_TOP, GOAL_BOTTOM, PLAYER_RADIUS, PLAYER_MOVEMENT } from '../prototype/js/config.js';
import { createMatch } from '../prototype/js/match.js';
import { GameRenderer } from '../prototype/js/renderer.js';
import { displayBall } from '../prototype/js/gameplay.js';

const W = FIELD.width;
const extents = [1, FIELD.height/W];
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-8, a+' vs '+b);
near(goal.endInset * P.REFERENCE,19);
near(goal.endBounce,0.76);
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
      near(s.ball.velocity[0],-sign*v*goal.endBounce*Math.exp(-P.DAMPING*.1));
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
  // Check the whole banner: real elastic net rebounds, live player motion, and smooth camera tracking.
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
    assert.equal(m.score.blue+m.score.red,1);
    const {x,y,vx,vy} = incoming;
    const camera = Object.assign(Object.create(GameRenderer.prototype), {panX: sign*40, panY: 15});
    const back = edge*W+sign*goal.netDepth*W;
    const side = Math.sqrt(goal.clearance**2-goal.offset**2);
    const limitY = W*(vy>0 ? goal.bottom-side : goal.top+side);
    const contact = Math.min((back-x)/vx,vy ? (limitY-y)/vy : Infinity);
    assert.ok(contact>0);
    // Verify the goal tick itself already enters the net seamlessly and rebounds if contact < DT.
    let bounced = false;
    let prevCamX = camera.panX;
    for (let t=1;m.phase==='goal';t++) {
      if (Math.sign(ball.vx) === -sign) bounced = true;
      const shown = displayBall(incoming,m,DT,P.DAMPING);
      assert.ok(Number.isFinite(shown.x) && Number.isFinite(shown.y));
      camera.updateCamera({players:m.arena.players,ball:shown},DT,m.phase);
      if (t === 1) assert.notEqual(camera.panX, prevCamX);
      assert.equal(m.score.blue+m.score.red,1);
      m.step({x: -sign, y: 0, shift: true});
    }
    assert.ok(bounced, 'Fast shot should rebound off elastic net instead of freezing dead');
    assert.ok(p.vx !== 0, 'Player should remain live during goal banner');
  }
  // Verify dribbling/pushing the ball across the goal line does not zero vx on the goal line.
  {
    const m = createMatch('solo', true);
    while (m.phase !== 'playing') m.step();
    const { ball, players: [p] } = m.arena;
    // Two gentle pushes from center get the ball near the goal line, then dribble it across.
    for (let k = 0; k < 2; k++) {
      p.x = ball.x - sign * 52;
      p.y = FIELD.height * 0.5;
      m.step({ action: 'quick' });
      for (let t = 0; t < 45; t++) m.step();
    }
    p.x = ball.x - sign * (P.PLAYER_RADIUS * W + P.BALL_RADIUS * W + 2);
    p.y = FIELD.height * 0.5;
    p.vx = sign * 0.108;
    p.vy = 0;
    for (let i = 0; i < 120 && m.phase === 'playing'; i++) {
      m.step({ x: sign, y: 0 });
    }
    assert.equal(m.phase, 'goal');
    assert.ok(Math.sign(ball.vx) === sign && Math.abs(ball.vx) > 20,
      'Dribbled ball must keep inward velocity past goal line: vx=' + ball.vx);
  }
  // Verify alternate contact preset (m8_e25) goal clearance and dribble entry also pass.
  const oldGoal = createGoal(9.8);
  assert.ok(oldGoal.clearance < goal.clearance);
  const oldMatch = createMatch('solo', true, 120, Math.random, { contact: 'm8_e25' });
  while (oldMatch.phase !== 'playing') oldMatch.step();
  const op = oldMatch.arena.players[0];
  for (let k = 0; k < 2; k++) {
    op.x = oldMatch.arena.ball.x - sign * 52;
    op.y = FIELD.height * 0.5;
    oldMatch.step({ action: 'quick' });
    for (let t = 0; t < 45; t++) oldMatch.step();
  }
  op.x = oldMatch.arena.ball.x - sign * (P.PLAYER_RADIUS * W + 9.8 * W / P.REFERENCE + 2);
  op.y = FIELD.height * 0.5;
  op.vx = sign * 0.108;
  for (let i = 0; i < 120 && oldMatch.phase === 'playing'; i++) oldMatch.step({ x: sign, y: 0 });
  assert.equal(oldMatch.phase, 'goal');

  // Verify players can run into the goal up to the back net, stay inside side nets, exit smoothly,
  // and remain blocked by the end wall outside the goal mouth.
  {
    const makeP = (team, x, y) => ({
      team, name: team, presetId: 'kerzhakov', x, y, r: PLAYER_RADIUS, vx: 0, vy: 0,
      sprintTrail: [], facingX: sign, facingY: 0,
      runSpeed: PLAYER_MOVEMENT.runSpeed, sprintSpeed: PLAYER_MOVEMENT.sprintSpeed
    });
    const backLimit = edge * W + sign * goal.playerNetDepth * W;
    const minGoalY = GOAL_TOP + goal.playerSideInset * W;
    const maxGoalY = GOAL_BOTTOM - goal.playerSideInset * W;

    // 1) Run straight into goal mouth up to the back net.
    const aEnter = createArena([makeP('blue', edge * W - sign * 30, FIELD.height * 0.5)]);
    const pEnter = aEnter.players[0];
    for (let t = 0; t < 60; t++) aEnter.step({ x: sign, y: 0, shift: true });
    near(pEnter.x, backLimit);
    assert.ok(sign * (pEnter.x - edge * W) > 60, 'Player must enter deep inside goal: x=' + pEnter.x);

    // 2) Inside goal, running up/down stops at side nets without ejecting X to the goal line.
    for (const dirY of [-1, 1]) {
      pEnter.x = edge * W + sign * 50;
      pEnter.y = FIELD.height * 0.5;
      pEnter.vx = 0;
      pEnter.vy = 0;
      for (let t = 0; t < 90; t++) aEnter.step({ x: 0, y: dirY, shift: true });
      near(pEnter.y, dirY < 0 ? minGoalY : maxGoalY);
      assert.ok(sign * (pEnter.x - edge * W) >= 49, 'Side net must not teleport player out of goal');
      // 3) Hug side net while running back onto the field — must exit smoothly past the post.
      for (let t = 0; t < 40; t++) aEnter.step({ x: -sign, y: dirY * 0.25 });
      assert.ok(pEnter.x > 5 && pEnter.x < W - 5, 'Player hugging side net must exit cleanly: x=' + pEnter.x);
    }

    // 4) Outside the goal mouth, endline remains solid at x = 0 / W.
    for (const outY of [100, FIELD.height - 100]) {
      const aWall = createArena([makeP('blue', edge * W - sign * 20, outY)]);
      for (let t = 0; t < 40; t++) aWall.step({ x: sign, y: 0, shift: true });
      near(aWall.players[0].x, edge * W);
    }

    // 5) Two players colliding inside the goal stay inside the net and respect post clearance.
    const aPair = createArena([
      makeP('blue', edge * W + sign * 40, FIELD.height * 0.5 - 30),
      makeP('red', edge * W + sign * 40, FIELD.height * 0.5 + 30)
    ]);
    for (let t = 0; t < 40; t++) aPair.step([{ x: sign, y: 1 }, { x: sign, y: -1 }]);
    for (const p of aPair.players) {
      assert.ok(sign * (p.x - edge * W) > 10, 'Colliding player stayed in goal: x=' + p.x);
      assert.ok(sign * (p.x - backLimit) <= 1e-6, 'Player stayed within back net: x=' + p.x);
      assert.ok(p.y >= minGoalY - 1e-6 && p.y <= maxGoalY + 1e-6, 'Player stayed within side nets: y=' + p.y);
      for (const cy of [GOAL_TOP, GOAL_BOTTOM]) {
        const dPost = Math.hypot(p.x - (edge * W + sign * FIELD.postOffset), p.y - cy);
        assert.ok(dPost >= PLAYER_RADIUS + FIELD.postRadius - 1e-5, 'Post clearance violated: ' + dPost);
      }
    }
  }
}
console.log(checked,'angled shots, 14 full goal sequences, dribble goals, player goal entries and post contacts passed');
