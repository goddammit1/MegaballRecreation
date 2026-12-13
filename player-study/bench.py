"""Run from player-study after compiling fast.so. In-memory probes only."""
import base64, os
import pandas as pd
from playwright.sync_api import sync_playwright
from refine import circle,lib,c,np,Path

def patch(src,old,new):
    assert src.count(old)==1,old
    return src.replace(old,new)

def serve(route):
    path=route.request.url.split('http://bench/')[1]
    if not path:
        return route.fulfill(content_type='text/html',body='<html></html>')
    src=(Path('..')/path).read_text()
    if path=='prototype/js/arena.js':
        src=patch(src,'return { players, ball, step','return { state, players, ball, step')
    if path=='lab/physics.js':
        src=patch(src,'ball.velocity[hit] *=','''const finishWall=record('bounce',ball,{
          id:'wall'+hit,position:ball.position.map((x,i)=>i===hit?(x<extents[i]/2?0:extents[i]):x),velocity:[0,0]});
      ball.velocity[hit] *=''')
        src=patch(src,'state.rebounds++;','state.rebounds++; finishWall();')
        src=patch(src,'const kickNormal =',"""const finishKick=record('kick',ball,player);
      const kickNormal =""")
        src=patch(src,'kickNormal[axis] * strength;','kickNormal[axis] * strength; finishKick();')
        src=patch(src,'contacts.push({ da, db,','''contacts.push({
            done:record('solve',a,b,pass,bounce,impulse), da, db,''')
        src=patch(src,'      }\n    }\n  }\n\n  // Arena bodies',
                  '      }\n      for(const c of contacts)c.done();\n    }\n  }\n\n  // Arena bodies')
    route.fulfill(content_type='text/javascript',body=src)

a=pd.read_csv('approach.csv').merge(pd.read_csv('events.csv'),on='id',suffixes=('','_event'))
with sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROME'),args=['--no-sandbox'])
    page=browser.new_page()
    page.route('**/*',serve)
    page.goto('http://bench/')
    frames=[]
    for i in range(0,len(a),4):
        result=page.evaluate(Path('bench.js').read_text(),a.iloc[i:i+4].fillna(0).to_dict('records'))
        frames.extend(result['frames'])
    browser.close()
ticks=pd.DataFrame(result['ticks'],columns='scene tick ball_x ball_y ball_vx ball_vy player_x player_y player_vx player_vy rebounds'.split())
ticks.round(7).to_csv('bench_ticks.csv',index=False)
assert ticks.query('scene=="pin"').ball_y.max()-ticks.query('scene=="pin"').ball_y.min()<1e-6
assert ticks.query('scene=="pin"').rebounds.max()==0
cols='scene tick kind a b pass e impulse d0 ax0 ay0 bx0 by0 d1 ax1 ay1 bx1 by1'.split()
log=pd.DataFrame(result['log'],columns=cols)
print(log.groupby(['scene','kind']).size(),log.query('scene!="pin"').head(12).round(3))
log.round(7).to_csv('contacts.csv',index=False)
assert len(log.query('scene=="pin" and kind=="bounce"'))==0
assert list(log.query('scene=="chain"').kind)==['kick','solve','bounce']
hit=log.query('scene=="still" and kind=="solve"').iloc[0]
assert np.isclose(hit.ay1/hit.ay0,2/15) and np.isclose(hit.ay1+2*hit.by1,hit.ay0)
im=np.full((1080,1920,3),(91,223,166),np.uint8)
buf=np.empty((14,3),np.int32)
rows=[]
for eid,k,points,png in frames:
    im[400:656,800:1056]=c.imdecode(np.frombuffer(base64.b64decode(png),np.uint8),1)
    n=lib.seeds(im.ctypes.data,buf.ctypes.data,35.7)
    found=[circle(im,int(x),int(y),s,35.7) for x,y,s in buf[:n] if abs(s)>=14]
    pts=np.array(points)+[800,400]
    v=pts[1]-pts[0]
    row=[eid,k,*v,np.linalg.norm(v)]
    matches=[]
    for p in pts:
        matches.extend(q for q in found if q and np.linalg.norm(q[:2]-p)<8)
    if len(matches)==2:
        u=np.subtract(matches[1][:2],matches[0][:2])
        row.extend([*u,np.linalg.norm(u),min(q[4] for q in matches),sum(q[3] for q in matches)])
    rows.append(row)
tracks=pd.DataFrame(rows,columns='id tick x y d mx my md support sumR'.split())
tracks.round(5).to_csv('bench_frames.csv',index=False)
print(tracks.describe())
