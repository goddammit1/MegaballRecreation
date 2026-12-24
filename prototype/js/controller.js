import { DT, physics, SPRINT_SECONDS } from './arena.js';
import { FIELD } from './config.js';
import { TacticalTeamAI } from './team_ai.js';
import { SparringBot } from './bot.js';

const W = FIELD.width;
const mirror = p => ({ ...p, x: W - p.x, vx: -p.vx });

export function createController(format, human) {
  const team = new TacticalTeamAI();
  const duel = [new SparringBot(), new SparringBot()];
  let cornerTicks = 0;
  return (arena, input) => {
    const ball = { ...arena.ball, r: (arena.ballRadius ?? physics.BALL_RADIUS * physics.REFERENCE) * W / physics.REFERENCE };
    const players = arena.players.map(p => ({ ...p, vx: p.vx * W, vy: p.vy * W, r: physics.PLAYER_RADIUS * W }));
    const world = {
      format, players, ball, tick: arena.tick,
      ballWallInset: physics.INSET * W,
      config: {
        kickGap: physics.RANGE * W / physics.REFERENCE - players[0].r - ball.r,
        wallBounceNormal: physics.WALL_BOUNCE[1], wallBounceTangent: physics.WALL_TANGENT_60HZ,
        playerMarginX: 0, playerMarginY: 0
      },
      getMovementSpeeds: p => ({ runPxS: p.runSpeed * W, sprintPxS: p.sprintSpeed * W, sprintDuration: SPRINT_SECONDS }),
      predictBallPath: arena.predictBallPath
    };
    const inCorner = Math.min(ball.x, W - ball.x) < 110 && Math.min(ball.y, FIELD.height - ball.y) < 110;
    cornerTicks = inCorner ? cornerTicks + 1 : 0;
    const commands = (format === '3v3' || format === '2v2') ? team.computeAllInputs(world, DT, human ? players[0].id : null) : {};
    return players.map((p, i) => {
      if (human && i === 0) return input;
      let cmd = commands[p.id];
      if (format === '1v1') {
        // SparringBot attacks to the left in its local coordinates.
        cmd = i ? duel[i].computeInput(world, p, players[0], DT)
          : duel[i].computeInput({ ...world, ball: mirror(ball) }, mirror(p), mirror(players[1]), DT);
        if (!i) cmd.dx *= -1;
      }
      const action = cmd.kickSuper ? 'release' : cmd.kickNormal ? 'quick' : undefined;
      const distance = Math.hypot(p.x - ball.x, p.y - ball.y);
      // Break a repeated exchange against both walls by letting the defender clear.
      const attacking = p.team === 'blue' ? ball.x > W / 2 : ball.x < W / 2;
      if (attacking && cornerTicks > 150 && cornerTicks % 150 < 45 && distance < 170) {
        return { x: W / 2 - p.x, y: FIELD.height / 2 - p.y };
      }
      const unchallenged = players.every(o => o.team === p.team ||
        Math.hypot(o.x - ball.x, o.y - ball.y) > distance + 130);
      const charging = !action && (!cmd.sprint || unchallenged) && distance < 540 &&
        (ball.x - p.x) * (p.team === 'blue' ? 1 : -1) > 0;
      return { x: cmd.dx, y: cmd.dy, shift: cmd.sprint, charging, action };
    });
  };
}
