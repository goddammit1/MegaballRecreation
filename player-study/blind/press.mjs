// Change bot steering only. The arena retains full control of positions and impulses.
export function press(arena,mode){
  if(mode!=='drive')return;
  const {players,ball,step}=arena;
  let pair,age=0,ended=false;
  arena.step=commands=>{
    const distance=p=>Math.hypot(p.x-ball.x,p.y-ball.y);
    if(!pair && !ended && ball.y<42 && ball.x>200 && ball.x<1430){
      const close=players.filter(p=>distance(p)<63);
      const left=close.find(p=>p.x<ball.x-16);
      const right=close.find(p=>p.x>ball.x+16 && p.team!==left?.team);
      if(left && right)pair=[left,right];
    }
    if(pair && (age>=110 || pair.some(p=>distance(p)>78) || ball.y>65)){
      pair=null;ended=true;
    }
    if(pair){
      pair.forEach((p,i)=>{
        const j=players.indexOf(p), sign=i?-1:1;
        // Open-loop steering trial: alternate the inside lane and the sprinting side.
        // No ball attachment. A loose ball immediately returns control to the AI.
        const target=30+sign*8*Math.cos(age/23);
        const drive=(i===0)===(age<39);
        commands[j]={...commands[j],x:sign*14,y:target-p.y,shift:drive,charging:false};
      });
      age++;
    }
    return step(commands);
  };
}
