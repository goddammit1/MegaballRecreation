import { createMatch } from '../match.js';
import { GameRenderer } from '../renderer.js';
import { displayBall } from '../gameplay.js';
import { DT, physics } from '../arena.js';
import { seeded } from '../h1_controller.js';
import { buildReplayPolicyMeta, load3v3Assets } from '../bots_3v3.mjs';
import { createReplayRecorder, downloadReplay } from '../replay_record.js';
import { makeTestFactory } from './factory.mjs';
import { createReel } from './reel.mjs';

const $ = id => document.getElementById(id);
const form = $('settings'), canvas = $('canvas');
const renderer = new GameRenderer(canvas,'stadium');
const titles = {
  F1:'F1 · Фристайл (Макс)',
  F1M:'F1 · Фристайл (Средний)',
  hard:'Hard · Сложный',
  H1:'H1 · Средний',
  easy:'Лёгкий'
};
const short = {
  F1:'F1 Макс',
  F1M:'F1 Средний',
  hard:'Hard',
  H1:'H1',
  easy:'Лёгкий'
};
const keys = new Set();
const controlKeys = ['KeyW','KeyS','KeyA','KeyD','ArrowLeft','ArrowRight','ArrowUp','ArrowDown',
  'ShiftLeft','ShiftRight','Space','KeyE','KeyR'];
const params = new URLSearchParams(location.search);
const space = document.documentElement.dataset.model==='space' ||
  (!document.getElementById('assets') && params.get('variant')==='space');
const modelDir = space ? './js/freestyle/space/' : './js/freestyle/';
if (space) {
  document.title='Мегабол · F1 Space';
  document.querySelector('header p').textContent='Мегабол · Space';
  titles.F1='F1 · Space';
  short.F1='F1 Space';
}
const test = params.get('automation')==='1';
let state='setup', assets, weights, mediumWeights, manifest, reel, match;
let elapsed=0, last=0, frame=0, quick=false, release=false, saved=false, saving=false;
let tags, seed;

const embedded = $('assets') ? JSON.parse($('assets').textContent) : null;
async function read(path) {
  if (embedded) {
    if (!embedded[path]) throw Error('Нет файла '+path);
    return Uint8Array.from(atob(embedded[path]), c=>c.charCodeAt(0));
  }
  const res=await fetch(path,{cache:'no-store'});
  if (!res.ok) throw Error(path+' '+res.status);
  return new Uint8Array(await res.arrayBuffer());
}
const parse = data => JSON.parse(new TextDecoder().decode(data));
async function verified(path,expected,json=true) {
  const bytes=await read(path);
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const sha=Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('');
  if (sha!==expected) throw Error('Изменилась версия '+path);
  return json ? parse(bytes) : bytes;
}
const human = () => form.elements.mode.value==='play';
function clear() {
  cancelAnimationFrame(frame);
  keys.clear();
  last=0; quick=release=false;
}
function render() {
  if (!match) return;
  renderer.render({match,players:match.arena.players,elapsed,time:match.arena.tick*DT,
    hideHud:state!=='playing',hideFinishedBanner:state==='finished'});
}
function display(next) {
  state=next;
  const setup=state==='setup', playing=state==='playing', finished=state==='finished';
  $('menu').hidden=playing;
  $('menu').classList.toggle('paused',!setup && !playing);
  $('lobby').hidden=!setup;
  $('break').hidden=playing || setup;
  $('gamebar').hidden=!playing;
  $('pitch').hidden=setup;
  $('progress').textContent='';
  reel?.(setup);
  if (playing) {
    canvas.focus({preventScroll:true});
  } else if (setup) {
    $('start').focus({preventScroll:true});
  } else {
    $('state').textContent=finished?'Матч завершён':'Пауза';
    $('result').textContent=match.score.blue+' : '+match.score.red;
    $('resume').textContent=finished?'Играть ещё':'Продолжить';
    $('restart').hidden=finished;
    $('save').hidden=!match.recorder;
    $('details').textContent=(match.human?'За синих':'Наблюдение')+' · Старт '+seed;
    $('resume').focus({preventScroll:true});
  }
  render();
}
function canLeave() {
  return !match?.recorder || saved || confirm('Выйти без сохранения записи матча?');
}
function start() {
  if (!weights || saving || !canLeave()) return;
  clear();
  tags=[$('blue').value,$('red').value];
  const seconds=Number(form.elements.duration.value), manual=human();
  seed=(test ? Number(params.get('seed')) : 0) || crypto.getRandomValues(new Uint32Array(1))[0] || 1;
  const policy=buildReplayPolicyMeta(tags,assets);
  const versions={...assets.versions};
  if (tags.includes('hard') && assets.hard) policy.hardSha=assets.hard.sha;
  if (tags.includes('F1') || tags.includes('F1M')) {
    if (tags.includes('F1')) {
      policy.freestyleSha=manifest.weights;
      versions[modelDir+'weights.json']=manifest.weights;
    }
    if (tags.includes('F1M') && manifest.mediumWeights) {
      policy.freestyleMediumSha=manifest.mediumWeights;
      versions[modelDir+'weights_medium.json']=manifest.mediumWeights;
    }
    if (space) policy.variant='F1 Space';
    Object.assign(versions,manifest.sources);
  }
  const f1Map = mediumWeights ? {F1:weights, F1M:mediumWeights} : {F1:weights};
  const recorder=$('record').checked ? createReplayRecorder({
    source:test?'synthetic':manual?'manual':'spectator',format:'3v3',human:manual,seconds,
    ranked:false,goldenGoal:false,defenderRole:'bot',seed,botTags:tags,preventDoubleKick:true,
    rng:{name:'xorshift32',controllerKickoffSeed:'seed + 101 * kickoffOrdinal (1-based)'},
    physicsHz:60,versions,policy
  }) : null;
  match=createMatch('3v3',manual,seconds,seeded(seed),{
    seed,botTags:tags,recorder,defenderRole:'bot',preventDoubleKick:true,
    controllerFactory:makeTestFactory(tags,manual,seed,assets,f1Map)
  });
  saved=false;
  elapsed=0;
  $('left').textContent=short[tags[0]];
  $('right').textContent=short[tags[1]];
  $('blueTag').textContent=(manual?'Вы + ':'')+short[tags[0]];
  $('redTag').textContent=short[tags[1]];
  $('rec').hidden=!recorder;
  renderer.updateMatch(match,match.arena.ball);
  display('playing');
  frame=requestAnimationFrame(loop);
}
function pause() {
  if (saving || !['playing','pause'].includes(state)) return;
  const resume=state==='pause';
  match.recorder?.mark(resume?'resume':'pause',match);
  clear();
  display(resume?'playing':'pause');
  if (resume) {
    saved=false;
    frame=requestAnimationFrame(loop);
  }
}
function step() {
  const a=match.arena, prev={x:a.ball.x,y:a.ball.y,tick:a.tick};
  const down=(a,b)=>keys.has(a) || keys.has(b);
  match.step({x:+down('KeyD','ArrowRight')-down('KeyA','ArrowLeft'),
    y:+down('KeyS','ArrowDown')-down('KeyW','ArrowUp'),shift:down('ShiftLeft','ShiftRight'),
    charging:keys.has('KeyE'),quick,release});
  quick=release=false;
  renderer.updateMatch(match,displayBall(prev,match,DT,physics.DAMPING),DT);
  if (match.phase==='finished') {
    match.recorder?.finish(match);
    clear();
    display('finished');
  }
}
function loop(now) {
  if (state!=='playing') return;
  if (last) elapsed+=Math.max(0,Math.min(.1,(now-last)/1000));
  last=now;
  while (elapsed>=DT) {
    elapsed-=DT;
    step();
    if (state!=='playing') return;
  }
  render();
  frame=requestAnimationFrame(loop);
}

form.onchange=() => { $('start').textContent=human()?'Начать матч':'Смотреть матч'; };
form.onsubmit=e=>{e.preventDefault();start();};
$('pause').onclick=pause;
$('resume').onclick=()=>state==='finished'?start():pause();
$('restart').onclick=start;
$('setup').onclick=()=>{
  if (!saving && canLeave()) {
    match=null; clear(); display('setup');
  }
};
$('save').onclick=async()=>{
  if (!match?.recorder || saving) return;
  saving=true;
  $('save').disabled=true;
  $('progress').textContent='Готовим запись…';
  try {
    await downloadReplay(match.recorder.snapshot(match));
    saved=true;
    $('progress').textContent='Запись передана браузеру для скачивания.';
  } catch {
    $('progress').textContent='Не удалось сохранить запись. Попробуйте ещё раз.';
  } finally { saving=false; $('save').disabled=false; }
};
window.addEventListener('keydown',e=>{
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.code==='Escape') {
    if (state==='playing' || state==='pause') {e.preventDefault(); if (!e.repeat) pause();}
    return;
  }
  if (state!=='playing' || !controlKeys.includes(e.code)) return;
  e.preventDefault();
  if (e.repeat || keys.has(e.code)) return;
  if (e.code==='KeyR') {start();return;}
  keys.add(e.code);
  if (e.code==='Space') quick=true;
});
window.addEventListener('keyup',e=>{
  if (keys.delete(e.code) && e.code==='KeyE' && state==='playing') release=true;
});
window.addEventListener('blur',()=>{if (state==='playing') pause();});
window.addEventListener('beforeunload',event=>{
  if (match?.recorder && !saved) {event.preventDefault();event.returnValue='';}
});
new ResizeObserver(render).observe($('pitch'));
try {
  manifest=parse(await read(modelDir+'manifest.json'));
  const loaders=[
    load3v3Assets(read),
    verified(modelDir+'weights.json',manifest.weights),
    manifest.mediumWeights ? verified(modelDir+'weights_medium.json',manifest.mediumWeights) : Promise.resolve(null),
    ...Object.entries(manifest.sources).map(([path,sha])=>verified(path,sha,false))
  ];
  [assets,weights,mediumWeights]=await Promise.all(loaders);
  if (weights.base!==assets.manifest.modelSha || manifest.base!==weights.base ||
      (mediumWeights && mediumWeights.base!==assets.manifest.modelSha))
    throw Error('Несовместимая версия H1');
  const f1Map=mediumWeights ? {F1:weights,F1M:mediumWeights} : {F1:weights};
  makeTestFactory(mediumWeights ? ['F1','F1M'] : ['F1','H1'],false,1,assets,f1Map);
  for (const id of ['blue','red']) {
    for (const [k,v] of Object.entries(titles)) {
      const ok = k==='F1' || (k==='F1M' && mediumWeights) || k==='H1' ||
        (k==='hard' ? !!assets.hard : assets.available[k]);
      if (ok) $(id).add(new Option(v,k));
    }
    $(id).value=id==='blue'?'F1':(assets.hard?'hard':'H1');
  }
  try {
    const clips=await verified(modelDir+'gallery.json',manifest.gallery);
    reel=createReel(clips);
    reel(true);
    $('status').textContent='';
  } catch (error) {
    console.warn(error);
    $('reel').hidden=true;
    $('status').textContent='Подборка недоступна. Можно начать матч.';
  }
  if (test) window.f1Test=()=>({state,match,seed,step});
  $('start').disabled=false;
} catch (error) {
  weights=null;
  $('status').textContent='Не удалось загрузить модель. '+error.message;
}
