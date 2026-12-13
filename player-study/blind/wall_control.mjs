// Stand-only control experiment. Do not change body positions or kick timings.
export function adjust(arena,mode){
  if(mode!=='angle')return;
  const step=arena.step;
  const {players,ball}=arena;
  let held=0,turn=0,runner;
  arena.step=commands=>{
    const distance=p=>Math.hypot(p.x-ball.x,p.y-ball.y);
    const near=players.filter(p=>distance(p)<63);
    const duel=Math.min(ball.x,1630-ball.x)<66 && ball.y<41 && new Set(near.map(p=>p.team)).size===2;
    held=duel?held+1:0;
    if(held>=18 && !turn){
      // Give the player behind the ball an outlet along the sideline.
      runner=near.reduce((a,b)=>a.y<b.y?a:b);
      turn=16;
      held=0;
    }
    if(turn){
      const i=players.indexOf(runner);
      if(distance(runner)<85 && ball.y<58){
        commands[i]={...commands[i],x:ball.x<815?1:-1,y:.7};
      }
      turn--;
    }
    return step(commands);
  };
}
