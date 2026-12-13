from pathlib import Path
import base64,gzip,json,os
from playwright.sync_api import sync_playwright
here=Path(__file__).resolve().parent
def read(name):
    src=(here/name).read_text(encoding='utf8')
    return json.loads(gzip.decompress(base64.b64decode(src.split("atob('")[1].split("'")[0])))
data=read('Isolate.html')
for a,b in zip(data,read('Flight.html'),strict=True):
    assert a['games']['weak']['players']==b['players']
    assert a['games']['weak']['balls']==[b['balls'][0],b['balls'][2]]
with sync_playwright() as pw:
    chrome=Path('C:/Program Files/Google/Chrome/Application/chrome.exe')
    browser=pw.chromium.launch(executable_path=os.getenv('CHROME',str(chrome) if chrome.exists() else None))
    page=browser.new_page(viewport={'width':1152,'height':768})
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.goto((here/'Isolate.html').as_uri())
    page.wait_for_selector('#m1[aria-pressed=true]',timeout=5000)
    assert page.input_value('#law')=='bounce'
    for i,clip in enumerate(data):
        page.select_option('#episode',index=i)
        for law,game in clip['games'].items():
            page.select_option('#law',value=law)
            assert page.evaluate("""idx=>{
              const s=document.getElementById('seek');
              const go=t=>{s.value=t;s.dispatchEvent(new Event('input'))};
              go(idx);
              const snap=i=>{
                document.getElementById('m'+i).click();
                return document.querySelector('canvas').toDataURL()
              };
              const different=snap(0)!==snap(1);
              if(+s.value!==idx)return false;
              go(899);
              return different;
            }""",next(j for j,(a,b) in enumerate(zip(*game['balls']))if abs(a[0]-b[0])+abs(a[1]-b[1])>250))
    page.select_option('#law',value='stock')
    page.click('#contest')
    page.click('#play')
    if os.getenv('PREVIEW'):page.screenshot(path=os.environ['PREVIEW'])
    for i,t in [(1,47),(2,219)]:
        page.click(f'#ref{i}')
        page.wait_for_function("t=>{const v=document.querySelector('#source');return v.currentTime>t+.1 && v.currentTime<t+10 && v.videoWidth>0}",arg=t,timeout=5000)
        page.click('#back')
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.body.scrollWidth<=390')
    assert not errors,errors
    browser.close()
