"""Build an offline keyboard test from the existing prototype modules."""
from pathlib import Path
from baseline import original
import re,json
here=Path(__file__).resolve().parent
root=here.parents[1]
src=original('lab/physics.js')
for key in ['PLAYER_INVERSE_MASS','CONTACT_RESTITUTION']:
    assert src.count('const '+key+' =')==1
    src=src.replace('const '+key+' =','let '+key+' =')
src=src.replace('const api = {','''const api = {
  setReception(mode){
    PLAYER_INVERSE_MASS = ['mass','weak'].includes(mode) ? 0.05 : 0.5;
    CONTACT_RESTITUTION = ['bounce','weak'].includes(mode) ? 0 : 0.30;
  },''')
settings=json.loads((here/'pov_fit.json').read_text())
settings['rates']=json.loads((here/'accel_rates.json').read_text())
settings['launch']=json.loads((here/'accel_launch.json').read_text())
# The high-speed clips do not establish when Shift was pressed.
settings['rates'].pop('fast')
settings['sprintMultiplier']=1.3
profile=json.dumps(settings)
code=[src,'const modules={};','const pov='+profile+';']
def patch(source,old,new):
    assert source.count(old)==1,old
    return source.replace(old,new)
for name in 'config player_movement arena theme renderer team_ai bot controller match'.split():
    js=original(f'prototype/js/{name}.js')
    if name=='match':
        js=patch(js,'sprintSpeed = PLAYER_MOVEMENT.sprintSpeed','sprintSpeed = runSpeed * pov.sprintMultiplier')
        js=patch(js,'const players = formations[format]();',"""const players = format==='solo' ? formations['1v1']().slice(0,1) : formations[format]();
    if(format==='solo')players[0].x=width/2-55;""")
        js=patch(js,'const inputs = control(arena, input);',"const inputs = format==='solo' ? [input] : control(arena, input);")
    if name=='config':
        js=patch(js,'  const active = sprint ? c.sprintResponseRate : c.driveResponseRate;',"""  let active = sprint ? c.sprintResponseRate : c.driveResponseRate;
  // Rate is specific to the transition, not the top speed.
  const start=!player.lastInputX&&!player.lastInputY;
  const aligned=x/length===player.lastInputX&&y/length===player.lastInputY;
  if(start){
    player.startRate=Math.hypot(player.vx,player.vy)<.02
      ? pov.rates.run.rate : null;
  }else if(!aligned || player.lastSprint!==!!sprint){
    player.startRate=aligned&&sprint&&Math.hypot(player.vx,player.vy)>=.085
      ? pov.rates.shift.rate : null;
  }
  if(!player.pushing && player.startRate)active=player.startRate;""")
    if name=='arena':
        js=patch(js,'const SPRINT_SECONDS = 1.7','const SPRINT_SECONDS = pov.stamina.drain')
        js=patch(js,'DT / 2.4','DT / pov.stamina.recover')
        js=patch(js,'action }) {','action }, carrying=false) {')
        js=patch(js,'move(p, inputs[i] ?? {})',"""move(p, inputs[i] ?? {},
      Math.hypot(p.x-ball.x,p.y-ball.y)<=physics.RANGE*width/physics.REFERENCE &&
      ((inputs[i]?.x||0)*(ball.x-p.x)+(inputs[i]?.y||0)*(ball.y-p.y))>0)""")
        js=patch(js,'stepPlayerMovement(p, x, y, sprint, DT, 0);',"""const normal=p.runSpeed,fast=p.sprintSpeed;
  if(carrying){
    p.runSpeed*=pov.carry[charging?'charge':'run'].rate/physics.PLAYER_MOVEMENT.runSpeed;
    p.sprintSpeed=p.runSpeed*pov.sprintMultiplier;
  }
  p.pushing=carrying;
  stepPlayerMovement(p, x, y, sprint, DT, 0);
  p.runSpeed=normal;p.sprintSpeed=fast;""")
        js=patch(js,'return action ? physics.KICK * (full ? 1.3 : 1) : 0;',"""return action==='quick' ? pov.quick : action ? physics.KICK * (full ? 1.3 : 1) : 0;""")
        js=patch(js,'kicks[i] > physics.KICK','kicks[i] > pov.quick')
    js=js.replace("import * as solver from '../../lab/physics.js';","const solver={};")
    js=re.sub(r"import (\{[^}]+\}) from '\./(\w+)\.js';",r"const \1=modules.\2;",js)
    names=re.findall(r'^export (?:const|class|function) (\w+)',js,re.M)
    code.extend(['modules.'+name+'=(()=>{',js.replace('export ',''),'return {'+','.join(names)+'};})();'])
html=(here/'play.in').read_text(encoding='utf8').replace('GAME_MODULES','\n'.join(code))
(here/'Play.html').write_text(html,encoding='utf8')
