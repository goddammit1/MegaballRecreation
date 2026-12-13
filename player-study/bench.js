async (samples) => {
  const {createArena,physics:P} = await import('/prototype/js/arena.js');
  const {PLAYER_RADIUS,PLAYER_MOVEMENT} = await import('/prototype/js/config.js');
  const {GameRenderer} = await import('/prototype/js/renderer.js');
  const W=P.REFERENCE, scale=1630/W;
  function player(team,x,y,vx=0,vy=0) {
    return {team,name:team,r:PLAYER_RADIUS,x,y,vx:vx/W,vy:vy/W,
      ...PLAYER_MOVEMENT,facingX:1,facingY:0,sprintTrail:[]};
  }
  const log=[],ticks=[];
  for(const [scene,offset,vy] of [['still',0,0],['incoming',0,-176],['chain',34,0],['pin',0,0]]) {
    const pin=scene==='pin', y=pin?810-P.INSET*1630:620;
    const people=pin?[player('blue',815,y-45.5*scale)]:
      [player('blue',815,y-53),player('red',815+offset,715,0,vy)];
    const arena=createArena(people);
    arena.state.ball.position=[.5,y/1630];
    for(let tick=1;tick<=(scene==='incoming'?10:60);tick++){
      window.record=(kind,a,b,pass=0,e=0,j=0)=>{
        const snap=()=>[W*Math.hypot(...a.position.map((x,i)=>x-b.position[i])),
          ...a.velocity.map(x=>x*W),...b.velocity.map(x=>x*W)];
        const before=snap();
        return ()=>log.push([scene,tick,kind,a.id||'ball',b.id,pass,e,j*W,...before,...snap()]);
      };
      arena.step(pin?[{x:0,y:1}]:[tick===1?{action:'kick'}:{},vy?{x:0,y:-1}:{}]);
      const ball=arena.state.ball;
      const body=people.at(-1);
      ticks.push([scene,tick,...ball.position.map(x=>x*W),...ball.velocity.map(v=>v*W),
        body.x/scale,body.y/scale,body.vx*W,body.vy*W,arena.state.rebounds]);
    }
  }
  window.record=()=>()=>{};
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=256;
  const renderer=new GameRenderer(canvas),ctx=renderer.ctx;
  const frames=[];
  for(const {id,normal1,normal2,tangent,side1,side2,x1,x2,y1,y2} of samples){
    const ang=Math.atan2(y2-y1,x2-x1),c=Math.cos(ang),s=Math.sin(ang);
    const pair=[normal1,normal2].map((v,i)=>{
      const sign=2*i-1,t=sign*tangent/2;
      return player([side1,side2][i]>0?'red':'blue',400+sign*37*scale*c,
        400+sign*37*scale*s,v*c-t*s,v*s+t*c);
    });
    const arena=createArena(pair);
    const inputs=pair.map(p=>({x:p.vx,y:p.vy,shift:Math.hypot(p.vx,p.vy)>.131}));
    for(let k=-3;k<=24;k++){
      if(k>0) arena.step(inputs);
      ctx.fillStyle=renderer.theme.pitch.stripeLight;
      ctx.fillRect(0,0,256,256);
      const points=pair.map(p=>[(p.x-400)/scale+128+Math.min(k,0)*p.vx*W/60,
        (p.y-400)/scale+128+Math.min(k,0)*p.vy*W/60]);
      ctx.save();
      ctx.scale(1/scale,1/scale);
      for(const [i,p] of pair.entries()){
        const [x,y]=points[i].map(z=>z*scale);
        renderer._drawPlayer(ctx,{...p,x,y},0,false);
      }
      ctx.restore();
      frames.push([id,k,points,canvas.toDataURL().split(',')[1]]);
    }
  }
  return {log,ticks,frames};
}
