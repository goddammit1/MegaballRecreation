// F1 Space keeps the full retreat cost even for a reset, switch or trick.
// The shared trainer fits separate components rather than a scoreboard.
import { clip } from '../../../../prototype/js/freestyle/style.mjs';

const unit = x => Math.max(0, Math.min(1, x));
export function spaceTargets(z, start) {
  const {hit, attempted, late, vx, vy, dx, dy, before, net35, gain, speed,
    close, open, lead, back, obstacle, edge, gather, angle, danger, safe,
    room, separation, controlled, distance, timeout, cross, pinned, steepLift} = z;
  const forward = unit((gain+4)/95);
  const channel = unit((net35+5)/75);
  const progress = hit ? .76*clip(gain/195)+.24*clip(dx/95)+.4*cross : .45*clip(dx/84);
  // Opposite initial impulse, effective retreat after caroms and net loss
  // before the next body are related but distinct mistakes.
  const retreat = hit ? .38*unit(-vx/265) + .89*unit((-net35-3)/65)
    + .33*unit((-gain-8)/95) : .28*unit((-dx-10)/44);
  const weak = hit ? unit((422-speed)/225)*(.5+.5*unit((118-gain)/90)) : 0;
  const block = 1.28*back+.42*obstacle+.13*close;
  const exposure = (!hit && attempted ? .55 : 0) + timeout + late*(attempted ? .6 : .88) + pinned;
  const turn = unit((angle-.04)/.28)*unit((gain-28)/90);
  const setup = hit ? controlled*(.56*unit((before+3)/48)+.44*turn)*unit((gain-5)/55) : 0;
  const keep = !attempted ? controlled*unit((79-distance)/22)*room*
    (.34+.37*unit((dx+4)/39)+.29*unit((separation+6)/40)) : 0;
  const bank = hit && edge ? Math.max(unit((gain-17)/81)*Math.max(unit((dy-18)/83),gather),
    steepLift*unit((gain+12)/58)) : 0;
  const ownRisk = danger+.25*(1-safe)*unit((-net35-5)/55);
  const pass = hit ? Math.max(open*(.62*forward+.38*channel),.72*cross*unit((gain+28)/63)) : 0;
  const run = hit ? lead*forward*unit(1.1-.85*back) : 0;
  // Recognise the open goal geometrically. Who wins, which goal is scored
  // and how much time is left are not inputs to the training target.
  const t = (815-start.bx-before)/Math.max(1,vx);
  const shot = hit && vx>100 && t>0 && t<.58 && Math.abs(start.by+vy*t)<144
    ? unit(1-.8*obstacle-.9*back) : 0;
  return [progress,retreat,weak,block,exposure,pass,run,setup,keep,bank,ownRisk,shot].map(v=>clip(v,1.6));
}
