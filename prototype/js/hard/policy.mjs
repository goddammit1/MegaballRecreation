import {createPredictor, encode, decodeMovement} from '../h1/runtime_actor.mjs';
import {observe} from './vision.mjs';
import {context,CONTEXT} from './context.mjs';

export const H1_SHA='98a4795922321b15d04f2f837e4352f51e6003fa4e0a83200a066e05212d3e11';
const SIZES=[CONTEXT+11,96,64,11];

// Reuse working buffers. A policy call is synchronous. Only kick input
// history belongs to a particular side and must be cleared at kickoff.
export function createResidual(weights) {
  if(weights?.schema!==2||weights.base!==H1_SHA||weights.layers?.length!==3)
    throw Error('Unsupported Hard model');
  const layers=weights.layers.map(({weight,bias},i)=>{
    const inputs=SIZES[i];
    if(!Array.isArray(bias)||!Array.isArray(weight)||bias.length!==SIZES[i+1]||
       weight.length!==inputs*bias.length||!weight.every(Number.isFinite)||!bias.every(Number.isFinite))
      throw Error('Invalid Hard tensor');
    const layer={w:Float32Array.from(weight),b:Float32Array.from(bias),
      y:new Float32Array(bias.length),inputs};
    if(!layer.w.every(Number.isFinite)||!layer.b.every(Number.isFinite))
      throw Error('Hard tensor outside float32 range');
    return layer;
  });
  return x=>{
    if(x.length!==SIZES[0])throw Error('Hard input shape');
    for(let i=0;i<layers.length;i++){
      const {w,b,y,inputs}=layers[i];
      let off=0;
      for(let j=0;j<b.length;j++){
        let s=b[j];
        for(let k=0;k<inputs;k++)s+=x[k]*w[off++];
        y[j]=i+1===layers.length?s:Math.tanh(s);
      }
      x=y;
    }
    return x;
  };
}

export function teamInput(scene,history,side,i,age,logits,threshold) {
  const x=context(scene,history,side,i,age);
  const max=Math.max(...logits.subarray(0,9));
  for(let k=0;k<9;k++)x.push(Math.max(-5,logits[k]-max)*.4);
  x.push(Math.max(-2,Math.min(2,logits[9]*.5)));
  x.push(Math.max(-2,Math.min(2,(logits[10]-threshold)*.5)));
  return x;
}

function choose(values,T,random) {
  const max=Math.max(...values);
  const mass=Array.from(values,v=>Math.exp((v-max)/T));
  let draw=random()*mass.reduce((sum,v)=>sum+v,0);
  for(let i=0;i<mass.length;i++) if((draw-=mass[i])<0)return i;
  return mass.length-1;
}

export function createHardPolicy(model,decoder,weights) {
  const residual=createResidual(weights);
  const {temperature,modeTemperature,interval}=weights;
  if(![temperature,modeTemperature].every(v=>Number.isFinite(v)&&v>0&&v<=2)||
     !Number.isInteger(interval)||interval<4||interval>20)throw Error('Invalid Hard decoder');
  if(model.experiment!=='H1'||decoder.sprintThreshold!==.5||decoder.quickThreshold!==.475)
    throw Error('Incompatible H1 assets');
  const net=createPredictor(model);
  const threshold=Math.log(decoder.quickThreshold/(1-decoder.quickThreshold));
  return {start(human){
    const age=[20,20,20];
    return (history,side,random,{validCount=21,extra,stationaryStart=false})=>{
      const x=encode(history,side,validCount,extra);
      const {modeLogits,effective,order}=net.raw(x);
      const scene=observe(history[20],history[19],history[18],extra,side);
      const thaw=decoder.thawUntouchedKickoff&&stationaryStart?decoder.thawTemperature:0;
      const mode=choose(modeLogits,Math.max(modeTemperature,thaw),random);
      const out=new Uint8Array(9);
      for(const i of order){
        const b=11*(3*mode+i), j=i*3;
        const correction=residual(teamInput(scene,history,side,i,age[i],effective.subarray(b,b+11),threshold));
        for(let k=0;k<11;k++)effective[b+k]+=correction[k];
        out[j]=decodeMovement(effective.subarray(b,b+9),Math.max(temperature,thaw),null,false,random);
        out[j+1]=+(effective[b+9]>=0);
        // A request consumes the interval even if the ball moves away before contact.
        out[j+2]=+(!!extra[side*3+i][2] && age[i]>=interval && effective[b+10]>=threshold);
        age[i]=out[j+2]&&!(i===0&&human)?1:Math.min(20,age[i]+1);
      }
      return out;
    };
  }};
}
