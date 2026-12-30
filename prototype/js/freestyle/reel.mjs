import { GameRenderer } from '../renderer.js';

// Miniature, silent review of recorded positions. The still camera includes
// the whole move, so a change of heading is visible even in close-up.
export function createReel(items) {
  const $ = id => document.getElementById(id);
  const canvas = $('clip'), renderer = new GameRenderer(canvas);
  const ctx=renderer.ctx, seek=$('seek');
  const backdrop = document.createElement('canvas');
  backdrop.width=1880; backdrop.height=1080;
  const pitch=backdrop.getContext('2d');
  pitch.translate(125,135);
  renderer._drawPitch(pitch);
  renderer._drawGoals(pitch,false);

  let index=0, playing=!matchMedia('(prefers-reduced-motion: reduce)').matches;
  let visible=false, speed=.5, time=0, last=0, frame=0, zoom=true;
  let alternate = false;
  const item = () => alternate ? items[index].other : items[index];
  const duration = () => (item().frames.length-1)/item().hz;
  const pad = x => String(x).padStart(2,'0');
  const bound = (x,lo,hi) => Math.min(hi,Math.max(lo,x));

  function paint() {
    if (!visible || !canvas.clientWidth) return;
    const {actor, frames, hz, hits, hit} = item();
    const dpr = Math.min(2,window.devicePixelRatio || 1);
    const w=Math.round(canvas.clientWidth*dpr), h=Math.round(canvas.clientHeight*dpr);
    if (canvas.width!==w || canvas.height!==h) { canvas.width=w; canvas.height=h; }
    const bx=frames.map(f=>f[12]), by=frames.map(f=>f[13]);
    const compare=items[index].other;
    const both=compare ? items[index].frames.concat(compare.frames) : frames;
    const boundsX=compare ? both.map(f=>f[12]) : bx, boundsY=compare ? both.map(f=>f[13]) : by;
    const loX=Math.min(...boundsX), hiX=Math.max(...boundsX), loY=Math.min(...boundsY), hiY=Math.max(...boundsY);
    const view=zoom ? Math.min(1830,Math.max(1080,hiX-loX+340,(hiY-loY+218)*w/h)) : 1850;
    const scale=w/view, halfHeight=h/scale/2;
    const cx=bound((loX+hiX)/2,view/2-940,940-view/2);
    const cy=bound((loY+hiY)/2,halfHeight-540,540-halfHeight);
    const at=Math.min(time*hz,frames.length-1), k=Math.floor(at), next=Math.min(k+1,frames.length-1);
    const pose=frames[k].map((x,i)=>x+(at-k)*(frames[next][i]-x));
    ctx.setTransform(scale,0,0,scale,w/2-cx*scale,h/2-cy*scale);
    ctx.drawImage(backdrop,-940,-540);
    ctx.save();
    ctx.lineJoin='round';
    ctx.lineCap='round';
    ctx.beginPath();
    for(let j=0;j<=k;j++)ctx.lineTo(bx[j],by[j]);
    ctx.lineTo(pose[12],pose[13]);
    ctx.strokeStyle='#17442d88';ctx.lineWidth=11;ctx.stroke();
    ctx.strokeStyle='#ffe14b';ctx.lineWidth=5;ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(pose[12],pose[13]);
    for(let j=next;j<frames.length;j++)ctx.lineTo(bx[j],by[j]);
    ctx.setLineDash([6,13]);
    ctx.lineWidth=5;ctx.strokeStyle='#093932aa';ctx.stroke();
    ctx.restore();
    for(let i=0;i<6;i++) {
      const x=pose[2*i], y=pose[2*i+1];
      const a=i===actor, flash=(at-((hits??[hit]).findLast(t=>t<=at)??-hz))/hz;
      if(a) {
        ctx.beginPath();ctx.arc(x,y,45,0,Math.PI*2);
        ctx.strokeStyle='#443600b8';ctx.lineWidth=10;ctx.stroke();
        ctx.strokeStyle='#ffeb5a';ctx.lineWidth=6;ctx.stroke();
      }
      renderer._drawPlayer(ctx,{x,y,r:35.5,name:'',presetId:['kerzhakov','buffon','dida'][i%3],
        team:i<3?'blue':'red',facingX:i<3?1:-1,facingY:0,
        strikeFlash:a && flash>=0 && flash<.18 ? {progress:flash/.18,kind:'normal'} : null
      },time,false);
    }
    renderer._drawBall(ctx,{x:pose[12],y:pose[13],r:15.5});
    ctx.translate(-815,-405);
    renderer._drawGoals(ctx,true);
    seek.value=Math.round(at/(frames.length-1)*1000);
    seek.style.setProperty('--at',seek.value/10+'%');
  }

  function tick(now) {
    frame=0;
    if (!visible || !playing || document.hidden) return;
    if (last) time+=Math.min(.1,(now-last)/1000)*speed;
    last=now;
    if (time>duration()+.38) time=0;
    paint();
    frame=requestAnimationFrame(tick);
  }
  function refresh() {
    cancelAnimationFrame(frame);
    $('play').textContent=playing?'Ⅱ':'▶';
    $('play').setAttribute('aria-label',playing?'Пауза в эпизоде':'Воспроизвести эпизод');
    $('plus').style.display=zoom?'none':'';
    last=0;
    paint();
    if (visible && playing && !document.hidden) frame=requestAnimationFrame(tick);
  }
  function show(n,swap=false) {
    index=(n+items.length)%items.length;
    alternate=swap && !alternate;
    if (!swap) time=playing?0:item().hit/item().hz;
    else if (playing) time=Math.max(0,items[index].hit/item().hz-.36);
    $('caption').textContent=item().title;
    $('note').textContent=item().note;
    $('source').textContent=item().source;
    $('count').textContent=pad(index+1)+' / '+pad(items.length);
    $('clips').value=String(index);
    $('switch').hidden=!items[index].other;
    $('switch').textContent=alternate?'Показать H1':'Показать F1';
    refresh();
  }
  items.forEach((v,i)=>$('clips').add(new Option(pad(i+1)+' · '+v.title,String(i))));
  $('clips').onchange=e=>show(Number(e.target.value));
  $('switch').onclick=()=>show(index,true);
  $('prev').onclick=()=>show(index-1);
  $('next').onclick=()=>show(index+1);
  $('play').onclick=()=>{playing=!playing;refresh();};
  $('speed').onclick=()=>{
    speed = speed === .5 ? 1 : speed === 1 ? .25 : .5;
    $('speed').textContent=speed===1?'1×':speed===.5?'½×':'¼×';
  };
  $('zoom').onclick=()=>{zoom=!zoom;refresh();};
  seek.oninput=()=>{playing=false;time=(seek.value/1000)*duration();refresh();};
  new ResizeObserver(paint).observe(canvas);
  document.addEventListener('visibilitychange',refresh);
  show(0);
  return active => {visible=active;refresh();};
}
