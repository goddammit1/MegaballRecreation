// Opt-in local replay observer. No network, disk IO, or physics mutation.
export const REPLAY_SCHEMA = 'megaball.commands60.v1';
export const PLAYER_FIELDS = ['id','team','x','y','vx','vy','stamina','charge','chargeConsumed','kickLock','sprintLocked','facingX','facingY','kickRing','role','rosterIndex'];
export const BALL_FIELDS = ['x','y','vx','vy','speed','r','lastKickTick','lastKickPlayerId','lastWallBounceTick','lastWallKickerId','lastTouchedBy'];
function jsonValue(v) { return JSON.parse(JSON.stringify(v,(_k,x)=>typeof x==='number'&&!Number.isFinite(x)?String(x):x)); }
function pick(o, fields){return fields.map(k=>o[k]===undefined?null:o[k]);}
export function replayState(arena) {
  return jsonValue({tick:arena.tick,players:arena.players.map(p=>pick(p,PLAYER_FIELDS)),ball:pick(arena.ball,BALL_FIELDS)});
}
function hashText(str, h=2166136261) { for(let i=0;i<str.length;i++){h^=str.charCodeAt(i);h=Math.imul(h,16777619)>>>0;}return h; }
export function stateHash(state) {return hashText(JSON.stringify(state)).toString(16).padStart(8,'0');}
export function tickHash(row, prior) { const {chain,...fields}=row;return hashText(JSON.stringify(fields),parseInt(prior,16)).toString(16).padStart(8,'0'); }
function context(m) {return jsonValue({phase:m.phase,score:m.score,remaining:m.remaining,delay:m.delay,overtime:m.overtime,overtimeTicks:m.overtimeTicks});}
export function createReplayRecorder(meta={}) {
  const record={schema:REPLAY_SCHEMA,hz:60,createdAt:new Date().toISOString(),meta:jsonValue(meta),playerFields:PLAYER_FIELDS,ballFields:BALL_FIELDS,events:[],segments:[],ticks:[],checkpoints:[],complete:false};
  let segment=-1,chain='811c9dc5',active=0,finished=false;
  function kickoff(match,arena){
    if(finished) return;
    if(arena.tick!==0) throw Error('replay kickoff must occur at arena tick zero');
    const initial=jsonValue(arena.players),state=replayState(arena);
    segment++;
    record.segments.push({id:segment,at:record.ticks.length,initial,state,options:{preventDoubleKick:meta.preventDoubleKick??true,...(meta.arenaOptions||{})},context:context(match)});
    record.events.push({kind:'kickoff',at:record.ticks.length,segment,context:context(match)});
  }
  function mark(kind,match,extra={}) {if(!finished)record.events.push({kind,at:record.ticks.length,segment,context:context(match),...jsonValue(extra)});}
  function boundary(kind,match,arena,inputs,input,sources,execute) {
    if(finished)return execute();
    if(segment<0)throw Error('replay recorder kickoff missing');
    const before=replayState(arena),commands=jsonValue(inputs);
    const requestedHuman=jsonValue(input??{});
    const result=execute();
    const after=replayState(arena);
    if(after.tick!==before.tick+1)throw Error('replay boundary did not advance exactly once');
    if(kind==='step')active++;
    const event=arena.lastStepEvents;
    // stepGoal intentionally publishes no fresh physical event; never reuse stale goal tick.
    const physicalEvents=event?.tick===after.tick?jsonValue(event):null;
    const row={n:record.ticks.length,segment,kind,active,context:context(match),commands,requestedHuman,sources:jsonValue(sources),before:stateHash(before),after,physicalEvents,conceded:result??null};
    row.chain=chain=tickHash(row,chain);
    record.ticks.push(row);
    if((row.n+1)%300===0)record.checkpoints.push({n:row.n,chain,stateHash:stateHash(after)});
    return result;
  }
  function finish(match,reason='finish') {
    if(finished)return record;
    mark(reason,match);
    record.complete=match.phase==='finished'&&reason==='finish';
    record.final={reason,context:context(match),liveTicks:active,totalTicks:record.ticks.length,chain,goals:jsonValue(match.goalsLog??[])};
    finished=true;
    return record;
  }
  function snapshot(match) {
    if(finished)return jsonValue(record);
    const copy=jsonValue(record);
    copy.complete=false;
    copy.final={reason:'snapshot',context:context(match),liveTicks:active,totalTicks:record.ticks.length,chain,goals:jsonValue(match.goalsLog??[])};
    copy.events.push({kind:'snapshot',at:record.ticks.length,segment,context:context(match)});
    return copy;
  }
  return {kickoff,boundary,mark,finish,snapshot,record};
}
export async function sealReplay(replay) {
  // Compute SHA-256 after play, not during 60 Hz simulation. Include each 300-tick block.
  const hash=async s=>Array.from(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))).map(v=>v.toString(16).padStart(2,'0')).join('');
  const blocks=[];
  for(let i=0;i<replay.ticks.length;i+=300)blocks.push({start:i,end:Math.min(i+299,replay.ticks.length-1),sha256:await hash(JSON.stringify(replay.ticks.slice(i,i+300)))});
  const payload={...replay};delete payload.integrity;
  return {...payload, integrity:{algorithm:'SHA-256',blocks,payloadSha256:await hash(JSON.stringify(payload))}};
}
export async function downloadReplay(replay) {
  const sealed=await sealReplay(replay);
  const url=URL.createObjectURL(new Blob([JSON.stringify(sealed)],{type:'application/json'}));
  const link=document.createElement('a');link.href=url;link.download='megaball-'+(replay.meta.source||'manual')+'-'+replay.createdAt.replace(/[:.]/g,'-')+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  return sealed;
}
