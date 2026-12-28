// All inputs come from the same position history and visible meters as H1.
// In particular the velocity after a collision is *estimated* from 50 ms
// of travel. There is no access to the arena, inputs, or engine prediction.
import { FIELD } from '../config.js';
import { QUICK_KICK } from '../gameplay.js';

export const X=FIELD.width/2, Y=FIELD.height/2, KICK=QUICK_KICK*FIELD.width;
const length=Math.hypot;
const clip=(v,k=1)=>Math.max(-k,Math.min(v,k));
const dot=(x,y,n,m)=>x*n+y*m;
const order=(a,b)=>a.d-b.d||a.x-b.x||a.y-b.y||a.vx-b.vx||a.vy-b.vy;

export function observe(current,last,older,extra,side) {
  const sx=side?-1:1;
  const bodies=current.map(([x,y],i)=>({
    x:sx*x,y,
    vx:20*sx*(x-last[i][0]), vy:20*(y-last[i][1]),
    ux:10*sx*(x-older[i][0]), uy:10*(y-older[i][1]),
    stamina:extra[i]?.[0]??0, eligible:extra[i]?.[2]??0
  }));
  const ball=bodies[6];
  for(const p of bodies) {
    p.dx=ball.x-p.x;
    p.dy=ball.y-p.y;
    p.d=length(p.dx,p.dy);
  }
  const own=bodies.slice(3*side,3*side+3);
  const opp=bodies.slice(3-3*side,6-3*side).sort(order);
  return {own,opp,ball};
}

// Short, free-flight descriptors of an impulse along the line of centers.
// Distances to a projected lane include lateral motion of all visible bodies.
function lane(out,group,b,nx,ny,speed) {
  let clear=320, closest=600, beyond=600, open=500;
  for(const q of group) {
    const t=Math.max(0,Math.min(.6,-dot(q.dx,q.dy,nx,ny)/speed));
    const dx=q.vx*t*.72-q.dx, dy=q.vy*t*.72-q.dy;
    const along=dot(dx,dy,nx,ny), across=Math.abs(dx*ny-dy*nx);
    const miss=length(across,Math.max(0,14-along,along-speed*.52));
    if(miss<clear){clear=miss;closest=along;}
    beyond=Math.min(beyond,miss+.19*Math.max(0,along));
    const f=clip(-q.dx/Math.max(1,X-b.x));
    open=Math.min(open,length(Math.max(0,q.dx),q.dy-b.y*f));
  }
  out.push(clear/120,closest/240,beyond/140,open/155);
}

export function features(scene,p) {
  const {ball:b,own,opp}=scene;
  const mates=own.filter(q=>q!==p).sort(order);
  const dx=p.dx,dy=p.dy,d=Math.max(1,p.d),nx=dx/d,ny=dy/d;
  const mx=dx+(b.vx-p.vx)/60, my=dy+(b.vy-p.vy)/60;
  const norm=Math.max(1,length(mx,my)),fx=mx/norm,fy=my/norm;
  const approach=dot(p.vx-b.vx,p.vy-b.vy,fx,fy);
  const boost=KICK+(norm<=47.6?Math.max(0,approach)*1.02:0);
  const vx=b.vx*.978+fx*boost,vy=b.vy*.978+fy*boost, speed=Math.max(1,length(vx,vy));
  const gx=X-b.x,gy=-b.y,gd=Math.max(1,length(gx,gy));
  const tau=gx/Math.max(1,vx),home=(X+b.x)/Math.max(1,-vx);
  const impact=b.y+vy*tau,risk=b.y+vy*home;
  const out=[
    b.x/X,b.y/Y,gx/360,(X+b.x)/360,(Y-Math.abs(b.y))/90,
    b.vx/340,b.vy/340,(b.vx-b.ux)/200,(b.vy-b.uy)/200,
    dx/145,dy/145,nx,ny,d/170,(d-50)/28,
    p.vx/220,p.vy/220,(p.vx-p.ux)/80,(p.vy-p.uy)/80,
    p.stamina,p.eligible,approach/340,(nx*(b.vy-p.vy)-ny*(b.vx-p.vx))/300,
    gx/gd,gy/gd,(gx*nx+gy*ny)/gd,(gy*nx-gx*ny)/gd,
    vx/560,vy/560,speed/620,(norm-53)/10,impact/190,(Math.abs(impact)-139)/90,
    (vx*.52-gx)/190, risk/190,(Math.abs(risk)-150)/90,(-vx*.45-X-b.x)/190
  ];
  for(const t of [.12,.32,.6]) {
    const flight=-Math.expm1(-1.33*t)/1.33;
    const bx=clip(b.x+b.vx*flight,X-16),by=clip(b.y+b.vy*flight,Y-22);
    const x=bx-p.x-.09*p.vx,y=by-p.y-.09*p.vy;
    const r=length(x,y);
    out.push(x/150,y/150,x/Math.max(25,r),y/Math.max(25,r),(r-48-210*t)/85);
  }
  for(const group of [mates,opp]){
    lane(out,group,b,vx/speed,vy/speed,speed);
    for(const [j,q] of group.entries()){
      out.push(-q.dx/290,-q.dy/240,q.vx/220,q.vy/220);
      if(!j)out.push((q.d-62)/92,(d-q.d)/100,(q.dx*nx+q.dy*ny)/110,
        (-q.dx*ny+q.dy*nx)/120,q.eligible);
    }
  }
  return out.map(v=>clip(v,2));
}
