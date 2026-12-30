// F1 is an optional paired adapter. H1 still selects the shared team mode,
// off-ball movement, stamina use and role order on every decision.
import { createPredictor, encode, decodeMovement } from '../h1/runtime_actor.mjs';
import { H1_SHA, teamInput } from '../hard/policy.mjs';
import { observe } from '../hard/vision.mjs';
import { readScene, localLogits, clip, mirror, styleInput, supportInput, directions } from './style.mjs';
import { proposals, VALUE_INPUTS, WALL_INPUTS, wallInput } from './options.mjs';

export const SCHEMA = 'h1-freestyle-1';
const counts = {motion:[111,64,48,10], value:[VALUE_INPUTS,64,40,12],
  support:[144,64,48,9], wall:[WALL_INPUTS,64,40,9], defense:[123,96,64,11]};
const unit = x => Math.max(0, Math.min(1,x));
const sig = x => x>=0 ? 1/(1+Math.exp(-x)) : Math.exp(x)/(1+Math.exp(x));

export function network(params, kind) {
  const shape = counts[kind];
  if (!shape || !Array.isArray(params) || params.length !== shape.length-1)
    throw Error('Unsupported F1 layers: '+kind);
  const layers = params.map(({weight,bias}, j) => {
    const n = shape[j], m = shape[j+1];
    if (!Array.isArray(weight) || !Array.isArray(bias) ||
        weight.length !== n*m || bias.length !== m ||
        !bias.every(Number.isFinite) || !weight.every(Number.isFinite)) throw Error('Bad F1 tensor');
    const w=Float32Array.from(weight), b=Float32Array.from(bias);
    if (!w.every(Number.isFinite) || !b.every(Number.isFinite)) throw Error('Bad F1 range');
    return {w,b,n,y:new Float32Array(m)};
  });
  return x => {
    if (x.length !== shape[0]) throw Error('F1 feature shape');
    for (let l=0; l<layers.length; l++) {
      const {w,b,n,y}=layers[l];
      let offset=0;
      for (let i=0; i<b.length; i++) {
        let v=b[i];
        for (let j=0; j<n; j++) v+=w[offset++]*x[j];
        y[i] = l===layers.length-1 ? v : Math.tanh(v);
      }
      x=y;
    }
    return x;
  };
}

function check(weights, model, decoder) {
  if (weights?.schema !== SCHEMA || weights.base !== H1_SHA || model.experiment !== 'H1' ||
      decoder.quickThreshold !== .475 || decoder.sprintThreshold !== .5 ||
      decoder.moveThreshold !== null) throw Error('Incompatible F1 model');
  const cfg = weights.config;
  if (!Array.isArray(cfg?.effects) || cfg.effects.length !== 12 ||
      !cfg.effects.every(v => Number.isFinite(v) && Math.abs(v) <= 12) ||
      !['style','intent','urgency','cost','memory','temperature','anchor','crowd'].every(k =>
        Number.isFinite(cfg[k]) && Math.abs(cfg[k]) <= 20) ||
      cfg.temperature <= 0 || !['anchor','crowd','pin','offBall'].every(k => cfg[k]==null ||
        (Number.isFinite(cfg[k]) && cfg[k]>=0 && cfg[k]<=1)) ||
      (cfg.defTemp!=null && (!Number.isFinite(cfg.defTemp) || cfg.defTemp<=0.1 || cfg.defTemp>2)) ||
      !['support','wall','guide','opening','escape','defense','defSprint'].every(k => cfg[k]==null ||
        (Number.isFinite(cfg[k]) && cfg[k]>=0 && cfg[k]<=12)) ||
      !Number.isInteger(cfg.interval) ||
      cfg.interval < 1 || cfg.interval > 12) throw Error('Invalid F1 decoder');
  return cfg;
}

export function createFreestyle(model, decoder, weights) {
  const cfg = check(weights,model,decoder);
  const motion = network(weights.motion,'motion');
  const value = network(weights.value,'value');
  const support = cfg.support ? network(weights.support,'support') : null;
  const wall = cfg.wall ? network(weights.wall,'wall') : null;
  const defense = cfg.defense && weights.defense ? network(weights.defense,'defense') : null;
  const base = createPredictor(model);
  const threshold = Math.log(decoder.quickThreshold/(1-decoder.quickThreshold));

  function evaluate(scene, i, logits, sprint, previous, cooldown) {
    const p = scene.own[i];
    const habit = motion(styleInput(scene,i,logits));
    const choices = proposals(scene,i,sprint);
    const now = new Float64Array(9).fill(-Infinity);
    const wait = new Float64Array(9).fill(-Infinity);
    const move = new Float64Array(9);
    const delays = new Int8Array(9);
    const recoveries = [];
    const runner = scene.opp[0];
    const closing = (runner.dx*runner.ux+runner.dy*runner.uy)/Math.max(1,runner.d);
    const window = unit((p.near-3)/10) * (.58+.42*unit((closing-10)/125));
    const releaseBias = cfg.urgency*clip(logits[10]-threshold+cfg.style*habit[9], 2.5);
    const b = scene.ball;
    const wallZone = unit((b.x+280)/240);
    const safeWall = Math.max(wallZone, unit((runner.d-95)/45)*unit((b.x+760)/120));
    for (const plan of choices) {
      if (plan.release && plan.delay < cooldown) continue;
      const effects = value(plan.input);
      let score=0;
      for (let j=0; j<effects.length; j++) {
        let weightJ = cfg.effects[j];
        if (j === 9) weightJ *= .3 + .7*safeWall;
        score += weightJ*clip(j ? Math.max(effects[j],0) : effects[j], 1.6);
      }
      const d = plan.move;
      if (wall && plan.rail) {
        const steep = plan.rail.ky > 250 && plan.rail.kx > -210;
        const okRail = plan.rail.corner || steep || plan.rail.kx > 10;
        const zone = plan.rail.corner ? 1 : safeWall;
        if (okRail && zone > 0) {
          const steering=wall(wallInput(plan));
          const peak=Math.max(...steering);
          const access=unit((peak-.12)/.65)*unit((runner.d-58)/45)*zone;
          score+=cfg.wall*access*(1-.05*plan.delay);
          if (access>.1 && plan.delay===0) {
            recoveries[d]={age:0, access, steering:steering.slice(), peak, corner:!!plan.rail.corner};
          }
        }
      }
      // An already open lane or shot becomes more valuable as the defender closes.
      // A predicted backward flight or blocked release cancels this bonus.
      if (cfg.opening && plan.delay===0) {
        const clear=unit((effects[5]+2*effects[6]+1.4*Math.max(effects[11],0)-.09)/.47);
        const safe=unit(1-2*effects[1]-1.5*effects[3]-2*effects[10]);
        score+=cfg.opening*clear*safe*window;
      }
      score -= cfg.cost*plan.delay;
      if (previous && previous.move===d && previous.delay>0 && plan.release &&
          Math.abs(plan.delay-previous.delay+1)<=1) score+=cfg.memory;
      if (plan.delay===0) now[d]=score+releaseBias;
      else if (score>wait[d]) {
        wait[d]=score;
        delays[d]=plan.release ? plan.delay : -1;
      }
    }
    const best = Math.max(...now,...wait);
    const quality = Math.max(...wait);
    // The local rollout assumes free travel. Reduce its influence where
    // that assumption fails, especially tight jams in corners. In open corners
    // keep F1 active so corner wall escapes and cutbacks remain available.
    const corner = Math.max(0,clip((Math.abs(b.x)-595)/144))*Math.max(0,clip((b.y-200)/110));
    const crowded = Math.max(0,clip((100-scene.opp[0].d)/42));
    const cornerPress = Math.max(crowded, scene.confined);
    const trust = (1-cfg.anchor*corner*cornerPress)*(1-cfg.crowd*crowded)*(1-(cfg.pin??0)*scene.confined);
    const weight = Math.max(0,clip((135-p.d)/48))*trust;
    // Continue a planned steep wall lift or corner end-wall return while in reach.
    let follow=previous?.follow;
    if (follow && (follow.age>=10 || (!follow.corner && b.y<85) || runner.d<64 || p.d>165 ||
        (!follow.corner && follow.age>=3 && b.vy>110))) follow=null;
    // Two players pressing on opposite sides of a stationary ball can sustain
    // an open-field pin. Never push into a wall/corner or orbit away from it.
    const nearWall=b.y>310 || Math.abs(b.x)>685;
    const jam=nearWall ? 0 : (cfg.escape??0)*scene.confined*unit((90-runner.d)/26)*unit((91-p.d)/27);
    const aimX=clip((740-b.x)/185), aimY=-unit((b.y-80)/125);
    const angle=Math.max(.5,Math.hypot(aimX,aimY));
    const rx=clip(b.x-48*aimX/angle, 745)-p.x;
    const ry=clip(b.y-48*aimY/angle, 345)-p.y;
    const offset=Math.max(24,Math.hypot(rx,ry));
    for (let j=0; j<9; j++) {
      const local = cfg.style*habit[j]+cfg.intent*(Math.max(now[j],wait[j])-best);
      move[j] = logits[j]/decoder.temperature+weight*local;
      if (jam) move[j]+=jam*(directions[j][0]*rx+directions[j][1]*ry)/offset;
      if (follow) {
        const bonus=(cfg.guide??0)*follow.access*unit(1-follow.age/10)*unit((runner.d-66)/40);
        move[j]+=bonus*clip((follow.steering[j]-follow.peak)/.52);
      }
    }
    return {move,now,wait,quality,delays,trust,recoveries,follow};
  }

  return {start(human=false, rlHook=null) {
    let last = [];
    const remaining = [0,0,0];
    const age = [20,20,20];
    const defW = cfg.defense ?? 0;
    const defSprintW = cfg.defSprint ?? defW;
    const defTempBase = cfg.defTemp ?? decoder.temperature;
    const offBallMin = cfg.offBall ?? 0;
    return (history,side,random,{validCount=21,extra,stationaryStart=false}) => {
      const x = encode(history,side,validCount,extra);
      const {modeLogits,effective,order} = base.raw(x);
      const rawScene = defense || rlHook ? observe(history[20],history[19],history[18],extra,side) : null;
      const scene = readScene(history,side,extra,validCount);
      const thaw = decoder.thawUntouchedKickoff && stationaryStart ? decoder.thawTemperature : 0;
      const mode = decodeMovement(modeLogits,Math.max(decoder.modeTemperature,thaw),null,false,random);
      const out = new Uint8Array(9), next = [];
      const owner = scene.own[order[0]];
      const possession = Math.max(0,clip((117-owner.d)/48))*Math.max(0,clip((scene.opp[0].d-owner.d+6)/48));
      const defMode = 1 - possession;
      const defMoveScale = defW * defMode;
      const sprintScale = defSprintW * Math.max(defMode, .35);
      const moveTemp = Math.max(defTempBase, thaw);
      for (const i of order) {
        const j=3*i, off=(3*mode+i)*11;
        const p=scene.own[i];
        const raw=effective.subarray(off,off+11);
        const isOffBall = i !== order[0] && !p.eligible;
        const pDefScale = isOffBall && offBallMin > 0 ? defW * Math.max(defMode, offBallMin) : defMoveScale;
        let eff = raw;
        let dIn = null;
        let defCorr = null;
        if (defense || rlHook) {
          dIn = teamInput(rawScene,history,side,i,age[i],raw,threshold);
          if (defense && (pDefScale>0 || sprintScale>0)) {
            defCorr = defense(dIn);
            eff = raw.slice();
            if (pDefScale>0) {
              for (let k=0; k<9; k++) eff[k] += pDefScale * defCorr[k];
              eff[10] += pDefScale * defCorr[10];
            }
            if (sprintScale>0) eff[9] += sprintScale * defCorr[9];
          }
        }
        const sprint = rlHook && !(i===0 && human) && sprintScale>0
          ? +(random() < sig(eff[9] / .7))
          : +(eff[9] >= 0);
        out[j+1] = sprint;
        if (support && possession && order[0]!==i && !p.eligible && p.d<660 && !(i===0 && human)) {
          const prior = localLogits(eff,scene.flip);
          const delta = support(supportInput(scene,i,order[0],prior));
          const gain = cfg.support*possession*Math.min(1,(660-p.d)/180);
          const scores = prior.slice(0,9);
          for (let k=0;k<9;k++) scores[k] += gain*decoder.temperature*delta[k];
          const tBase = Math.max(defTempBase, thaw);
          const tUse = rlHook && pDefScale>.05 ? Math.max(tBase, tBase + .05) : tBase;
          const d = decodeMovement(scores,tUse,null,false,random);
          out[j] = scene.flip ? mirror[d] : d;
          if (rlHook) {
            const baseMove = new Float32Array(9);
            for (let k=0; k<9; k++) {
              const dk = scene.flip ? mirror[k] : k;
              baseMove[k] = raw[k] + gain*decoder.temperature*delta[dk];
            }
            rlHook({i, dIn, baseMove, rawSprint:raw[9], rawKick:raw[10], defMode:pDefScale,
              sprintScale, move:out[j], sprint, kick:0, moveMask:+(pDefScale>.05),
              sprintMask:+(sprintScale>0), kickMask:0, temp:tUse});
          }
          continue;
        }
        if ((i===0 && human) || (order[0]!==i && !p.eligible) || p.d>=135) {
          const tUse = rlHook && !(i===0 && human) && pDefScale>.05 ? Math.max(moveTemp, defTempBase + .05) : moveTemp;
          out[j]=decodeMovement(eff.subarray(0,9),tUse,null,false,random);
          const canKick = p.eligible && !remaining[i];
          out[j+2] = canKick
            ? (rlHook && !(i===0 && human) && pDefScale>.05
                ? +(random() < sig((eff[10]-threshold) / .7))
                : +(eff[10]>=threshold))
            : 0;
          if (rlHook && !(i===0 && human)) {
            const baseMove = Float32Array.from(raw.subarray(0,9));
            rlHook({i, dIn, baseMove, rawSprint:raw[9], rawKick:raw[10], defMode:pDefScale,
              sprintScale, move:out[j], sprint, kick:out[j+2], moveMask:+(pDefScale>.05),
              sprintMask:+(sprintScale>0), kickMask:+(canKick && pDefScale>.05), temp:tUse});
          }
          continue;
        }
        const logits = localLogits(eff,scene.flip);
        const prev = validCount>1 && last[i]?.flip===scene.flip ? last[i] : null;
        const {move,now,wait,quality,delays,trust,recoveries,follow}=
          evaluate(scene,i,logits,!!sprint,prev,remaining[i]);
        const d=decodeMovement(move,cfg.temperature,null,false,random);
        out[j]=scene.flip ? mirror[d] : d;
        const local = now[d]-.62*wait[d]-.38*quality;
        const pinKick = scene.confined>.5 && scene.opp[0].d<86 ? .45*(scene.confined-.5)/.5 : 0;
        out[j+2]=+(p.eligible && !remaining[i] && Number.isFinite(local) &&
          trust*local+(1-trust)*(.65*(logits[10]-threshold)+pinKick)>=0);
        next[i]={move:d, delay:out[j+2] ? 0 : delays[d], flip:scene.flip,
          follow:out[j+2] ? recoveries[d] : follow && {...follow,age:follow.age+1}};
        if (rlHook) {
          const baseMove = new Float32Array(9);
          for (let k=0; k<9; k++) {
            const dk = scene.flip ? mirror[k] : k;
            baseMove[k] = move[dk] * decoder.temperature - (defCorr ? defMoveScale * defCorr[k] : 0);
          }
          rlHook({i, dIn, baseMove, rawSprint:raw[9], rawKick:raw[10], defMode:defMoveScale,
            sprintScale, move:out[j], sprint, kick:out[j+2], moveMask:+(defMoveScale>.05),
            sprintMask:+(sprintScale>0), kickMask:0, temp:decoder.temperature*cfg.temperature});
        }
      }
      for (let i=0; i<3; i++) {
        const kicked = out[3*i+2] && !(human && i===0);
        remaining[i] = kicked ? cfg.interval-1 : Math.max(0,remaining[i]-1);
        age[i] = kicked ? 1 : Math.min(20, age[i]+1);
      }
      last=next;
      return out;
    };
  }};
}
