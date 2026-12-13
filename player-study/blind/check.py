"""Exercise the stand-alone replays with local, in-memory test answers."""
import os,sys
impulse="--impulse" in sys.argv
wall="--wall" in sys.argv
drive="--drive" in sys.argv
loose="--loose" in sys.argv
mid="--mid" in sys.argv or loose
count=4 if wall or drive or (mid and not loose) else 6
from pathlib import Path
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
    chrome=Path('C:/Program Files/Google/Chrome/Application/chrome.exe')
    browser=pw.chromium.launch(executable_path=os.getenv('CHROME',str(chrome) if chrome.exists() else None))
    page=browser.new_page(viewport={'width':1152,'height':768})
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.goto(Path(__file__).with_name('Loose-AB.html' if loose else 'Midfield-AB.html' if mid else 'Impulse-AB.html' if impulse else 'Pressure-AB.html' if drive else 'Wall-AB.html' if wall else 'Contact-AB.html').resolve().as_uri())
    page.wait_for_timeout(800)
    assert not errors,errors
    page.wait_for_selector('#a[aria-pressed=true]')
    page.click('#play')
    assert int(page.input_value('#seek'))>0
    if drive or impulse or mid:
        page.click('#contest')
        assert (15 if mid else 115)<=int(page.input_value('#seek'))<207
        for i,t in [(1,47),(2,211),(3,219)] if mid else [(1,89),(2,201)]+([(3,61),(4,115)] if impulse else []):
            page.click(f'#ref{i}')
            page.wait_for_function("t=>{const v=document.querySelector('#source');return v.currentTime>t+.1 && v.currentTime<t+10 && v.videoWidth>0}",arg=t,timeout=5000)
            page.click('#back')
            assert page.inner_text('#play')=='Пуск'
    for i in range(count):
        page.select_option('#episode',index=i)
        assert page.evaluate("""()=>{
          const seek=document.querySelector('#seek');
          const snap=(t,id)=>{
            seek.value=t;seek.dispatchEvent(new Event('input'));
            document.getElementById(id).click();
            return document.querySelector('canvas').toDataURL();
          };
          return snap(0,'a')===snap(0,'b') && snap(720,'a')!==snap(720,'b') && seek.value==='720';
        }""")
        page.select_option('#vote',index=i%4+1)
        if loose:page.select_option('#carry',index=(i+1)%4+1)
        page.select_option("#fit" ,index=i%3+1)
    if os.getenv('PREVIEW'):page.screenshot(path=os.environ['PREVIEW'])
    page.click('#next')
    result=page.inner_text('#result')
    assert len(result.splitlines())==count and page.is_visible('#copy')
    page.reload()
    page.wait_for_selector('#a[aria-pressed=true]')
    assert page.input_value('#vote')==('Не различаю' if count==4 else 'B')
    page.click('#next')
    assert page.inner_text('#result')==result
    if loose:assert page.input_value('#carry')=='Ни один'
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.body.scrollWidth<=390')
    page.select_option('#episode',index=0)
    page.evaluate("""()=>{const seek=document.querySelector('#seek');
       seek.value=892;seek.dispatchEvent(new Event('input'));document.querySelector('#play').click()}""")
    page.wait_for_selector('#b[aria-pressed=true]',timeout=3000)
    assert int(page.input_value('#seek'))<180
    if os.getenv('ALL_FRAMES'):
        page.evaluate('''()=>{
          const seek=document.querySelector('#seek'),episode=document.querySelector('#episode');
          for(let i=0;i<episode.options.length;i++){
            episode.selectedIndex=i;episode.dispatchEvent(new Event('change'));
            for(const id of ['a','b']){
              document.getElementById(id).click();
              for(let t=0;t<900;t++){
                seek.value=t;seek.dispatchEvent(new Event('input'));
              }
            }
          }
        }''')
    assert not errors,errors
    browser.close()
