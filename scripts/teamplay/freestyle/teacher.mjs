// Labels only. The player at inference never sees a replay, a future frame,
// a server-side velocity or the output of the match solver.
import { physics, goal } from '../../../prototype/js/arena.js';
import { FIELD, PLAYER_MOVEMENT } from '../../../prototype/js/config.js';
import { MATCH_CONTACT, QUICK_KICK, SPRINT_MULTIPLIER, SPRINT_SECONDS } from '../../../prototype/js/gameplay.js';
import { stepPlayerMovement } from '../../../prototype/js/player_movement.js';
import { clip, directions } from '../../../prototype/js/freestyle/style.mjs';

const W = FIELD.width, X = W/2, Y = FIELD.height/2, dt = physics.DT;
const RUN = PLAYER_MOVEMENT.runSpeed;
const length = (x,y) => Math.sqrt(x*x+y*y);
const unit = x => Math.max(0, Math.min(1,x));

export function makeTrial(row, actor, flip) {
  const offset = actor >= 3 ? 3 : 0;
  const sx = offset ? -1 : 1, sy = flip ? -1 : 1;
  const start = [];
  for (let i=0; i<6; i++) {
    const j = 4+6*i;
    start.push({x:sx*row[j],y:sy*row[j+1],vx:sx*row[j+2],vy:sy*row[j+3],
      own:Math.abs(i-offset-1) <= 1, stamina:row[j+4], lock:row[j+5]});
  }
  return {start, actor, bx:sx*row[0], by:sy*row[1], vx:sx*row[2], vy:sy*row[3]};
}

// Score a short continuation, *not* a game result. All components can be
// inspected independently. Backward travel is charged after contact and an
// early ricochet even when the initial impulse points in the right direction.
export function outcome(z) {
  const {hit, attempted, late, vx, vy, dx, dy, before, net35, gain, speed,
    close, open, lead, back, obstacle, edge, gather, angle, danger, safe, chance,
    room, separation, controlled, distance, timeout, cross, pinned, scored,
    steepLift, cornerPlay, switchVal, resetVal} = z;
  const release = +hit;
  const goodReset = Math.min(1, Math.max(steepLift, cornerPlay, switchVal, resetVal));
  const resetRel = unit(goodReset/.48);
  const rawAdv = hit ? .76*clip(gain/195)+.24*clip(dx/95)+.75*cross : .45*clip(dx/84);
  const advance = rawAdv < 0 ? rawAdv*(1-.92*resetRel) :
    Math.max(rawAdv, .35*Math.max(switchVal, cornerPlay));
  const rawRet = hit ? unit(-vx/270)*.47 + unit((-net35-3)/68)*.83
    + unit((-gain-12)/100)*.3 : .28*unit((-dx-10)/44);
  const retreat = rawRet*(1-.92*resetRel);
  const weak = hit && !scored ? unit((422-speed)/225)*(.5+.5*unit((118-gain)/90))*(1-.65*resetRel) : 0;
  const hassle = scored ? 0 : (.95*back + .48*obstacle + .15*close);
  const exposure = (!hit && attempted ? .55 : 0)+timeout+late*(attempted ? .62 : .8)+pinned;
  const angleGain = unit((angle-.04)/.28)*unit((gain-28)/90);
  const progress = unit((before+3)/48);
  const setup = release*controlled*(.56*progress+.44*angleGain)*Math.max(unit((gain-5)/55), .75*resetRel);
  const keep = !attempted ? controlled*unit((79-distance)/22)*room*
    (.34+.37*unit((dx+4)/39)+.29*unit((separation+6)/40)) : 0;
  // Value forward banks, steep side-wall lifts into center, and corner end+side plays.
  const fwdBank = hit && edge ? unit((gain-20)/80)*Math.max(unit((dy-20)/85), gather) : 0;
  const bank = hit ? Math.max(fwdBank, steepLift, cornerPlay) : 0;
  const liability = danger + .25*(1-safe)*unit((-net35-5)/55)*(1-.7*resetRel);
  return [advance, retreat, weak, hassle, exposure, Math.max(open,cross), lead, setup, keep,
    bank, liability, chance].map(v => clip(v, 1.6));
}

export function simulateChoice(trial, option, diagnostic=false, follow=null) {
  const {start, actor, bx, by, vx, vy} = trial;
  const {move, sprint, delay, release} = option;
  const a = start[actor];
  const bodies = start.map((q,id) => ({
    id, inset:0, position:[(q.x+X)/W,(q.y+Y)/W], velocity:[q.vx/W,q.vy/W]
  }));
  const main = bodies[actor];
  const ball = {position:[(bx+X)/W,(by+Y)/W], velocity:[vx/W,vy/W], goal};
  const state = {ball, contact:{...MATCH_CONTACT, separation:47.5/W}, ballContacts:new Set(),
    extents:[1,FIELD.height/W], range:physics.RANGE, rebounds:0};
  const steering = follow != null;
  const player = {x:a.x+X, y:a.y+Y, vx:a.vx/W, vy:a.vy/W,
    runSpeed:RUN, sprintSpeed:RUN*SPRINT_MULTIPLIER, sprintTrail:[]};
  const launch = delay*3;
  let x=bx, y=by, preX=bx, preY=by, hit=false, locked=a.lock, eligible=false;
  let launchX=0, launchY=0, launchSpeed=0, wall=false, endWall=false, defEndWall=false, gather=0, near=0;
  let lowOpp=999, minGap=999, sep0=999, sep=999, dist=999, late=0, room=1;
  let gain=0, dy=0, net35=0, angle=0, close=0, open=0, lead=0, back=0, obstacle=0;
  let danger=0, chance=0, timeout=0, collision=-1, startSide=0, cross=0, scored=false;
  let steepLift=0, cornerPlay=0, switchVal=0, resetVal=0, oppHit=false, pullDir=0;
  let recover=0, sustained=0;
  const length0 = Math.max(1,length(bx-a.x,by-a.y));
  for (let j=0; j<6; j++) if (!start[j].own)
    sep0 = Math.min(sep0,length(start[j].x-x,start[j].y-y));
  // Other players continue their observed run with a decaying horizon.
  // Nearby opponents can close down. No future commands are replayed.
  for (let t=0; t<=launch+(release ? 42 : 5); t++) {
    const gap = length(x+X-player.x,y+Y-player.y);
    if (t <= launch && gap < 73) near++;
    if (t === launch) eligible = !locked && gap <= 62+1e-5;
    // At 20 Hz the first possible steering change follows three physics steps.
    // On wall lifts and corner end-wall launches, step out of the rebound path
    // at 20 Hz instead of freezing on the wall and blocking our own rebound.
    const heading = steering && t>=launch+3 ? follow :
      (!steering && pullDir && t>=launch+3 ? pullDir : move);
    const [mx,my] = directions[heading];
    const run = heading && (steering || (pullDir && t>=launch+3 && t<=launch+24) || t <= launch+8);
    const carry = gap < 48.5 && mx*(x+X-player.x)+my*(y+Y-player.y) > 0;
    stepPlayerMovement(player,run ? mx : 0,run ? my : 0,run && sprint && t*dt < a.stamina*SPRINT_SECONDS,
      dt,0,carry,false,undefined,goal);
    main.position[0]=player.x/W;
    main.position[1]=player.y/W;
    main.velocity[0]=player.vx;
    main.velocity[1]=player.vy;
    for (let j=0; j<6; j++) {
      if (j === actor) continue;
      const body=bodies[j], q=start[j];
      const rx=ball.position[0]-body.position[0], ry=ball.position[1]-body.position[1];
      const d=Math.max(1/W,length(rx,ry));
      const chase = !q.own && t>=5 && d*W < 228;
      const tvx = chase ? .124*rx/d : q.vx/W*unit(1.42-t/26);
      const tvy = chase ? .124*ry/d : q.vy/W*unit(1.42-t/26);
      body.velocity[0]+=(tvx-body.velocity[0])*.13;
      body.velocity[1]+=(tvy-body.velocity[1])*.13;
      body.position[0]+=body.velocity[0]*dt;
      body.position[1]+=body.velocity[1]*dt;
    }
    const rebounds=state.rebounds;
    physics.stepArena(state,bodies,0);
    player.x=main.position[0]*W; player.y=main.position[1]*W;
    [player.vx,player.vy]=main.velocity;
    x=ball.position[0]*W-X;
    y=ball.position[1]*W-Y;
    dist=length(x+X-player.x,y+Y-player.y);
    sep=999;
    let nearest=999;
    for (let j=0; j<6; j++) if (j!==actor) {
      const q = bodies[j];
      const r=length(q.position[0]-ball.position[0],q.position[1]-ball.position[1])*W;
      nearest=Math.min(nearest,r);
      if (!start[j].own) sep=Math.min(sep,r);
    }
    if (locked && (state.rebounds!==rebounds || dist>62 || (state.lastContact!=null &&
        state.lastContact!==actor))) locked=false;
    if (state.concedingTeam) {
      danger=+(state.concedingTeam==='blue');
      if (state.concedingTeam==='red') {
        scored=true;
        chance=collision===-1 ? 1.6 : 1.15;
      }
      gain=x-preX;
      if (t<=launch+21) net35=gain;
      if (steering) recover=0;
      break;
    }
    if (t <= launch) {
      lowOpp=Math.min(lowOpp,sep);
      minGap=Math.min(minGap,nearest);
      if (t<launch) {
        if (sep<67) late=Math.max(late,.5+.5*unit((67-sep)/15));
        else late=Math.max(late,.45*unit((93-sep)/26));
        if (state.lastContact!=null && state.lastContact!==actor) late=1;
      }
    }
    if (t === launch && release) {
      if (!eligible || dist>62.0001) break;
      physics.kickBall(state,main,QUICK_KICK);
      if (!state.kick.hit) break;
      hit=true; preX=x; preY=y;
      launchX=ball.velocity[0]*W; launchY=ball.velocity[1]*W;
      launchSpeed=length(launchX,launchY);
      angle=1-((x+X-player.x)*(bx-a.x)+(y+Y-player.y)*(by-a.y))/(length0*Math.max(1,dist));
      startSide=Math.sign(y);
      if (launchX<0 && (X+x)<-.55*launchX && Math.abs(y-launchY*(X+x)/launchX)<161) danger=1;
      if (launchX>0 && (X-x)<.55*launchX && Math.abs(y+launchY*(X-x)/launchX)<146) chance=1;
      const sideLaunch = launchY>=68 && y>=225 && launchX>=-220;
      const tauEnd = launchX>110 ? Math.max(0,(796-x)/launchX) : 9;
      const endHitY = y+launchY*tauEnd;
      const cornerLaunch = x>=480 && launchX>=110 && tauEnd<.34 && endHitY>148;
      if (!steering) {
        if (cornerLaunch) pullDir = 6;
        else if (sideLaunch && launchY>=220) pullDir = launchX<-40 ? 6 : launchX>120 ? 8 : 7;
      }
      if (steering && (danger || (!sideLaunch && !cornerLaunch))) break;
    }
    if (hit && t>launch) {
      const period=t-launch;
      if (period<=21) net35=x-preX;
      if (collision===-1) {
        gain=x-preX;
        dy=Math.abs(preY)-Math.abs(y);
        if (state.rebounds>rebounds) {
          if (period<=18 && Math.abs(y)>358 && Math.abs(preY)>225 && startSide*launchY>55) wall=true;
          if (period<=22 && preX>475 && x>774 && Math.abs(y)>142 && launchX>105) endWall=true;
          if (period<=18 && preX<-540 && Math.abs(preY)>170 && x<-774 && Math.abs(y)>155 && startSide*launchY<-70) defEndWall=true;
        }
        if (steering) {
          if (state.lastContact!=null && state.lastContact!==actor) break;
          const bounced = wall || endWall;
          if (period>=18 && !bounced) break;
          if (!bounced || period<4) continue;
          const away=382.4-Math.abs(y);
          if (endWall) {
            const outX=796-x;
            const reach=unit((80-dist)/18)*unit((sep-52)/36);
            sustained=reach>.34 && (outX>35 || away>30) ? sustained+1 : 0;
            const escPos=unit((outX-32)/135)*(.55+.45*unit((away-18)/110));
            const dbl=wall ? 1.15 : 1;
            const window=.38+.39*unit(sustained/7)+.23*unit((sep-dist)/68);
            recover=Math.max(recover,Math.min(1,reach*escPos*dbl*window));
          } else {
            if (Math.abs(x)>785 || (period>15 && gain<-150)) break;
            const reach=unit((78-dist)/18)*unit((sep-54)/35);
            sustained=reach>.34 && away>30 ? sustained+1 : 0;
            const liftPos=unit((away-45)/135)*unit((gain+125)/130);
            const fwdPos=unit((gain+10)/60)*unit((away-28)/92);
            const pos=Math.max(fwdPos,liftPos);
            const window=.38+.39*unit(sustained/7)+.23*unit((sep-dist)/68);
            recover=Math.max(recover,reach*pos*window);
          }
          continue;
        }
        if (wall && dist<76 && dy>14 && period>4) gather=Math.max(gather,unit((dy-10)/65)*unit((sep-50)/40));
        if (period<=13 && sep<86) close=Math.max(close,unit((86-sep)/32));
        const other=state.lastContact;
        if (other!=null && other!==actor) {
          collision=period;
          const q=start[other];
          if (!q.own) oppHit=true;
          const run=length(q.vx,q.vy);
          if (q.own && run>45 && period<28) {
            const align=(q.vx*launchX+q.vy*launchY)/Math.max(1,run*launchSpeed);
            const body=bodies[other];
            const facing=((body.position[0]-ball.position[0])*q.vx+(body.position[1]-ball.position[1])*q.vy)*W;
            back=unit((align-.16)/.43)*unit(facing/(run*25));
          }
          if (!q.own) {
            obstacle=unit((115-gain)/105)*unit((27-period)/17);
            if (period<22) chance*=.15;
          } else {
            obstacle=unit((115-gain)/105)*unit((27-period)/17)*back;
            if (period<12) chance*=.2;
          }
        }
        // Evaluate teammate reach, space, steep lifts, corner wall returns, switches and safe back-passes.
        if (period>=7 && !danger && !oppHit && Math.abs(y)<372 && Math.abs(x)<796) {
          const clear=unit((sep-67)/75);
          let space=999, reach=0, access=0, bestMateRem=999;
          for (let j=0;j<6;j++) {
            const q=start[j];
            const rx=x-q.x, ry=y-q.y;
            const r=length(rx,ry);
            space=Math.min(space,r);
            if (j===actor || !q.own) continue;
            const mateRem=Math.max(0, r-Math.max(0,t-6)*3.1);
            bestMateRem=Math.min(bestMateRem, mateRem);
            const gap=(q.vx*rx+q.vy*ry)/Math.max(1,Math.max(65,length(q.vx,q.vy))*r);
            const margin=unit((85+t*3.55-r)/105);
            reach=Math.max(reach,margin*unit((gap-.10)/.65));
            access=Math.max(access,margin);
          }
          // 1. Steep side-wall lift ("подъём мяча"): rises deep into center with self or teammate control.
          const away=382.4-Math.abs(y);
          if (wall && away>=72 && dy>=16 && launchX>=-210 && sep>=68 && (preX>-380 || sep>=100)) {
            const selfMeet=unit((145-dist)/80);
            const ctrl=Math.max(gather, selfMeet*unit((sep-64)/48), access*clear);
            steepLift=Math.max(steepLift,
              unit((away-55)/115)*unit((dy-12)/65)*unit((gain+135)/135)*ctrl);
          }
          // 2. Corner vertical end-wall (+ optional side-wall) play escaping the corner into open box/space.
          if (endWall && x>=440 && sep>=65) {
            const outX=796-x;
            const selfOrMate=Math.max(unit((140-dist)/75), access);
            const dbl=wall ? 1.18 : 1;
            cornerPlay=Math.max(cornerPlay, Math.min(1.15,
              unit((outX-32)/125)*unit((sep-60)/52)*selfOrMate*(.65+.35*unit((away-25)/105))*dbl));
          }
          if (defEndWall && x>-760 && sep>=75 && dy>=40) {
            const selfOrMate=Math.max(unit((135-dist)/70), access);
            cornerPlay=Math.max(cornerPlay, .85*unit((dy-35)/120)*unit((sep-70)/60)*selfOrMate);
          }
          if (period>=9 && Math.abs(y)<365 && Math.abs(x)<795) {
            const centre=unit((preX-505)/154)*unit((Math.abs(preY)-190)/100)*
              unit((dy-42)/115)*unit((x-478)/150)*unit((gain+128)/105);
            if (gain>35 || centre>0) {
              const ahead=Math.max(centre,unit((gain-35)/116));
              const into=ahead*clear*unit((space-45)/65);
              cross=Math.max(cross,centre*clear*unit((space-28)/50));
              open=Math.max(open,into*(.55+.45*access));
              lead=Math.max(lead,into*reach);
            }
            // 3. Cross-field switch ("перевод на другой фланг") to open flank/teammate.
            const lat=Math.abs(y-preY);
            const flankShift=unit((lat-130)/165);
            const mateEdge=unit((sep-bestMateRem-24)/95);
            if (flankShift>0 && gain>-220 && x>-540 && sep>=82 && access>.24) {
              const sv=flankShift*clear*access*mateEdge*unit((gain+240)/180);
              switchVal=Math.max(switchVal,sv);
            }
            // 4. Purposeful back-pass / reset under pressure, out of corner, or into a switch (not into own box).
            if (gain<=35 && gain>-380 && x>-530 && access>.34 && sep>=86) {
              const underPress=unit((190-sep0)/80)*unit((sep-sep0-10)/50);
              const cornerOut=unit((preX-400)/180)*unit((Math.abs(preY)-140)/120);
              const relief=Math.max(underPress, flankShift, cornerOut);
              const rv=unit((sep-84)/68)*mateEdge*access*relief*unit((gain+400)/220);
              resetVal=Math.max(resetVal,rv);
            }
            open=Math.max(open, .88*switchVal, .60*resetVal, .80*cornerPlay);
            lead=Math.max(lead, .58*switchVal*Math.max(reach,.52*access), .16*resetVal*Math.max(reach,.45*access));
          }
        }
      }
      if (collision>=0 && period>=Math.min(collision+9,21)) break;
    }
  }
  if (steering) return recover * unit((lowOpp-51)/30) * (1-.73*late);
  room=unit((lowOpp-60)/65)*unit((minGap-47)/34);
  const pocket = unit((Math.abs(bx)-630)/125)*unit((Math.abs(by)-237)/95);
  const pinned = pocket*unit((66-length(x-bx,y-by))/53)*(hit ? .45 : 1.04);
  room*=1-.88*pocket;
  timeout = release ? 0 : .57*unit((dist-72)/95)+.43*unit((88-sep)/41);
  const z = {hit, attempted:release, late, vx:launchX,vy:launchY,dx:x-bx,dy,
    before:preX-bx,net35,gain,speed:launchSpeed,close,open,lead,back,obstacle,
    edge:wall,gather,angle,danger,safe:unit((x+X)/265),chance,room,
    separation:sep-sep0,controlled:unit(near/11),distance:dist,timeout,cross,pinned,scored,
    steepLift,cornerPlay,switchVal,resetVal};
  const score=outcome(z);
  return diagnostic ? {z,score} : score;
}
