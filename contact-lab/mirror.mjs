import {base} from './contact_sensitivity.mjs'
import {windows,exclude,sim,times,clocks} from './common.mjs'
function pair(rows,T,angle){
 let best=sim(rows,T,base)
 for(let who=1;who<=3;who++)for(let time=Math.max(T[5],T[4]+1);time<=T[11];time++){
 let z=sim(rows,T,base,{who,time,angle})
 if(z.hits===(who===3?2:1)&&z.train<best.train)best=z
 }
 return Math.sqrt(best.test)
}
console.log('frame,group,game,plus,minus,mirrorX,mirrorY,swap,rot180,cross,coin')
for(let w of windows)if(w.rows.length){
 const T=times(clocks[w.frame][0]),r=w.rows
 const sides=(rows)=>[1,3].map(angle=>pair(rows,T,angle))
 const a=sides(r)
 const diff=(r,flip)=>Math.max(...sides(r).map((v,i)=>Math.abs(v-a[flip?1-i:i])))
 const m=[0,1,2].map(j=>diff(r.map(z=>z.map((v,i)=>j===2||i%2===j?-v:v)),j!==2))
 let sw=diff(r.map(z=>[...z.slice(0,2),...z.slice(4),...z.slice(2,4)]),false)
 const u=r[7],inV=[0,1].map(j=>r[4][j]-r[0][j]),outV=[0,1].map(j=>r[16][j]-r[11][j])
 const cross=(p,q)=>p[0]*q[1]-p[1]*q[0]
 const b=[u[0]-u[2],u[1]-u[3]],c=[u[0]-u[4],u[1]-u[5]]
 console.log([w.frame,w.busy?'crowd':exclude.includes(w.frame)?'extra':'strict',w.frame>24000?2:1,...a,m[0],m[1],sw,m[2],Math.sign(cross(inV,outV)),Math.sign(cross([b[0]+c[0],b[1]+c[1]],outV))].join(','))
}
