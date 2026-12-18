import { setTimeout as wait } from 'node:timers/promises';
import { claim, open, settle } from './outbox.mts';
import type { Claimed } from './outbox.mts';

const [file, url, label, group] = process.argv.slice(2);
const target=new URL(url);
if(target.hostname!=='127.0.0.1'||target.protocol!=='http:'||!target.port||!['A','B','R','S'].includes(label))
  throw Error('The worker requires its assigned local fixture configuration');
const lanes=group.split(',');
if(!lanes.length||lanes.some(lane=>!['fast','slow','control'].includes(lane)))throw Error('Invalid worker lane');
if(typeof process.send!=='function')throw Error('Run the workers through the fixture controller');

const db=open(file);
let finishing=false;
let resume:(()=>void)|undefined;
process.on('message',data=>{
  if(data==='stop') finishing=true;
  if(data==='continue-reclaim'&&resume)resume();
});
const emit=(kind:string, data:object={})=>process.send?.({kind,worker:label,...data});
const reveal=(job:Claimed)=>job.id.startsWith('control-');
const deadline=Date.now()+65000;

try {
  emit('ready');
  while(!finishing && Date.now()<deadline){
    const job=claim(db,lanes,label);
    if(!job){await wait(22);continue;}
    if(job.id==='control-crash'&&label==='R'&&job.attempts===2){
      await new Promise<void>(resolve=>{
        resume=resolve;
        emit('reclaimed',{jobId:job.id,attempt:job.attempts});
      });
    }
    if(reveal(job))emit('request',{jobId:job.id,attempt:job.attempts});
    let result:{kind:string;receipt?:number}={kind:'transport_timeout'};
    let code=0;
    try {
      const response=await fetch(new URL('/deliver',target),{
        method:'POST',headers:{'Content-Type':'application/json','X-Fixture-Worker':label},
        body:JSON.stringify({tenant:job.tenant,eventKey:job.event_key,sku:job.sku,units:job.units}),
        signal:AbortSignal.timeout(1250),redirect:'error',
      });
      code=response.status;
      result=await response.json() as typeof result;
    } catch {
      result={kind:'transport_timeout'};
    }
    if(job.id==='control-crash'&&label==='A'&&job.attempts===1&&code===200&&result.kind==='applied'){
      emit('ack_gate',{jobId:job.id,attempt:job.attempts,code,outcome:result.kind,receipt:result.receipt});
      // Deliberately leave the persisted lease in flight until the controller
      // terminates this process. There is no path from this gate to settle.
      await wait(60000);
      throw Error('The fixture did not terminate the interrupted worker');
    }
    const changed=settle(db,job,code,result.kind);
    emit('settled',{jobId:reveal(job)?job.id:undefined,attempt:job.attempts,code,outcome:result.kind,changed});
  }
  if(!finishing)throw Error('Worker exceeded the bounded test duration');
} finally {
  db.close();
  process.disconnect?.();
}
