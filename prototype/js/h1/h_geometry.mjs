// Exact analogue of h_geometry.py, only the seven visible tokens.
export const DN=18,QN=21;
const kick=0.334*1630,eta=-Math.expm1(-1.33*.5)/1.33;
const clamp=a=>Math.max(-1,Math.min(1,a)),pos=a=>Math.max(0,Math.min(1,a));
export function situational(x) {
 const bx=x[138]*815,by=x[139]*405,vx=x[140]*x[153]*300,vy=x[141]*x[153]*300;
 const xx=i=>x[i*23]*815, yy=i=>x[i*23+1]*405;
 const dec=new Float32Array(3*DN),shot=new Float32Array(3*QN);
 let pressure=Infinity;
 for(let j=3;j<6;j++)pressure=Math.min(pressure,Math.hypot(xx(j)-bx,yy(j)-by));
 const lane=i=>yy(i)-by*pos((xx(i)+815)/Math.max(bx+815,1));
 const tube=i=>pos((bx-xx(i)+50)/210)*pos((230-Math.abs(lane(i)))/180);
 const goal=(vx,vy,len,tau)=>{
  const hit=by+vy*len/Math.max(35,vx),along=vx*tau-len,mouth=163-Math.abs(hit);
  return [pos(Math.min((along+35)/70,(mouth+35)/70,vx/60)),pos(Math.min((along+100)/125,(mouth+85)/110,vx/110))];
 };
 for(let i=0;i<3;i++){
  const px=xx(i),py=yy(i),dx=bx-px,dy=by-py,d=Math.max(1,Math.hypot(dx,dy)),ux=dx/d,uy=dy/d;
  const j=(i+1)%3,k=(i+2)%3,depth=px-Math.min(xx(j),xx(k)),other=Math.max(tube(j),tube(k));
  const ax=bx+.32*vx-px,ay=by+.32*vy-py,m=Math.max(35,Math.hypot(ax,ay)),off=Math.abs(py/405);
  const side=pos(-dx/65)*pos((100-bx)/180),w=pos((170-d)/100);
  dec.set([ux,uy,ax/m,ay/m,clamp(dx/220),clamp(dy/220),clamp(depth/210),
   clamp(lane(i)/135),tube(i),other,tube(i)-other,pos((215-pressure)/170),
   side,side*uy,w,w*ux,w*uy,off].map(v=>v*2.5),i*DN);
  const kx=vx+ux*kick,ky=vy+uy*kick;
  const [before,preW]=goal(-vx,vy,bx+815,eta),[after,postW]=goal(-kx,ky,bx+815,eta),[fwd,fw]=goal(kx,ky,815-bx,.55);
  const g=((815-bx)*ux-by*uy)/Math.max(1,Math.hypot(815-bx,by));
  const hx=pos((Math.abs(bx)-646)/131)*pos((Math.abs(by)-142)/92);
  const hy=pos((Math.abs(by)-249)/122);
  const sx=hx*clamp(kx*Math.sign(bx)/kick),sy=hy*clamp(ky*Math.sign(by)/kick);
  const priorX=x[142]*x[154]*300,priorY=x[143]*x[154]*300;
  const still=pos(1-Math.hypot(vx*.1+priorX*.15,vy*.1+priorY*.15)/52)*x[154];
  const shock=clamp((ux*(vx-priorX)+uy*(vy-priorY))/350)*x[154];
  shot.set([before,preW,after,postW,postW*(1-before),before*(1-after),fwd,fw,ux,g,clamp(kx/600),
    pos((230-pressure)/190),clamp((d-51)/11),pos(Math.hypot(vx,vy)/400),clamp((ux*vx+uy*vy)/400),
    pos((Math.abs(bx)-610)/170),pos((Math.abs(by)-285)/100),sx,sy,still*pos(Math.max(sx,sy)),shock].map(v=>v*6),i*QN);
 }
 return {dec,shot};
}