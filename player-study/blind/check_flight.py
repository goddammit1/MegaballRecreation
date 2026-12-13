from pathlib import Path
from playwright.sync_api import sync_playwright
import os,json,gzip,base64,numpy as np
file=Path(__file__).with_name('Flight.html')
data=json.loads(gzip.decompress(base64.b64decode(file.read_text(encoding='utf8').split("atob('")[1].split("'")[0])))
for c in data:
    xy=np.array(c['balls'])/100
    assert xy.shape==(3,900,2) and len(c['players'])==900
    offsets=np.linalg.norm(xy[1:]-xy[0],axis=2)
    assert np.max(offsets)<=8.02
    print(c['focus'],np.round(np.max(offsets,axis=1),1),np.sum(offsets>2,axis=1))
with sync_playwright() as pw:
    chrome=Path('C:/Program Files/Google/Chrome/Application/chrome.exe')
    browser=pw.chromium.launch(executable_path=os.getenv('CHROME',str(chrome) if chrome.exists() else None))
    page=browser.new_page(viewport={'width':1152,'height':768})
    errors=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.goto(file.resolve().as_uri())
    page.wait_for_selector('#m0[aria-pressed=true]')
    for i,c in enumerate(data):
        page.select_option('#episode',index=i)
        page.click('#contest')
        page.click('#play')
        assert c['focus']-60<=int(page.input_value('#seek'))<c['focus']
        page.evaluate("""t=>{const s=document.querySelector('#seek');s.value=t;s.dispatchEvent(new Event('input'))}""",c['focus'])
        for j in range(3):
            page.keyboard.press(str(j+1))
            assert page.get_attribute('#m'+str(j),'aria-pressed')=='true'
            assert int(page.input_value('#seek'))==c['focus']
        page.click('#prev');page.click('#next')
        assert int(page.input_value('#seek'))==c['focus']
    if os.getenv('PREVIEW'):page.screenshot(path=os.environ['PREVIEW'])
    for i,t in [(1,47),(2,219)]:
        page.click(f'#ref{i}')
        page.wait_for_function("t=>{const v=document.querySelector('#source');return v.currentTime>t+.1 && v.currentTime<t+10 && v.videoWidth>0}",arg=t,timeout=5000)
        page.click('#back')
    page.check('#effects');page.uncheck('#effects')
    page.set_viewport_size({'width':390,'height':844})
    assert page.evaluate('document.body.scrollWidth<=390')
    assert not errors,errors
    browser.close()
