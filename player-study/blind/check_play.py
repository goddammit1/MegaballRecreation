from pathlib import Path
from playwright.sync_api import sync_playwright
import os
here=Path(__file__).resolve().parent
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path='C:/Program Files/Google/Chrome/Application/chrome.exe')
    p=browser.new_page(viewport={'width':1280,'height':800})
    errors=[]
    p.on('pageerror',lambda e: errors.append(str(e)))
    p.goto((here/'Play.html').as_uri())
    assert not errors,errors
    assert p.input_value('#law')=='bounce'
    assert p.input_value('#fps')=='60'
    p.keyboard.press('Enter')
    assert p.is_hidden('#cover')
    p.keyboard.down('d')
    p.wait_for_timeout(3550)
    p.keyboard.up('d')
    p.keyboard.press('Space')
    p.wait_for_timeout(200)
    assert not errors,errors
    p.screenshot(path=os.path.join(os.environ['TEMP'],'play-test.png'))
    for i in [2,3,1]:
        p.keyboard.press(str(i))
        assert p.get_attribute('#m'+str(i),'aria-pressed')=='true'
    for mode in ['stock','mass','weak','bounce']:p.select_option('#law',mode)
    p.keyboard.press('p')
    assert p.is_visible('#cover')
    p.select_option('#format','1v1')
    p.click('#start')
    p.keyboard.press('r')
    assert p.is_hidden('#cover')
    assert not errors,errors
    # Run a deterministic input sequence without a wall clock in a separate page.
    q=browser.new_page()
    q.on('pageerror',lambda e: errors.append(str(e)))
    src=(here/'Play.html').read_text(encoding='utf8')
    q.set_content(src.replace('</script>',"""
    window.testShots=()=>{
      for (const fps of ['25','60']){
        $('fps').value=fps;
        reset(true);
        while(match.phase==='countdown')step();
        actions.push('quick');step();
        if(attempt.hit||!$('shot').textContent.includes('вне радиуса'))throw Error('miss');
        match.arena.players[0].x=815-55;
        actions.push('quick');step();
        if(!attempt.hit||attempt.before!==0||attempt.after!==Math.round(1630*pov.quick))throw Error('strength');
        mode=1;
        if(view().match.arena.tick!==match.arena.tick||view().players[0].x!==match.arena.players[0].x||view().ball.x<=815)throw Error('live');
        mode=2;
        if(view().match.arena.tick!==match.arena.tick-2)throw Error('delay');
        mode=3;
        if(view().ball.x!==815)throw Error('raw');
      }
    };
    window.benchmark=()=>{
      $('format').value='solo';
      mode=1;
      const rows=[];
      for(const p of createMatch('3v3',true).arena.players){
        if(Math.abs(p.sprintSpeed/p.runSpeed-1.3)>1e-10)throw Error('player multiplier');
      }
      const running=[];
      for(const kind of ['run','fast','shift']){
        reset(true);
        while(match.phase==='countdown')step();
        const p=match.arena.players[0];
        p.x=300;
        held.add('KeyD');
        if(kind==='shift')for(let i=0;i<60;i++)step();
        const initial=p.vx;
        if(kind!=='run')held.add('ShiftLeft');
        const target=kind==='run'?p.runSpeed:p.sprintSpeed;
        const fractions=[];
        for(let i=1;i<=12;i++){
          step();
          if(kind==='run')running.push([p.vx,p.x-300]);
          if(kind==='fast'){
            const [v,d]=running[i-1];
            if(Math.abs(p.vx-1.3*v)>1e-9||Math.abs(p.x-300-1.3*d)>1e-9)throw Error('sprint tick '+i);
            if(i===6)rows.push(['100ms',v,p.vx,d,p.x-300]);
          }
          if([3,6,12].includes(i)){
            const fraction=(p.vx-initial)/(target-initial);
            if(Math.abs(fraction-pov.rates[kind==='fast'?'run':kind].fraction[fractions.length])>.0001)throw Error(kind+' '+fraction);
            fractions.push(fraction);
          }
        }
        rows.push([kind,...fractions]);
      }
      for(const kind of ['run','charge','sprint']){
        reset(true);
        while(match.phase==='countdown')step();
        const p=match.arena.players[0];
        p.x=815-45.5*1630/1629.5;
        held.add('KeyD');
        if(kind==='charge')held.add('KeyE');
        if(kind==='sprint')held.add('ShiftLeft');
        let x;
        for(let i=0;i<60;i++){
           step();
           if(i===35)x=p.x;
        }
        const measured=(p.x-x)/1630/.4;
        const expected=kind==='sprint'?pov.carry.run.target*1.3:pov.carry[kind].target;
        if(Math.abs(measured-expected)>1e-6)throw Error(kind+' '+measured);
        rows.push([kind,measured]);
      }
      reset(true);
      while(match.phase==='countdown')step();
      actions.push('quick');step();
      const visual=view().ball.x-815;
      if(Math.abs(visual-pov.launch.weight*1630*pov.quick*(1-Math.exp(-1.33/60))/1.33)>.0001)throw Error('launch');
      for(let i=0;i<60;i++)step();
      const distance=(match.arena.ball.x-815)/1630;
      if(Math.abs(distance-pov.quick*(1-Math.exp(-1.33))/1.33)>1e-7)throw Error('flight');
      if(!$('shot').textContent.includes('200 мс'))throw Error('telemetry');
      $('format').value='1v1';
      reset(true);
      while(match.phase==='countdown')step();
      match.arena.players[0].x=760;
      match.arena.players[1].x=815+83;
      actions.push('quick');step();
      for(let j=0;j<12;j++)step();
      if(!$('shot').textContent.includes('Akashi'))throw Error($('shot').textContent);
      rows.push(['distance',distance]);
      return rows;
    };
    window.testRun=()=>{
      const rows=[];
      reset(true);
      mode=2;
      held.add('KeyD');
      for(let i=0;i<450;i++){
        if(i>180 && i%4===0)actions.push('quick');
        step();
        const {players,ball}=match.arena;
        rows.push([[ball.x,ball.y],...players.map(p=>[p.x,p.y,null,null,1]),[view().ball.x,view().ball.y],ball.lastKickPlayerId===players[0].id && ball.lastKickTick>=0]);
      }
      return rows;
    }
    </script>"""))
    assert not errors,errors
    result=q.evaluate('testRun()')
    from flight import variants
    import numpy as np
    tape=[[[b[0]*100,b[1]*100],*[[x*100,y*100,*rest] for x,y,*rest in ps]] for b,*ps,_,_ in result]
    expected=variants(tape)[1][2]
    assert np.allclose(expected[2:-2],[row[-2] for row in result[4:]],atol=1e-8,rtol=0)
    assert any(row[-1] for row in result)
    q.evaluate('testShots()')
    print(q.evaluate('benchmark()'))
    p.select_option('#format','solo')
    p.select_option('#fps','60')
    p.keyboard.press('f')
    p.wait_for_function('!!document.fullscreenElement')
    p.keyboard.press('f')
    p.wait_for_function('!document.fullscreenElement')
    assert not errors,errors
    browser.close()
