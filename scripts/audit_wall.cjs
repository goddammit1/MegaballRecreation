// Test the existing lab step at a wall, counting impulses versus actual movement.
const P = require('../lab/physics.js');
const R = P.REFERENCE;
for (const sprint of [false,true]) {
  for (const axis of [0,1]) {
    const s = P.makeState('dribble');
    s.ball.position = [.5,.31];
    s.ball.position[axis] = [1,P.HEIGHT][axis] - P.INSET;
    s.player.position = [...s.ball.position];
    s.player.position[axis] -= P.PLAYER_RADIUS + P.BALL_RADIUS;
    const start = s.ball.position[axis];
    const direction = [0,0];
    direction[axis] = 1;
    let deviation = 0;
    for (let i=0;i<60;i++) {
      P.step(s,{direction,sprint});
      deviation = Math.max(deviation,Math.abs(s.ball.position[axis]-start)*R);
    }
    console.log({axis,sprint, deviation,contacts:s.contactCount, rebounds:s.rebounds,
      speed:s.ball.velocity[axis]*R,
      overlap:(P.PLAYER_RADIUS+P.BALL_RADIUS-(s.ball.position[axis]-s.player.position[axis]))*R});
  }
}
