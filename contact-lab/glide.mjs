import {base} from './contact_sensitivity.mjs'
import {spring} from './spring.mjs'
import ws from './candidates.json' with {type:'json'}
import grid from './grid.json' with {type:'json'}
const {R,K,C}=grid.find(a=>(!process.env.ONLY48||a.R===48)&&Math.min(a.upper,a.delay)<=10)
const W=base.REFERENCE
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length
function check({r,t},P){
 const first=t.filter(v=>v<=-3).length-1,begin=t[first],tt=t.slice(0,first+1),mid=mean(tt)
 const v=[0,1].map(j=>60/W*mean(tt.map((z,i)=>(z-mid)*r[i][j]))/mean(tt.map(z=>(z-mid)**2)))
 let s={ball:{position:r[first].slice(0,2).map(x=>.25+x/W),velocity:v},extents:[1,810/1630],rebounds:0}
 function at(i){
 let j=t.findIndex(z=>z>=i)
 return r[j].slice(2).map((x,k)=>.25+(t[j]===i?x:x+(r[j-1][k+2]-x)*(t[j]-i)/(t[j]-t[j-1]))/W)
 }
 let err=[],mind=Infinity,hits=0
 for(let i=begin+1;i<=t.at(-1);i++){
 let p=at(i),q=at(i-1)
 P.stepArena(s,[{id:'p',position:p.slice(),velocity:p.map((x,j)=>60*(x-q[j])),inset:0}],0)
 if(s.lastContact)hits++
 let j=t.indexOf(i)
 if(j>=0){
 let y=s.ball.position.map(x=>(x-.25)*W)
 err.push((y[0]-r[j][0])**2+(y[1]-r[j][1])**2)
 mind=Math.min(mind,Math.hypot(y[0]-r[j][2],y[1]-r[j][3]))
 }
 }
 return [Math.sqrt(mean(err)),mind,hits]
}
console.log('frame,group,v,b,d,hard,minHard,hitsHard,soft,minSoft,hitsSoft')
for(let w of ws)console.log([w.n,[10639,12831,15867,37118].includes(w.n)?'crowd':'main',w.speed,w.offset,w.d,...check(w,base),...check(w,spring(R,K,C))].join(','))
