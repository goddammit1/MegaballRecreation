// Standalone 3v3 playtest. Uses the actual controller, arena, HUD and replay
// format. All modules and assets are embedded by pack.py, including H1.
import { createMatch } from '../../../prototype/js/match.js';
import { GameRenderer } from '../../../prototype/js/renderer.js';
import { displayBall, frameBall } from '../../../prototype/js/gameplay.js';
import { DT, physics } from '../../../prototype/js/arena.js';
import { seeded } from '../../../prototype/js/h1_controller.js';
import { make3v3Factory } from '../../../prototype/js/bots_3v3.mjs';
import { BOT_LABELS, BOT_TIERS } from '../../../prototype/js/bot_tiers.js';
import { createReplayRecorder, downloadReplay } from '../../../prototype/js/replay_record.js';

const $=id=>document.getElementById(id);
const qa=new URLSearchParams(location.search).get('automation')==='1';
const keys=new Set();
const canvas=$('canvas'),form=$('settings');
const renderer=new GameRenderer(canvas,'stadium');
for(const side of ['blue','red']){
  for(const tag of BOT_TIERS)$(side).add(new Option(BOT_LABELS[tag],tag));
  $(side).value='hard';
}
const bindings=['KeyW','KeyS','KeyA','KeyD','ArrowLeft','ArrowRight','ArrowUp','ArrowDown',
  'ShiftLeft','ShiftRight','Space','KeyE','KeyR'];
const manifest=JSON.parse($('proof').textContent);
let model,decoder,weights,easyWeights,bundle;
let state='setup',match=null,quick=false,release=false,last=0,elapsed=0,frame=null;
let exported=false,saving=false;

async function asset(id,sha) {
  const bytes=Uint8Array.from(atob($(id).textContent),c=>c.charCodeAt(0));
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const hex=Array.from(digest,x=>x.toString(16).padStart(2,'0')).join('');
  if(hex!==sha)throw Error('Повреждён файл '+id);
  return JSON.parse(new TextDecoder().decode(bytes));
}
function help(message=''){
  $('progress').textContent=message;
  $('progress').hidden=!message;
}
function clear(){
  keys.clear();quick=release=false;last=0;
  if(frame!=null)cancelAnimationFrame(frame);
  frame=null;
}
const isHuman=()=>form.elements.mode.value==='play';
function show(){
  const playing=state==='playing',setup=state==='setup',finished=state==='finished';
  $('screen').hidden=playing;
  $('top').hidden=!playing;
  form.hidden=!setup;
  $('break').hidden=playing||setup;
  if(!playing&&!setup){
    $('state').textContent=finished?'Матч завершён':'Пауза';
    $('result').textContent=match.score.blue+' : '+match.score.red;
    $('resume').textContent=finished?'Играть ещё':'Продолжить';
    $('restart').hidden=finished;
    $('restart').parentElement.style.gridTemplateColumns=finished?'1fr':'';
    $('save').hidden=!match.recorder;
    $('summary').hidden=!finished;
    if(finished){
      const goals=match.goalsLog;
      const best=match.getSummary().mvpId;
      const name=match.arena.players.find(p=>p.id===best)?.name;
      $('summary').textContent=goals.length?'Лучший игрок — '+name+' · Голов с ассистом — '+goals.filter(g=>g.assistId).length:'Ничья без голов';
    }
    $('resume').focus({preventScroll:true});
  }
  if(playing)canvas.focus({preventScroll:true});
}
function render(){
  if(!match)return;
  renderer.render({players:match.arena.players,ball:frameBall(match,elapsed),match,cameraDt:elapsed,
    time:match.arena.tick*DT,hideHud:state!=='playing'});
}
function canLeave(){
  return !match?.recorder || exported || confirm('Запись этого матча ещё не скачана. Выйти без сохранения?');
}
function start(){
  if(!weights||saving||!canLeave())return;
  clear();help();exported=false;
  const human=isHuman(),tags=[$('blue').value,$('red').value],seconds=Number(form.elements.duration.value);
  const seed=(qa?Number(new URLSearchParams(location.search).get('seed')):0)||crypto.getRandomValues(new Uint32Array(1))[0]||1;
  const recorder=$('record').checked?createReplayRecorder({
    source:qa?'synthetic':human?'manual':'spectator',format:'3v3',human,seconds,seed,botTags:tags,
    preventDoubleKick:true,physicsHz:60,policy:{...manifest,decisionHz:20}
  }):null;
  match=createMatch('3v3',human,seconds,seeded(seed),{
    recorder,botTags:tags,preventDoubleKick:true,
    botAssets:bundle,seed
  });
  elapsed=0;
  $('blueTag').textContent=(human?'Вы + ':'')+BOT_LABELS[tags[0]];
  $('redTag').textContent=BOT_LABELS[tags[1]]+(recorder?' · REC':'');
  renderer.updateCamera(match.arena);
  state='playing';show();render();frame=requestAnimationFrame(loop);
}
function toggle(){
  if(saving||!['playing','pause'].includes(state))return;
  const resume=state==='pause';
  match.recorder?.mark(resume?'resume':'pause',match);
  state=resume?'playing':'pause';
  clear();help();show();render();
  if(resume){exported=false;frame=requestAnimationFrame(loop);}
}
function loop(now){
  frame=null;
  if(state!=='playing')return;
  if(last)elapsed+=Math.min(.1,(now-last)/1000);
  last=now;
  const down=(a,b)=>keys.has(a)||keys.has(b);
  while(elapsed>=DT){
    const a=match.arena;
    const prev={x:a.ball.x,y:a.ball.y,tick:a.tick};
    match.step({x:+down('KeyD','ArrowRight')-down('KeyA','ArrowLeft'),
      y:+down('KeyS','ArrowDown')-down('KeyW','ArrowUp'),shift:down('ShiftLeft','ShiftRight'),
      charging:keys.has('KeyE'),quick,release});
    quick=release=false;
    const shown=displayBall(prev,match,DT,physics.DAMPING);
    renderer.updateCamera({players:match.arena.players,ball:shown},DT);
    elapsed-=DT;
    if(match.phase==='finished'){
      match.recorder?.finish(match);
      state='finished';clear();show();render();return;
    }
  }
  render();
  frame=requestAnimationFrame(loop);
}
form.addEventListener('change',()=>{$('start').textContent=isHuman()?'Играть':'Смотреть матч';});
form.addEventListener('submit',e=>{e.preventDefault();start();});
$('pause').onclick=toggle;
$('resume').onclick=()=>state==='finished'?start():toggle();
$('restart').onclick=start;
$('setup').onclick=()=>{
  if(saving||!canLeave())return;
  match=null;state='setup';exported=false;clear();help();show();preview();
  $('start').focus({preventScroll:true});
};
$('save').onclick=async()=>{
  if(!match?.recorder||saving)return;
  saving=true;$('save').disabled=true;help('Готовим запись…');
  try{
    await downloadReplay(match.recorder.snapshot(match));
    exported=true;help('Запись передана браузеру для скачивания.');
  }catch{help('Не удалось скачать запись. Попробуйте ещё раз.');}
  finally{saving=false;$('save').disabled=false;}
};
window.addEventListener('keydown',e=>{
  if(e.ctrlKey||e.altKey||e.metaKey)return;
  if(e.code==='Escape'){e.preventDefault();if(!e.repeat)toggle();return;}
  if(state!=='playing'||!bindings.includes(e.code))return;
  e.preventDefault();
  if(e.repeat||keys.has(e.code))return;
  if(e.code==='KeyR'){
    start();
    return;
  }
  keys.add(e.code);
  if(e.code==='Space')quick=true;
});
window.addEventListener('keyup',e=>{
  if(keys.delete(e.code)&&e.code==='KeyE'&&state==='playing')release=true;
});
window.addEventListener('blur',()=>{if(state==='playing')toggle();});
window.addEventListener('beforeunload',event=>{
  if(match?.recorder&&!exported){event.preventDefault();event.returnValue='';}
});
new ResizeObserver(render).observe($('pitch'));
function preview(){
  if(!bundle)return;
  const game=createMatch('3v3',false,120,seeded(10),{defenderRole:'bot',botAssets:bundle});
  renderer.updateCamera(game.arena);
  renderer.render({players:game.arena.players,ball:game.arena.ball,match:game,hideHud:true});
}
try{
  [model,decoder,weights,easyWeights]=await Promise.all([
    asset('model',manifest.modelSha),asset('decoder',manifest.decoderSha),
    asset('weights',manifest.hardSha),asset('easy',manifest.easySha)]);
  if(weights.base!==manifest.modelSha)throw Error('Несовместимая версия H1');
  bundle={model,decoder,manifest,hard:{weights,sha:manifest.hardSha},easy:{weights:easyWeights,sha:manifest.easySha}};
  make3v3Factory(['hard','easy'],false,1,bundle);
  preview();
  if(qa)window.hardQA=()=>({state,match,keys:[...keys],manifest});
  help();$('start').disabled=false;
}catch(e){weights=null;help('Не удалось загрузить модель. '+String(e));}
window.addEventListener('resize',()=>{if(!match)preview();});
