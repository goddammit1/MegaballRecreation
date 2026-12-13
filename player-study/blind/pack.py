import base64,gzip,json,shutil,tempfile,subprocess
from pathlib import Path
from baseline import copy_engine
here=Path(__file__).resolve().parent
root=here.parents[1]
def simulate(work,clips,save=False):
    copy_engine(work)
    subprocess.run(['git','apply',str(here/'arena.patch')],cwd=work,check=True)
    subprocess.run(['git','apply',str(here/'round2.patch')],cwd=work,check=True)
    subprocess.run(['git','apply',str(here/'pinch.patch')],cwd=work,check=True)
    if any(c[3]=='ice' for c in clips):
        file=work/'lab/physics.js'
        code=file.read_text(encoding='utf8')
        assert code.count('const DAMPING = 1.33;')==1
        code=code.replace('const DAMPING = 1.33;', 'let DAMPING = 1.33;')
        code=code.replace('const api = {','const api = { setDrag(d){ DAMPING=d; },')
        file.write_text(code,encoding='utf8')
    if any(c[3]=='slip' for c in clips):
        subprocess.run(['git','apply',str(here/'slip.patch')],cwd=work,check=True)
    if any(c[3]=='transfer' for c in clips):
        subprocess.run(['git','apply',str(here/'transfer.patch')],cwd=work,check=True)
        subprocess.run(['git','apply',str(here/'pulse.patch')],cwd=work,check=True)
    shutil.copy(here/'wall_control.mjs',work)
    shutil.copy(here/'press.mjs',work)
    shutil.copy(here/'record.mjs',work)
    subprocess.run(['node','record.mjs',json.dumps(clips)]+(['save'] if save else []),cwd=work,check=True)

clips=[
    (114,498,900,'soft'),
    (118,106,900,'grip'),
    (101,557,900,'both'),
    (109,270,900,'grip'),
    (108,276,900,'soft'),
    (116,490,900,'both'),
]

wall_clips=[
    (302,0,900,'pinch'),
    (228,52,900,'angle'),
    (308,60,900,'pinch'),
    (216,350,900,'angle'),
]

drive_clips=[(382,0,900,'drive'),(393,400,900,'drive'),
             (415,100,900,'drive'),(450,300,900,'drive')]

impulse_clips=[(522,160,900,'transfer',175),(512,334,900,'transfer',175),
               (519,136,900,'transfer',175),(526,12,900,'transfer',175),
               (564,152,900,'transfer',175),(570,358,900,'transfer',175)]

mid_clips=[(619,0,900,'slip',70),(618,0,900,'slip',70),
           (621,0,900,'slip',70),(664,100,900,'slip',70)]

loose_clips=[(87371284,0,900,'ice',65),(3698679952,0,900,'lag',105),
             (58247827,0,900,'lag',135),(203865112,0,900,'ice',65),
             (640,0,900,'counter',62),(648,0,900,'counter',62)]

def build(work,clips=clips,wall=False,drive=False,impulse=False,mid=False,loose=False):
    simulate(work,clips,True)
    tapes=[]
    for seed,start,length,kind,*focus in clips:
        a,b=json.loads((work/f'{seed}.json').read_bytes())
        assert len(a)==len(b)==length and a[:30]==b[:30] and a[720]!=b[720]
        tapes.append(dict(kind=kind,start=start,frames=[a,b],**({"focus":focus[0]} if focus else {})))
    payload=json.dumps(tapes,separators=(',',':'),allow_nan=False).encode()
    encoded=base64.b64encode(gzip.compress(payload,compresslevel=5,mtime=0)).decode()
    # Bundle only the presentation modules. Playback needs no local server.
    modules=['const DT=1/60;']
    for name in ['config','theme','renderer']:
        lines=(work/f'prototype/js/{name}.js').read_text(encoding='utf8').splitlines()
        modules.extend(line for line in lines if not line.startswith('import '))
    html=(here/'viewer.in').read_text(encoding='utf8')
    if wall:
        html=html.replace('contact-3v3-round2-v1','contact-wall-v1').replace('РЎРµСЂРёСЏ 2','РЈ Р±РѕСЂС‚Р°').replace('СЃРµСЂРёСЏ 2','Сѓ Р±РѕСЂС‚Р°')
        html=html[:html.index('<option>1 В·')]+'''<option>1 В· Р’РµСЂС…РЅСЏСЏ Р±СЂРѕРІРєР°</option><option>2 В· Р›РµРІС‹Р№ СѓРіРѕР»</option>
<option>3 В· Р‘РѕСЂСЊР±Р° РІ С†РµРЅС‚СЂРµ Сѓ Р±РѕСЂС‚Р°</option><option>4 В· РџСЂР°РІС‹Р№ СѓРіРѕР»</option>'''+html[html.index('</select>'):]
        html=html.replace('РёР· 6','РёР· 4').replace('Р§С‚Рѕ Р±Р»РёР¶Рµ Рє СЂРµС„РµСЂРµРЅСЃСѓ?', 'Р“РґРµ Р±РѕСЂСЊР±Р° РїР»Р°РІРЅРµРµ?')
        html=html[:html.index('   const labels=')]+'''   const labels=kind==='angle'?['РїСЂСЏРјРѕР№ РЅР°Р¶РёРј','СЃРјРµРЅР° СѓРіР»Р° Р·Р°С…РѕРґР°']:['РѕР±С‹С‡РЅС‹Р№ РїСЂРёС‘Рј','РїРѕРґР°С‚Р»РёРІС‹Р№ РєРѕРЅС‚Р°РєС‚ СЃ РјСЏС‡РѕРј'];
'''+html[html.index('   if(order[i])'):]
    output='Wall-AB.html' if wall else 'Contact-AB.html'
    if drive:
        output='Pressure-AB.html'
        html=html.replace('contact-3v3-round2-v1','pressure-3v3-v1').replace('Серия 2','Зажатый мяч').replace('серия 2','зажатый мяч')
        html=html[:html.index('<option>1 ·')]+'''<option>1 · Из центра</option><option>2 · Левый фланг</option>
<option>3 · Справа у линии</option><option>4 · Подбор слева</option>'''+html[html.index('</select>'):]
        html=html.replace('из 6','из 4').replace('Что ближе к референсу?', 'Где борьба ближе к видео?')
        html=html[:html.index('   const labels=')]+'''   const labels=['обычное управление','встречный нажим'];
'''+html[html.index('   if(order[i])'):]
        html=html.replace('<select id="speed"', '<button id="contest">К борьбе</button><select id="speed"')
        html=html.replace('function select(i){', '''$('contest').onclick=()=>{
  cursor=[207,217,202,226][episode]-60;last=0;playing=true;draw();
};
function select(i){''')
        html=html.replace('</header>',(here/'reference.in').read_text(encoding='utf8')+'</header>')
        html=html.replace("function loop(now){","if(window.bindReferences)window.bindReferences(()=>{playing=false;draw()});\nfunction loop(now){")
    if impulse:
        output='Impulse-AB.html'
        html=html.replace('contact-3v3-round2-v1','kick-3v3-v1').replace('Серия 2','Повторные удары').replace('серия 2','повторные удары')
        titles=['Верхняя бровка','Левый нижний угол','Правый верхний угол','У средней линии','Левый верхний угол','Правый нижний угол']
        options=''.join(f'<option>{i} · {title}</option>' for i,title in enumerate(titles,1))
        html=html[:html.index('<option>1 ·')]+options+html[html.index('</select>'):]
        html=html[:html.index('   const labels=')]+'''   const labels=['обычный удар','распределённый импульс'];
'''+html[html.index('   if(order[i])'):]
        html=html.replace('<select id="speed"', '<button id="contest">К борьбе</button><select id="speed"')
        html=html.replace('function select(i){', '''$('contest').onclick=()=>{
  cursor=clips[episode].focus-60;last=0;playing=true;draw();
};
function select(i){''')
        ref=(here/'reference.in').read_text(encoding='utf-8-sig')
        ref=ref.replace('Рефери · верхняя бровка','Рефери · борьба за мяч').replace('Видео 1:33','Борт 1:33').replace('Видео 3:26','Борт 3:26')
        ref=ref.replace('<dialog','<button id="ref3">Угол 1:06</button><button id="ref4">Угол 1:59</button><dialog')
        ref=ref.replace(' function openClip(t)', ''' document.getElementById('ref3').onclick=()=>openClip(61);
 document.getElementById('ref4').onclick=()=>openClip(115);
 function openClip(t)''')
        html=html.replace('</header>',ref+'</header>')
        html=html.replace("function loop(now){","window.bindReferences(()=>{playing=false;draw()});\nfunction loop(now){")
    if mid or loose:
        output='Midfield-AB.html'
        html=html.replace('contact-3v3-round2-v1','midfield-3v3-v1').replace('Серия 2','В центре поля').replace('серия 2','в центре поля')
        html=html[:html.index('<option>1 ·')]+''.join(f'<option>Эпизод {i} из 4</option>' for i in range(1,5))+html[html.index('</select>'):]
        html=html.replace('из 6','из 4').replace('Что ближе к референсу?', 'Где мяч выходит естественнее?')
        html=html[:html.index('   const labels=')]+'''   const labels=['обычный контакт','скользящий контакт'];
'''+html[html.index('   if(order[i])'):]
        html=html.replace('<select id="speed"', '<button id="contest">К борьбе</button><select id="speed"')
        html=html.replace('function select(i){', '''$('contest').onclick=()=>{
  cursor=[15,5,7,90][episode];last=0;playing=true;draw();
};
function select(i){''')
        ref=(here/'reference.in').read_text(encoding='utf-8-sig')
        ref=ref.replace('верхняя бровка','центр поля').replace('1:33','0:50').replace('3:26','3:35').replace('openClip(89)','openClip(47)').replace('openClip(201)','openClip(211)')
        ref=ref.replace('<dialog','<button id="ref3">Видео 3:42</button><dialog').replace(' function openClip(t)'," document.getElementById('ref3').onclick=()=>openClip(219); function openClip(t)")
        html=html.replace('</header>',ref+'</header>')
        html=html.replace("function loop(now){","window.bindReferences(()=>{playing=false;draw()});\nfunction loop(now){")
    if loose:
        output='Loose-AB.html'
        html=html.replace('</style>', '''header button,footer select{padding:7px 8px}
footer select{max-width:125px}footer{font-size:14px;gap:6px}
@media(min-width:950px){body{width:min(100%,max(875px,calc((100vh - 300px)*1.78)))}}
</style>''')
        html=html[:html.index('<option>Эпизод 1')]+''.join(f'<option>Эпизод {i} из 6</option>' for i in range(1,7))+html[html.index('</select>'):]
        html=html.replace('из 4','из 6')
        html=html.replace('midfield-3v3-v1','loose-3v3-v2').replace('В центре поля','Свободный мяч').replace('в центре поля','свободный мяч')
        html=html.replace('[15,5,7,90]','[36,52,82,29,6,28]')
        html=html.replace("['обычный контакт','скользящий контакт']", "['контроль',({ice:'слабее торможение',lag:'задержка реакции',counter:'реже бьют навстречу'})[kind]]")
        html=html.replace('Где мяч выходит естественнее?', 'Переход ближе к видео')
        html=html.replace('<label>Сходство с игрой', '''<label>Ведение ближе к видео <select id="carry"></select></label>
<label>Сходство с игрой''')
        html=html.replace('const fits=', '''$('carry').innerHTML=$('vote').innerHTML;
const carries=saved?.carries??clips.map(()=>'');
const fits=''').replace('{order,votes,fits,episode}','{order,votes,fits,carries,episode}')
        html=html.replace("$('fit').value=fits[i];","$('fit').value=fits[i];$('carry').value=carries[i];")
        html=html.replace("$('vote').onchange=", "$('carry').onchange=$('vote').onchange=").replace("votes[episode]=$('vote').value;", "carries[episode]=$('carry').value;votes[episode]=$('vote').value;")
        html=html.replace("'. '+(votes[i]||'Без оценки')", "'. Переход — '+(votes[i]||'Без оценки')+', ведение — '+(carries[i]||'Без оценки')")
        html=html.replace("100vh - 255px","100vh - 300px")
        html=html.replace('Ведение ближе к видео','Контроль мяча').replace('Переход ближе к видео','Переход мяча')
        html=html.replace('<footer>', '<div style="margin-top:8px;color:#b8d2dc">Что ближе к видео? Оцените смену игрока и то, как легко мяч уходит из-под контроля.</div><footer>')
    (here/output).write_text(html.replace('GAME_MODULES','\n'.join(modules))
        .replace('GAME_DATA',encoded),encoding='utf8')

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        import sys
        wall='--wall' in sys.argv
        drive='--drive' in sys.argv
        if '--loose' in sys.argv:
            build(Path(tmp),loose_clips,loose=True)
        elif '--mid' in sys.argv:
            build(Path(tmp),mid_clips,mid=True)
        elif '--impulse' in sys.argv:
            build(Path(tmp),impulse_clips,impulse=True)
        else:
            build(Path(tmp),drive_clips if drive else wall_clips if wall else clips,wall,drive)
