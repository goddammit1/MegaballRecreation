// A short counterfactual window from visible positions. No access to the
// arena, opponents' keys, true velocities, future observations or score.
// The value head learns the errors of this small, deliberately approximate
// projection against rollouts in the 60 Hz match contact solver.
import { FIELD, PLAYER_MOVEMENT } from '../config.js';
import { QUICK_KICK, MATCH_CONTACT, CARRY, SPRINT_MULTIPLIER } from '../gameplay.js';
import { clip, directions } from './style.mjs';

const WIDTH = FIELD.width, MID = WIDTH/2, RAIL = FIELD.height/2-22.6;
const IMPULSE = QUICK_KICK*WIDTH;
const R = 47.5;
const DT = 1/60, DRAG = Math.exp(-1.33*DT), STEP = (1-DRAG)/1.33;
const times = [.05, .1, .16, .23, .32, .43, .56, .71];
const reach = times.map(t => -Math.expm1(-1.33*t)/1.33);
const sq = (x,y) => x*x+y*y;
const length = (x,y) => Math.sqrt(sq(x,y));
const positive = x => Math.max(0, Math.min(1,x));

function choice(scene, i, move, sprint, delay, release, state) {
  const {ball:b, own, opp} = scene, p = own[i];
  const {x,y,vx,vy,px,py,ux,uy,minOpp,minMate,closest,wall} = state;
  const time = delay*.05;
  const dx = x-px, dy = y-py, gap = Math.max(1,length(dx,dy));
  const nx = dx/gap, ny = dy/gap;
  const kx = vx+(release ? IMPULSE*nx : 0), ky = vy+(release ? IMPULSE*ny : 0);
  const speed = length(kx,ky);
  const [mx,my] = directions[move];
  const out = [
    +release, time/.4, mx, my, +sprint, b.x/MID, b.y/405,
    b.vx/460, b.vy/460, (b.vx-b.ux)/200, (b.vy-b.uy)/200,
    p.dx/80, p.dy/80, (p.d-53)/35, p.vx/210, p.vy/210,
    p.stamina, p.eligible, clip(p.near/10), (opp[0].d-65)/145,
    (minOpp-65)/80, (minMate-65)/80, (closest-52)/24, wall,
    (x-b.x)/65, (y-b.y)/65, (gap-53)/16, nx, ny,
    ux/210, uy/210, vx/410, vy/410, kx/650, ky/650, speed/730,
    nx*p.dx/60+ny*p.dy/60, (RAIL-Math.abs(y))/90, (MID-Math.abs(x))/115
  ];
  let closeOpp = 500, closeMate = 500, closeSelf = 500;
  let earlyOpp = 500, earlyMate = 500, rear = 0, bestLead = 0, support = 0;
  let bend = 0, net = 0, retreat = 0, endX = x, endY = y;
  let missOpp = 500, missMate = 500;
  const groups = [own, opp];
  for (let j=0; j<times.length; j++) {
    const t = times[j], tau = time+t;
    let bx = x+reach[j]*kx, by = y+reach[j]*ky;
    if (Math.abs(by) > RAIL) {
      const along = (Math.abs(by)-RAIL)/Math.max(1, Math.abs(ky));
      bx -= .02*kx*along;
      by = Math.sign(by)*(RAIL-.77*(Math.abs(by)-RAIL));
      bend = 1;
    }
    if (Math.abs(bx) > MID-19) {
      const cross = y+ky*(Math.sign(bx)*MID-x)/(kx || 1);
      if (Math.abs(cross) < 144 && !bend) {
        net = Math.sign(bx);
        bx = net*MID;
        by = cross;
      } else {
        bx = Math.sign(bx)*(MID-19-.76*(Math.abs(bx)-(MID-19)));
        retreat = 1;
      }
    }
    const coast = tau/(1+.95*tau);
    let enemy = 700, mate = 700, opening = 700, track = 0, partner = 0;
    for (let team=0; team<2; team++) {
      const group = groups[team];
      for (let l=0; l<3; l++) {
        const q = group[l];
        if (q === p) continue;
        const rx = bx-q.x, ry = by-q.y;
        const ax = rx-q.vx*coast, ay = ry-q.vy*coast;
        const d = length(ax,ay);
        if (team) {
          enemy = Math.min(enemy,d);
        } else {
          mate = Math.min(mate,d);
          if (t <= .43) {
            const cos = (q.vx*kx+q.vy*ky)/(Math.max(55,length(q.vx,q.vy))*Math.max(80,speed));
            rear = Math.max(rear,cos*positive((97-d)/50));
          }
          const r = length(rx,ry);
          const align = (q.vx*rx+q.vy*ry)/(Math.max(70,length(q.vx,q.vy))*Math.max(45,r));
          opening = Math.min(opening,r);
          const reach = positive((tau*192+92-r)/105);
          track = Math.max(track,align*reach);
          partner = Math.max(partner,reach);
        }
      }
    }
    closeOpp = Math.min(closeOpp,enemy);
    closeMate = Math.min(closeMate,mate);
    const self = length(bx-px-ux*t/(1+t),by-py-uy*t/(1+t));
    if (j >= 2) closeSelf = Math.min(closeSelf,self);
    if (j <= 3) {
      earlyOpp = closeOpp;
      earlyMate = closeMate;
    } else {
      const space = positive((enemy-62)/80)*positive((bx-b.x-20)/95);
      bestLead = Math.max(bestLead,space*track*positive((opening-53)/52));
      support = Math.max(support,space*partner);
    }
    if (j === 1 || j === 4 || j === 7) {
      out.push((bx-b.x)/200, (by-b.y)/190, (enemy-70)/112, (mate-70)/112, (self-56)/120);
    }
    if (enemy < 58 && missOpp === 500) missOpp = bx-b.x;
    if (mate < 55 && missMate === 500) missMate = bx-b.x;
    endX = bx;
    endY = by;
  }
  out.push((closeOpp-55)/78, (closeMate-55)/78, (closeSelf-55)/80,
    (earlyOpp-55)/78, (earlyMate-55)/78, rear, bestLead, support,
    bend, retreat, net, (endX-b.x)/230, (Math.abs(y)-Math.abs(endY))/125,
    missOpp/175, missMate/175);
  for (let j=0; j<out.length; j++) out[j] = clip(out[j],2);
  // Keep the unscaled launch estimate for side-wall lifts and corner end+side wall plays.
  const sideRail = release && y>230 && ky>55 && y+.28*ky>RAIL-10;
  const tauEnd = kx>120 ? Math.max(0,(MID-19-x)/kx) : 9;
  const hitEndY = y+ky*tauEnd;
  const cornerWall = release && x>480 && kx>120 && tauEnd<.32 && hitEndY>148;
  const rail = sideRail || cornerWall ?
    {x,y,kx,ky,px,py,ux,uy,corner:+cornerWall} : null;
  return {input:out, move, sprint, delay, release, rail};
}

// Can this particular player move with a side-wall lift or corner end+side
// wall rebound back into play? Same 84-dim layout covers 1-wall and 2-wall bounces.
export function wallInput(plan) {
  const {x,y,kx,ky,px,py,ux,uy,corner} = plan.rail;
  const tauY=ky>40 ? Math.max(0,(RAIL-y)/ky) : 9;
  const tauX=corner && kx>40 ? Math.max(0,(MID-19-x)/kx) : 9;
  const tau=Math.min(tauY,tauX);
  const data=plan.input.slice();
  data.push(clip(tau/.2,2),clip((x-px)/62),clip((y-py)/62));
  for (const t of [.12,.24,.4,.6]) {
    const r=-Math.expm1(-1.33*t)/1.33;
    const bx=r>=tauX ? (MID-19)-(r-tauX)*kx*.76 : x+kx*r;
    const by=r>=tauY ? RAIL-(r-tauY)*ky*.77 : y+ky*r;
    const dx=bx-px-ux*.1*(1-Math.exp(-10*t)), dy=by-py-uy*.1*(1-Math.exp(-10*t));
    data.push(clip(dx/130,2),clip(dy/130,2),clip((length(dx,dy)-60-t*194)/90,2));
  }
  return data;
}

export const WALL_INPUTS = 84;

function advance(state, mx, my, sprint) {
  const dx = state.x-state.px, dy = state.y-state.py;
  const moving = mx || my;
  const run = (sq(dx,dy) <= MATCH_CONTACT.carryRangePx**2 && mx*dx+my*dy > 0) ?
    CARRY.run : PLAYER_MOVEMENT.runSpeed;
  const speed = WIDTH*run*(sprint ? SPRINT_MULTIPLIER : 1);
  const v = length(state.ux,state.uy);
  const dot = (mx*state.ux+my*state.uy)/Math.max(1,v);
  const rate = !moving ? 10 : v < 32 ? 20 : dot < -.35 ? 5.5 : dot < .85 ? 8 : 16;
  const part = -Math.expm1(-rate*DT);
  state.px = clip(state.px+mx*speed*DT+(state.ux-mx*speed)*part/rate, MID);
  state.py = clip(state.py+my*speed*DT+(state.uy-my*speed)*part/rate, FIELD.height/2);
  state.ux += part*(mx*speed-state.ux);
  state.uy += part*(my*speed-state.uy);
  state.x += state.vx*STEP;
  state.y += state.vy*STEP;
  state.vx *= DRAG;
  state.vy *= DRAG;
  if (Math.abs(state.y) > RAIL) {
    state.y = Math.sign(state.y)*(RAIL-.77*(Math.abs(state.y)-RAIL));
    state.vy *= -.77; state.vx *= .98; state.wall = 1;
  }
  if (Math.abs(state.x)>MID-19 && Math.abs(state.y)>145) {
    state.x = Math.sign(state.x)*(MID-19-.76*(Math.abs(state.x)-MID+19));
    state.vx *= -.76; state.vy *= .98; state.wall = 1;
  }
  const ax = state.x-state.px, ay = state.y-state.py;
  const r = Math.max(1,length(ax,ay));
  state.closest = Math.min(state.closest,r);
  if (r <= R) {
    const nx = ax/r, ny = ay/r;
    const amt = Math.max(0,(state.ux-state.vx)*nx+(state.uy-state.vy)*ny)*(1+MATCH_CONTACT.restitution)
      /(1+MATCH_CONTACT.playerInverseMass);
    state.vx += nx*amt; state.vy += ny*amt;
    state.ux -= nx*amt*MATCH_CONTACT.playerInverseMass;
    state.uy -= ny*amt*MATCH_CONTACT.playerInverseMass;
    const step = (R-r)/(1+MATCH_CONTACT.playerInverseMass);
    state.x = clip(state.x+nx*step, MID);
    state.y = clip(state.y+ny*step, RAIL);
    state.px -= nx*step*MATCH_CONTACT.playerInverseMass;
    state.py -= ny*step*MATCH_CONTACT.playerInverseMass;
  }
}

export const VALUE_INPUTS = 69;
export function proposals(scene, i, useSprint) {
  const p = scene.own[i], b = scene.ball;
  const mates = scene.own.filter(q => q !== p);
  const options = [];
  for (let move=0; move<9; move++) {
    const [mx,my] = directions[move];
    const sprint = !!(move && useSprint && p.stamina > 0);
    const state = {x:b.x, y:b.y, vx:b.vx, vy:b.vy, px:p.x, py:p.y, ux:p.vx, uy:p.vy,
      closest:p.d, minOpp:scene.opp[0].d, minMate:Math.min(...mates.map(q => q.d)), wall:0};
    // Options are expressed as a heading held up to a release opportunity.
    // Replanning at 20 Hz allows a cut or a second touch after the rebound.
    let locked = p.d <= 62 && !p.eligible;
    for (let tick=0; tick<=24; tick++) {
      let can = false;
      if (tick%3 === 0) {
        const d = length(state.x-state.px, state.y-state.py);
        if (d > 62 || state.wall) locked = false;
        can = tick ? d <= 62 && !locked : !!p.eligible;
        if (tick > 0) {
          const t = tick/60;
          const coast = t/(1+.95*t);
          const gap = q => length(state.x-q.x-q.vx*coast, state.y-q.y-q.vy*coast);
          for (const q of scene.opp) state.minOpp = Math.min(state.minOpp, gap(q));
          for (const q of mates) state.minMate = Math.min(state.minMate, gap(q));
        }
        if (tick === 18) options.push(choice(scene,i,move,sprint,6,false,state));
      }
      advance(state,mx,my,sprint);
      if (can && tick !== 15 && tick !== 21 && sq(state.x-state.px,state.y-state.py) <= 62.5**2) {
        options.push(choice(scene,i,move,sprint,tick/3,true,state));
      }
    }
  }
  return options;
}
