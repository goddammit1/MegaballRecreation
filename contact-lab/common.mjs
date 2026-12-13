import {base,load,run,data} from './contact_sensitivity.mjs'
import windows from './windows.json' with {type:'json'}
import clocks from './ticks.json' with {type:'json'}
import assert from 'node:assert/strict'
const W=base.REFERENCE,H=load(45.5,.05),mean=a=>a.reduce((s,v)=>s+v,0)/a.length,norm=x=>Math.hypot(...x),sub=(a,b)=>a.map((v,i)=>v-b[i]),mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t)
function slope(entries){
 let mid=mean(entries.map(e=>e[0]))
 return [0,1].map(j=>60*mean(entries.map(([i,x])=>(i-mid)*x[j]))/mean(entries.map(([i])=>(i-mid)**2)))
}
const times=inc=>inc.reduce((a,t)=>[...a,a.at(-1)+t],[0])
const unique=a=>[...new Map(a)]
function sim(rows,T,P,{start=4,vel,back=false,who=0,time,angle=0}={}){
 const first=T[start],last=T.at(-1),entries=unique(rows.map((x,j)=>[T[j],x]))
 const full=[]
 for(let i=0;i<=last;i++){
 let u=entries.findIndex(([t])=>t>=i),[t,x]=entries[u]
 full.push(i===t?x:mix(entries[u-1][1],x,(i-entries[u-1][0])/(t-entries[u-1][0])))
 }
 const point=(i,j)=>full[i].slice(j,j+2).map(x=>.25+x/W)
 let v=vel??slope(entries.filter(([t])=>t<=first))
 let s={ball:{position:point(first,0),velocity:v.map(z=>z/W)},extents:[1,810/1630],range:P.RANGE,rebounds:0}
 let y=[],vs=[],hits=0
 for(let i=first+1;i<=last;i++){
 let u=back?i:Math.min(i+1,last)
 let ps=[2,4].map(j=>({id:String(j),inset:0,position:point(i,j),velocity:sub(point(u,j),point(i-1,j)).map(v=>v*60/(u-i+1))}))
 P.stepArena(s,ps,0)
 if(who&&i===time)for(let p of (who===3?ps:[ps[who-1]])){
 let prev=s.ball.velocity.slice();P.kickBall(s,p)
 if(s.kick.hit){
 hits++;let [x,y]=sub(s.ball.velocity,prev)
 let impulse=[[x,y],[-y,x],[-x,-y],[y,-x]][angle]
 s.ball.velocity=prev.map((z,j)=>z+impulse[j])
 }}
 y[i]=s.ball.position.map(v=>(v-.25)*W);vs[i]=s.ball.velocity.map(x=>x*W)
 }
 const err=t=>norm(sub(y[t],full[t]))**2
 const sel=entries.filter(([t])=>t>first)
 let tr=sel.filter(([t])=>t>=T[6]&&t<=T[12]),test=sel.filter(([t])=>t>T[12])
 const mse=a=>mean(a.map(([t])=>err(t)))
 const speed=sel.filter(([t])=>t>=T[11])
 const m=slope(speed.map(([t])=>[t,y[t]])),o=slope(speed)
 return {deep:s.deep||0,hits,who,time,train:mse(tr),test:mse(test),count:test.length,rmse:Math.sqrt(mse(sel)),observed:norm(o),speed:norm(m),vx:m[0],ox:o[0],vs,y,err}
}
const exclude=[2660,4038,4368,6893,6995,10830,10935,18197,19993,34201,37231,38959,39134]
export {sim,times,exclude,windows,clocks}
