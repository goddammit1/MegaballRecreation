import {base,run} from './contact_sensitivity.mjs'
import {spring,Ks,Cs,top} from './spring.mjs'
import {windows,exclude,sim,times,clocks} from './common.mjs'
import fs from 'node:fs'
let rows=windows.filter(w=>w.rows.length).map(w=>({...w,T:times(clocks[w.frame][0]),group:w.busy?'crowd':exclude.includes(w.frame)?'extra':w.frame<15000?'fit':'test'}))
let grid=[]
for(let R of [48,47,49])for(let K of Ks)for(let C of Cs){
 let P=spring(R,K,C),[upper,delay]=top(P)
 let train=rows.filter(w=>w.group==='fit').map(w=>sim(w.rows,w.T,P).rmse)
 let rmse=Math.sqrt(train.reduce((s,x)=>s+x*x,0)/train.length)
 grid.push({R,K,C,upper,delay,rmse})
}
grid.sort((a,b)=>a.rmse-b.rmse)
let picked=grid.filter(g=>Math.min(g.upper,g.delay)<=10)[0]
console.log('unconstrained',grid[0],'chosen',picked)
fs.writeFileSync('grid.json',JSON.stringify(grid))
let r48=grid.find(g=>g.R===48&&Math.min(g.upper,g.delay)<=10)
let out=[]
for(let [tag,P] of [['v1',base],['soft',spring(picked.R,picked.K,picked.C)],['r48',spring(48,r48.K,r48.C)],['fine',spring(picked.R,picked.K,picked.C,64)]]){
 for(let w of rows){
  let {rmse,test,speed,observed,deep}=sim(w.rows,w.T,P)
  out.push({frame:w.frame,group:w.group,tag,rmse,test:Math.sqrt(test),speed,observed,deep})
 }
 console.log(tag,top(P),run(0,P).rms,run(1,P).rms)
}
fs.writeFileSync('squeeze.json',JSON.stringify(out))
