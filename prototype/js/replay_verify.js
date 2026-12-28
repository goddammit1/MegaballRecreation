import {createArena} from './arena.js';
import {REPLAY_SCHEMA,replayState,stateHash,tickHash,sealReplay} from './replay_record.js';
function equal(a,b,msg){if(JSON.stringify(a)!==JSON.stringify(b))throw Error(msg);}
export async function verifyReplay(record,{requireIntegrity=true}={}) {
  if(record.schema!==REPLAY_SCHEMA||record.hz!==60)throw Error('unsupported replay schema');
  if(requireIntegrity){const sealed=await sealReplay(record);equal(sealed.integrity,record.integrity,'SHA256 integrity mismatch');}
  let arena=null,segment=-1,chain='811c9dc5',active=0,goals=[],checkpoints=0;
  for(const [n,row] of record.ticks.entries()){
    if(row.n!==n)throw Error('noncontiguous tick');
    if(row.segment!==segment){
      if(row.segment!==segment+1)throw Error('noncontiguous segment');
      segment=row.segment;
      const s=record.segments[segment];if(s.at!==n)throw Error('segment offset mismatch');
      arena=createArena(JSON.parse(JSON.stringify(s.initial)),s.options);
      equal(replayState(arena),s.state,'initial formation mismatch');
    }
    equal(stateHash(replayState(arena)),row.before,'before tick '+n);
    if(row.kind!=='step'&&row.kind!=='stepGoal')throw Error('invalid step type');
    const result=arena[row.kind](row.commands);
    equal(result??null,row.conceded,'goal mismatch '+n);
    if(result)goals.push({n,concedingTeam:result});
    if(row.kind==='step')active++;
    equal(active,row.active,'live tick '+n);
    equal(replayState(arena),row.after,'trajectory mismatch '+n);
    const event=arena.lastStepEvents;
    equal(event?.tick===arena.tick?JSON.parse(JSON.stringify(event)):null,row.physicalEvents,'physics event mismatch '+n);
    chain=tickHash(row,chain);equal(chain,row.chain,'chain mismatch '+n);
    if((n+1)%300===0){equal(record.checkpoints[checkpoints++],{n,chain,stateHash:stateHash(row.after)},'checkpoint mismatch '+n);}
  }
  equal(checkpoints,record.checkpoints.length,'checkpoint count');
  equal(chain,record.final.chain,'final chain');
  equal(active,record.final.liveTicks,'final live ticks');
  equal(record.ticks.length,record.final.totalTicks,'final ticks');
  equal(goals.map(g=>g.concedingTeam),record.final.goals.map(g=>g.concedingTeam),'final goals');
  return {verified:true,activeTicks:active,totalTicks:record.ticks.length,segments:segment+1,goals:goals.length,checkpoints};
}
