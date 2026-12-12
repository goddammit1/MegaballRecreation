import {base,run} from './contact_sensitivity.mjs'
const W=base.REFERENCE
// Player tracks are prescribed, acceleration coefficients refer to the ball.
export function spring(R,K,C,N=16){
 return {...base,stepArena(s,ps){
  s.lastContact=null
  const b=s.ball,h=base.DT/N
  for(let i=0;i<N;i++){
   base.advanceBall(s,h/2,s.extents)
   let ax=0,ay=0
   for(let p of ps){
    const t=(N-i-.5)*h
    let x=b.position[0]-p.position[0]+t*p.velocity[0],y=b.position[1]-p.position[1]+t*p.velocity[1]
    let d=Math.hypot(x,y)
    if(d*W>=R||!d)continue
    x/=d;y/=d
    let closing=(p.velocity[0]-b.velocity[0])*x+(p.velocity[1]-b.velocity[1])*y
    let f=K*(R/W-d)+C*Math.max(0,closing)
    ax+=x*f;ay+=y*f;s.lastContact=p.id
    s.deep=Math.max(s.deep||0,R-d*W)
   }
   b.velocity[0]+=h*ax;b.velocity[1]+=h*ay
   base.advanceBall(s,h/2,s.extents)
  }
 }}
}
export const Ks=[50,100,200,400,800,1600,3200,6400,12800],Cs=[0,2,5,10,20,40,80]
export function top(P){
 return [run(2,P).rms,run(2,P,{phase:.5,aimFixed:true}).rms]
}
if(process.argv[1].endsWith('spring.mjs'))for(let k of Ks)for(let c of Cs)console.log(48,k,c,...top(spring(48,k,c)))
