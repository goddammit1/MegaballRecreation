import {situational, DN, QN} from './h_geometry.mjs';
// V14: V13 external observations, optional learned geometry and rank residuals. No IDs or tactical overrides.
// Features match net.py, with explicit observed history interval validity.
const AGE=[0,2,5,10,20],HORIZ=[5,10,20,40,60],W=64,NF=23,M=3;
const clip=(x,l=4)=>Math.max(-l,Math.min(l,x)),sig=x=>x>=0?1/(1+Math.exp(-x)):Math.exp(x)/(1+Math.exp(x)),category=i=>i<3?0:i<6?1:2;
function normalizeInput(past,side,validCount){const ids=side?[3,4,5,0,1,2,6]:[0,1,2,3,4,5,6],sx=side?-1:1;
 return AGE.map((age)=>ids.map(i=>[sx*past[20-age][i][0],past[20-age][i][1]]));}
export function encode(past,side,validCount=21,extra=null){
 if(past.length!==21||validCount<1||validCount>21)throw Error('history');
 const h=normalizeInput(past,side,validCount),p=h[0],x=new Float32Array(7*NF);const ids=side?[3,4,5,0,1,2]:[0,1,2,3,4,5];if(extra&&extra.length!==6)throw Error("extras must be six global rows");
 for(let i=0;i<7;i++){
  const o=NF*i;x[o]=clip(p[i][0]/815);x[o+1]=clip(p[i][1]/405);
  for(let j=0;j<4;j++){const v=AGE[j+1]<validCount; x[o+15+j]=+v;
   if(v)for(let d=0;d<2;d++)x[o+2+j*2+d]=clip((h[j][i][d]-h[j+1][i][d])*20/((AGE[j+1]-AGE[j])*300));}
  x[o+10]=clip((p[6][0]-p[i][0])/600);x[o+11]=clip((p[6][1]-p[i][1])/400);x[o+12+category(i)]=1;if(i<6&&extra){const z=extra[ids[i]];if(z.length!==4||z.some(v=>!Number.isFinite(v)||v<0||v>1))throw Error("invalid scalar extras");x.set(z,o+19);}
 }
 return x;
}
// Same canonical geometry as contact_features in v14_actor.py.
// Float32 arithmetic mirrors PyTorch input and derived features.
export function contactFeatures(x){
 if(x.length!==7*NF)throw Error('observation shape');
 const f=Math.fround,xy=Array.from({length:7},(_,i)=>[f(x[i*NF]*815),f(x[i*NF+1]*405)]),[bx,by]=xy[6];
 const out=new Float32Array(7*5);
 for(let i=0;i<6;i++){
  const dx=f(bx-xy[i][0]),dy=f(by-xy[i][1]);
  const d=f(Math.sqrt(f(f(dx*dx)+f(dy*dy)))),n=Math.max(d,1);
  const ahead=f(f(-815-bx)/(dx<0?dx:-1));
  const yh=f(by+f(ahead*dy));
  out.set([f(dx/n),f(dy/n),f(Math.exp(f(-d/120))),clip(f(-dx/80),1),+(dx<0&&ahead>=0&&Math.abs(yh)<163)],i*5);
 }
 return out;
}
function softmax(logits,n=logits.length){let mx=-Infinity;for(let i=0;i<n;i++)mx=Math.max(mx,logits[i]);const p=new Float64Array(n);let s=0;for(let i=0;i<n;i++){p[i]=Math.exp(logits[i]-mx);s+=p[i];}for(let i=0;i<n;i++)p[i]/=s;return p;}
function interp(plan,origin,slot,t){if(t<=0)return origin[slot];const h=HORIZ.map(x=>x/20);let a=origin[slot],t0=0;
 for(let j=0;j<5;j++){const b=[origin[slot][0]+plan[slot][j][0],origin[slot][1]+plan[slot][j][1]],t1=h[j];if(t<=t1){const f=(t-t0)/(t1-t0);return [a[0]+f*(b[0]-a[0]),a[1]+f*(b[1]-a[1])];}a=b;t0=t1;}return a;}
const DIR=Array.from({length:9},(_,i)=>i?[Math.cos((i-1)*Math.PI/4),Math.sin((i-1)*Math.PI/4)]:[0,0]);
export function createPredictor(weights){
 if(![13,14].includes(weights.version)||weights.features!==NF||weights.width!==W||weights.modes!==M)throw Error('unsupported actor weights');
 const expanded=weights.version===14,h1=weights.experiment==='H1';
 const flight=h1?weights.flight:0;
 if(h1&&(weights.posture!==DN||![17,QN].includes(flight)))throw Error('feature schema');
 const params=weights.parameters,L={};
 for(const n of Object.keys(params).filter(n=>n.endsWith('.weight'))){const key=n.slice(0,-7),a=params[n],b=params[key+'.bias'];L[key]={w:Float64Array.from(a.flat()),b:Float64Array.from(b),m:a[0].length,n:b.length};}
 if(L.enc.m!==(expanded?28:23)||L.dec1.m!==(h1?150+DN:expanded?150:147)||L.head.m!==(h1?W+flight:W))throw Error('invalid actor geometry/rank width');
 const e=new Float64Array(7*W),q=new Float64Array(7*W),k=new Float64Array(7*W),v=new Float64Array(7*W),a=new Float64Array(7*W),ff=new Float64Array(7*W),tmp=new Float64Array(7*W);
 const pooled=new Float64Array(3*W),g=new Float64Array(W),logits=new Float64Array(M),score=new Float64Array(7),pair=new Float64Array(49*4);
 const decIn=new Float64Array(147),z1=new Float64Array(W),z2=new Float64Array(W),dec=new Float64Array(32),summary=new Float64Array(16),raw=new Float64Array(M*3*32);
 function linear(A,x,ix,y,iy,relu=false){const {w,b,m,n}=A;
  for(let i=0;i<n;i++){let s=b[i],off=i*m;let j=0;for(;j+3<m;j+=4)s+=w[off+j]*x[ix+j]+w[off+j+1]*x[ix+j+1]+w[off+j+2]*x[ix+j+2]+w[off+j+3]*x[ix+j+3];for(;j<m;j++)s+=w[off+j]*x[ix+j];y[iy+i]=relu?Math.max(s,0):s;}}
 // Preserve exact legacy summation order for old enc/dec columns.
 // Add the new feature contribution as a separate residual.
 function inputLinear(A,x,ix,y,iy,extra,extraOffset,nBase,nExtra){
  const {w,b,m,n}=A;
  for(let i=0;i<n;i++){
   let s=b[i],off=i*m,j=0;
   for(;j+3<nBase;j+=4)s+=w[off+j]*x[ix+j]+w[off+j+1]*x[ix+j+1]+w[off+j+2]*x[ix+j+2]+w[off+j+3]*x[ix+j+3];
   for(;j<nBase;j++)s+=w[off+j]*x[ix+j];
   let r=0;for(let k=0;k<nExtra;k++)r+=w[off+nBase+k]*extra[extraOffset+k];
   y[iy+i]=s+r;
  }
 }
 function rows(A,x,y,relu=false){const w=A.w,b=A.b;for(let i=0;i<64;i++){const o=i*64;
let s0=b[i],s1=b[i],s2=b[i],s3=b[i],s4=b[i],s5=b[i],s6=b[i];
for(let k=0;k<64;k+=4){const a=w[o+k],b=w[o+k+1],c=w[o+k+2],d=w[o+k+3];
s0+=a*x[k+0]+b*x[k+1]+c*x[k+2]+d*x[k+3];
s1+=a*x[k+64]+b*x[k+65]+c*x[k+66]+d*x[k+67];
s2+=a*x[k+128]+b*x[k+129]+c*x[k+130]+d*x[k+131];
s3+=a*x[k+192]+b*x[k+193]+c*x[k+194]+d*x[k+195];
s4+=a*x[k+256]+b*x[k+257]+c*x[k+258]+d*x[k+259];
s5+=a*x[k+320]+b*x[k+321]+c*x[k+322]+d*x[k+323];
s6+=a*x[k+384]+b*x[k+385]+c*x[k+386]+d*x[k+387];
}
y[0+i]=relu?Math.max(s0,0):s0;
y[64+i]=relu?Math.max(s1,0):s1;
y[128+i]=relu?Math.max(s2,0):s2;
y[192+i]=relu?Math.max(s3,0):s3;
y[256+i]=relu?Math.max(s4,0):s4;
y[320+i]=relu?Math.max(s5,0):s5;
y[384+i]=relu?Math.max(s6,0):s6;
}}
 function rawPredict(x){
  if(x.length!==7*NF)throw Error("bad encoded observation");
  for(let i=0;i<7;i++)for(let j=0;j<7;j++){const o=4*(7*i+j),dx=Math.fround(x[j*NF]*815)-Math.fround(x[i*NF]*815),dy=Math.fround(x[j*NF+1]*405)-Math.fround(x[i*NF+1]*405);pair[o]=dx/815;pair[o+1]=dy/405;pair[o+2]=Math.hypot(dx,dy)/900;pair[o+3]=+(category(i)===category(j));}
  const geo=expanded?contactFeatures(x):null,ct=h1?situational(x):null;
  const encodeToken=i=>{if(expanded)inputLinear(L.enc,x,i*NF,e,i*W,geo,i*5,23,5);else linear(L.enc,x,i*NF,e,i*W);};
  if(!L.geom){for(let i=0;i<7;i++){encodeToken(i);for(let j=0;j<W;j++)e[i*W+j]=Math.max(0,e[i*W+j]);}}
  else{const gf=new Float32Array(6); for(let i=0;i<7;i++){
   const xn=x[i*NF],yn=x[i*NF+1];gf[0]=1+xn;gf[1]=1-xn;gf[2]=1+yn;gf[3]=1-yn;gf[4]=Math.hypot((xn+1)*815,yn*405)/815;gf[5]=Math.hypot((xn-1)*815,yn*405)/815;
   encodeToken(i);linear(L.geom,gf,0,tmp,i*W);for(let j=0;j<W;j++)e[i*W+j]=Math.max(0,e[i*W+j]+tmp[i*W+j]);}}
  for(let layer=0;layer<2;layer++){
   const h='blocks.'+layer+'.',B=L[h+'bias'];rows(L[h+'q'],e,q);rows(L[h+'k'],e,k);rows(L[h+'v'],e,v);
   a.fill(0);
   for(let i=0;i<7;i++){
    for(let j=0;j<7;j++){
     let s=0,ia=i*W,ja=j*W;for(let z=0;z<W;z++)s+=q[ia+z]*k[ja+z];
     let b=B.b[0],off=4*(7*i+j);for(let z=0;z<4;z++)b+=B.w[z]*pair[off+z];score[j]=s/8+b;
    }
    const p=softmax(score,7);for(let j=0;j<7;j++){const pj=p[j],ja=j*W,ia=i*W;for(let z=0;z<W;z++)a[ia+z]+=pj*v[ja+z];}
   }
   rows(L[h+'o'],a,tmp);for(let j=0;j<e.length;j++)e[j]+=tmp[j];rows(L[h+'ff1'],e,ff,true);rows(L[h+'ff2'],ff,tmp);for(let j=0;j<e.length;j++)e[j]=clip(e[j]+tmp[j],8);
  }
  for(let j=0;j<W;j++){pooled[j]=(e[j]+e[W+j]+e[2*W+j])/3;pooled[W+j]=(e[3*W+j]+e[4*W+j]+e[5*W+j])/3;pooled[2*W+j]=e[6*W+j];}
  linear(L.ctx,pooled,0,g,0,true);linear(L.mix,g,0,logits,0);
  const dist=i=>Math.fround(Math.fround(Math.fround((x[NF*i]-x[NF*6])*815)**2)+Math.fround(Math.fround((x[NF*i+1]-x[NF*6+1])*405)**2));
  const order=[0,1,2].sort((a,b)=>{let d=dist(a)-dist(b);if(d)return d;for(let j=0;j<4;j++){d=x[NF*a+j]-x[NF*b+j];if(d)return d;}return a-b;});
  decIn.set(g,64);
  for(let mode=0;mode<3;mode++){
   decIn.fill(0,128);decIn[128+mode]=1;
   for(let rank=0;rank<3;rank++){
    const i=order[rank];decIn.set(e.subarray(W*i,W*(i+1)),0);
    if(expanded){const one=new Float64Array(h1?3+DN:3);one[rank]=1;if(h1)one.set(ct.dec.subarray(i*DN,(i+1)*DN),3);inputLinear(L.dec1,decIn,0,z1,0,one,0,147,one.length);for(let j=0;j<W;j++)z1[j]=Math.max(0,z1[j]);}
    else linear(L.dec1,decIn,0,z1,0,true);linear(L.dec2,z1,0,z2,0,true);if(h1)inputLinear(L.head,z2,0,dec,0,ct.shot,i*QN,W,flight);else linear(L.head,z2,0,dec,0);
    for(let j=22;j<32;j++)dec[j]=1.5*Math.tanh(dec[j]);raw.set(dec,(3*mode+i)*32);
    linear(L.summary,dec,0,summary,0);for(let j=0;j<16;j++)decIn[131+j]+=Math.tanh(summary[j])/3;
   }
  }
  return {x,order,raw,modeLogits:logits};
 }
 function predict(past,side,r=.5,detail=false,{validCount=21,priorPlan=null,extra=null}={}){
  const x=encode(past,side,validCount,extra);
  const {order}=rawPredict(x);
  const futures=Array.from({length:3},(_,mode)=>Array.from({length:3},(_,i)=>HORIZ.map((h,j)=>[(side?-1:1)*raw[(3*mode+i)*32+22+j*2]*h*11,raw[(3*mode+i)*32+23+j*2]*h*11])));
  const origin=past[20].slice(side*3,side*3+3),biased=Array.from(logits);
  // Compare entire shared future ('which joint hypothesis are we following?')
  // at absolute positions and equal times, never force a particular tactical role.
  // If the actual team moved differently, decrease continuity weight.
  if(priorPlan&&priorPlan.elapsed>=0&&priorPlan.elapsed<=1){
   const {future:old,origin:oldOrigin,elapsed}=priorPlan;
   let err=0;for(let i=0;i<3;i++){const pos=interp(old,oldOrigin,i,elapsed);err+=Math.hypot(origin[i][0]-pos[0],origin[i][1]-pos[1]);}
   const strength=.9*Math.exp(-err/180);
   for(let mode=0;mode<3;mode++){let err=0;for(let i=0;i<3;i++)for(const t of [.5,1,2]){const oldPos=interp(old,oldOrigin,i,t+elapsed),pos=interp(futures[mode],origin,i,t);err+=Math.hypot(pos[0]-oldPos[0],pos[1]-oldPos[1]);}biased[mode]-=strength*err/(9*110);}
  }
  const probs=Array.from(softmax(biased)),mode=r<probs[0]?0:r<probs[0]+probs[1]?1:2;
  const actions=[[],[]],kick=[[],[]],sprint=[[],[]]; const rawProbs=Array.from(softmax(logits));const rawMode=r<rawProbs[0]?0:r<rawProbs[0]+rawProbs[1]?1:2; let forecastAdjusted=0;
  const sprintThreshold=weights.calibration?.sprintThreshold??.5,kickThreshold=weights.calibration?.kickThreshold??.5;
  const temperature=weights.calibration?.directionTemperature??0;
  const adaptive=temperature==='adaptive',stochastic=adaptive||temperature>0; if(!adaptive&&(!Number.isFinite(temperature)||temperature<0))throw Error('invalid direction temperature');
  // One seeded stream from the mode random number; independent of slot IDs.
  // Assign samples by canonical geometric actor order, preserving permutation equivariance.
  let rs=((r*4294967296)>>>0)^0x9e3779b9;const draw=()=>{rs^=rs<<13;rs^=rs>>>17;rs^=rs<<5;return (rs>>>0)/4294967296;};
  const u=[[],[],[]];if(stochastic)for(const i of order)u[i]=[draw(),draw()];
  for(let i=0;i<3;i++){
   const b=(3*mode+i)*32;let prev=[x[i*NF+2]*300/220,x[i*NF+3]*300/220];
   for(let step=0;step<2;step++){
    const sp=sig(raw[b+18+step]),speed=(175.9+53*sp)/220;
    const target=[raw[b+22+step*2]*(step+1)-(step?raw[b+22]:0),raw[b+23+step*2]*(step+1)-(step?raw[b+23]:0)];
    let best=0,bx=-Infinity,rawBest=0,rawBx=-Infinity;const categorical=stochastic?new Float64Array(9):null;
    for(let j=0;j<9;j++){const [dx,dy]=DIR[j],vx=.245*prev[0]+.755*dx*speed,vy=.245*prev[1]+.755*dy*speed;
     const rawScore=raw[b+step*9+j];if(rawScore>rawBx){rawBx=rawScore;rawBest=j;} const s=rawScore-.35*((vx-target[0])**2+(vy-target[1])**2);if(categorical)categorical[j]=adaptive?s:s/temperature;if(s>bx){bx=s;best=j;}}
    forecastAdjusted+=Number(best!==rawBest);if(categorical){if(adaptive){const learned=softmax(raw.slice(b+step*9,b+step*9+9));let entropy=0;for(const p of learned)if(p>0)entropy-=p*Math.log(p);entropy/=Math.log(9);const T=.65*(.1+.9*Math.max((21-validCount)/20,entropy));for(let j=0;j<9;j++)categorical[j]/=T;}const mass=softmax(categorical);let accum=0;best=8;for(let j=0;j<9;j++){accum+=mass[j];if(u[i][step]<accum){best=j;break;}}}const dir=best===0?0:side?1+((4-(best-1)+8)%8):best;
    actions[step].push(dir+(dir&&sp>=sprintThreshold?8:0));kick[step].push(sig(raw[b+20+step]));sprint[step].push(sp);prev=DIR[best].map(x=>x*speed);
   }
  }
  const out={mode,probs,actions,kick,sprint,kickThreshold,future:futures[mode],forecastAdjusted,continuityModeChanged:mode!==rawMode};
  if(detail)Object.assign(out,{encoded:Array.from(x),logits:Array.from(logits),raw:Array.from(raw),allFutures:futures,order});
  return out;
 }
 predict.raw=function(x){const o=rawPredict(x),effective=new Float64Array(3*3*11);for(let mode=0;mode<3;mode++)for(let i=0;i<3;i++){const b=(mode*3+i)*32,off=(mode*3+i)*11,sp=sig(raw[b+18]),speed=(175.9+53*sp)/220,prev=[x[i*NF+2]*300/220,x[i*NF+3]*300/220],target=[raw[b+22],raw[b+23]];for(let j=0;j<9;j++){const [dx,dy]=DIR[j],vx=.245*prev[0]+.755*dx*speed,vy=.245*prev[1]+.755*dy*speed;effective[off+j]=raw[b+j]-.35*((vx-target[0])**2+(vy-target[1])**2);}effective[off+9]=raw[b+18];effective[off+10]=raw[b+20];}return {modeLogits:Float64Array.from(logits),raw:Float64Array.from(raw),effective,order:o.order.slice()};}; return predict;
}

// All public controls use team-oriented dir indices: +x always towards opponent goal.
// Legacy V11 direct model returns world-oriented direction including sprint offset, which
// is undone here for RED; V13 logits are canonical from the start.

function select(values,t,random){
 let best=0;for(let j=1;j<values.length;j++)if(values[j]>values[best])best=j;
 if(t===0)return best;
 if(!(t>0&&Number.isFinite(t)))throw Error('invalid temperature');
 const max=values[best],z=Array.from(values,v=>Math.exp((v-max)/t));let u=random()*z.reduce((a,b)=>a+b,0);
 for(let j=0;j<z.length;j++){u-=z[j];if(u<0)return j;}return z.length-1;
}
// FIT-calibrated composite move probability uses the untempered nine-category
// distribution. Keep the binary threshold hard during normal play.
// Conditional eight-way direction may sample at the already bounded thaw T
// when and only when the caller identifies an untouched stationary kickoff.
export function moveProbability(values){
 if(values.length!==9||Array.from(values).some(v=>!Number.isFinite(v)))throw Error('invalid movement logits');
 const mx=Math.max(...values),s=Array.from(values,v=>Math.exp(v-mx)),sum=s.reduce((a,b)=>a+b,0);
 return 1-s[0]/sum;
}
export function moveDecision(values,threshold,T,random){
 if(!(Number.isFinite(threshold)&&threshold>=0&&threshold<=1))throw Error('invalid MOVE threshold');
 return moveProbability(values)>=threshold ? 1+select(Array.from(values).slice(1),T,random) : 0;
}
export function decodeMovement(values,T,moveThreshold,thaw,random){
 return moveThreshold===null||thaw?select(values,T,random):moveDecision(values,moveThreshold,T,random);
}
function flipDir(d){return d?1+((4-(d-1)+8)%8):0;}
function eligibility(extra,side,i){return extra?!!extra[side*3+i][2]:false;}
// V13 training and rollout share raw/effective logits, conditional shared mode and physical quick mask.
// MAP direction + shared mode (sampling controlled separately), no tactical override. The
// geometry-independent thaw is allowed only on literally stationary starts (<10px/s for all).
export function createPolicy(weights,{temperature=0,modeTemperature=1,thawTemperature=0,thawUntouchedKickoff=false,moveThreshold=null,quickThreshold=.5,sprintThreshold=.5}={}){
 const p=createPredictor(weights);
 return (past,side,random,{validCount=21,extra=null,stationaryStart=false}={})=>{
  const x=encode(past,side,validCount,extra),{modeLogits,effective,order}=p.raw(x);
  const stationary=thawUntouchedKickoff&&stationaryStart;
  const T=stationary?Math.max(temperature,thawTemperature):temperature;
  const mode=select(modeLogits,stationary?Math.max(modeTemperature,thawTemperature):modeTemperature,random),a=new Uint8Array(9);
  for(const i of order){
   const b=(mode*3+i)*11,j=i*3;
   a[j]=decodeMovement(effective.subarray(b,b+9),T,moveThreshold,stationary&&thawTemperature>0,random);
   a[j+1]=Number(sig(effective[b+9])>=sprintThreshold);
   a[j+2]=Number(eligibility(extra,side,i)&&sig(effective[b+10])>=quickThreshold);
  }
  return a;
 };
}