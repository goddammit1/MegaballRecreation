"""Inspect game and viewer geometry with local test votes."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright
root=Path.cwd().parents[1]
def serve(route):
    path=route.request.url.split('http://bench/')[1]
    if not path:
        return route.fulfill(content_type='text/html',body='<html></html>')
    route.fulfill(content_type='text/javascript',body=(root/path).read_text(encoding='utf8'))
with sync_playwright() as pw:
    b=pw.chromium.launch(executable_path=os.getenv('CHROME','/usr/bin/chromium'),
                         args=['--no-sandbox','--disable-gpu','--single-process','--no-zygote'])
    p=b.new_page(viewport={'width':390,'height':844})
    errors=[]
    p.on('pageerror',lambda e: errors.append(str(e)))
    p.route('http://bench/**',serve)
    p.goto('http://bench/')
    print(p.evaluate("""async()=>{
      const {createMatch}=await import('/prototype/js/match.js');
      const {FIELD}=await import('/prototype/js/config.js');
      const {GameRenderer}=await import('/prototype/js/renderer.js');
      const canvas=document.createElement('canvas'),renderer=new GameRenderer(canvas);
      const c=renderer.ctx, arc=c.arc.bind(c), stroke=c.stroke.bind(c);
      let radius,strokes=[];
      c.arc=(x,y,r,...args)=>{radius=r;arc(x,y,r,...args)};
      c.stroke=()=>{strokes.push(radius+c.lineWidth/2);stroke()};
      return ['1v1','3v3'].map(format=>{
        const {players,ball}=createMatch(format,true).arena;
        renderer._drawPlayer(c,players[0],0,false);
        const outer=strokes.at(-1);
        renderer._drawBall(c,ball);
        if(!players.every(p=>p.r===outer)||ball.r!==strokes.at(-1))throw Error('outline');
        return [format,outer,outer/FIELD.width,ball.r,ball.r/FIELD.width];
      });
    }"""))
    p.goto(Path('Detail.html').resolve().as_uri())
    assert p.evaluate("""()=>{
      play(false);
      if(document.body.scrollWidth>390 || trials.length!==6 ||
        trials.filter(([a,b])=>a===b).length!==1)return false;
      const [a,b]=document.querySelectorAll('canvas');
      const c=a.getContext('2d'), arc=c.arc.bind(c), stroke=c.stroke.bind(c);
      let radius,strokes=[];
      c.arc=(x,y,r,...args)=>{radius=r;arc(x,y,r,...args)};
      c.stroke=()=>{strokes.push(radius+c.lineWidth/2);stroke()};
      for(const scene of ['release','pair','three','ball']){
        $('scene').value=scene;$('scene').onchange();
        $('hit').click();if(frame!==scenes[scene][2])return false;
        $('prev').click();$('step').click();if(frame!==scenes[scene][2])return false;
        const modes=scene==='ball'?Object.keys(passes):keys;
        for(const t of [frame,+$('seek').min,+$('seek').max]){
          for(const mode of modes){
            strokes=[];draw(a,mode,t);
            if(strokes.slice(scene==="ball"?3:2).some((r,i)=>Math.abs(r-(scene==="ball"&&i===2?15.5:35.7))>1e-5))return false;
          }
          draw(a,modes[0],t);draw(b,modes[0],t);
          if(a.toDataURL()!==b.toDataURL())return false;
        }
      }
      if(votes.length||document.querySelector('footer').offsetWidth)return false;
      $('scene').value='pair';$('scene').onchange();
      const options=Array.from($('choice').options,o=>o.value);
      for(let i=0;i<trials.length;i++){
        $('choice').selectedIndex=i%4;$('next').click();
      }
      return done && votes.every((v,i)=>v===options[i%4]&&$('result').textContent.includes(v));
    }"""
    )
    assert not errors,errors
    b.close()
