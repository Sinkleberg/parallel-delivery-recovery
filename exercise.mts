import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fork, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { create, enqueue, settle, LEASE_MS } from './outbox.mts';
import type { Claimed, FixtureJob } from './outbox.mts';

const [dotnet, serverDll, outputDir, countArg] = process.argv.slice(2);
const count=Number(countArg);
if(!dotnet||!serverDll||!outputDir||!Number.isInteger(count)||count<16||count>3000)
  throw Error('Provide the local .NET executable, service DLL, fresh run directory and 16–3000 fixture records');
const output=resolve(outputDir);
await mkdir(output);
const queuePath=join(output,'outbox.db');
const servicePath=join(output,'receiver.db');
const queue=create(queuePath);
const epoch=performance.now();
const ms=()=>Math.round((performance.now()-epoch)*100)/100;
const children=new Set<ChildProcess>();
const pids=new Set<number>();
const expectedStops=new Set<ChildProcess>();
const notices:WorkerNotice[]=[];
const limitedLogs:string[]=[];
let backgroundProblem='';
let finalStats:Record<string,unknown>|undefined;
const counters={healthy:0};
type Special={jobId?:string;attempt?:number;code?:number;outcome?:string;receipt?:number;changed?:boolean};
type WorkerNotice=Special&{kind:string;worker:string;milliseconds:number;healthyCount:number};

function require(value:unknown,error:string):asserts value {if(!value)throw Error(error);}

function track(child:ChildProcess,label:string, service=false){
  children.add(child);
  if(!service && child.pid)pids.add(child.pid);
  child.stderr?.on('data',data=>{
    if(limitedLogs.length<40)limitedLogs.push(label+' '+String(data).slice(0,1000));
  });
  child.on('error',error=>{backgroundProblem=label+': '+error.message;});
  child.once('exit',(code,signal)=>{
    children.delete(child);
    if(!expectedStops.has(child))backgroundProblem=`${label} stopped unexpectedly (${code??signal})`;
  });
  return child;
}

function worker(label:string,lanes:string,url:string){
  const child=track(fork(fileURLToPath(new URL('./worker.mts',import.meta.url)),
                         [queuePath,url,label,lanes],{execArgv:['--no-warnings'],stdio:['ignore','ignore','pipe','ipc']}),`Worker ${label}`);
  child.on('message', raw=>{
    const message=raw as Omit<WorkerNotice,'milliseconds'|'healthyCount'>;
    if(message.kind==='settled'&&message.worker!=='S'&&message.changed&&message.code===200)counters.healthy++;
    if(message.kind!=='settled'||message.jobId)
      notices.push({...message,milliseconds:ms(),healthyCount:counters.healthy});
  });
  return child;
}

async function until<T>(test:()=>T|undefined,message:string, timeout=45000):Promise<T>{
  const ends=performance.now()+timeout;
  while(performance.now()<ends){
    if(backgroundProblem)throw Error(backgroundProblem);
    const done=test();
    if(done!==undefined)return done;
    await wait(25);
  }
  throw Error(message);
}

function keyed(jobId:string,event:string,attempt?:number){
  return notices.find(note=>note.jobId===jobId&&note.kind===event&&(attempt===undefined||note.attempt===attempt));
}

const staged:FixtureJob[]=[
  {id:'control-race-a',lane:'fast',tenant:'Harbor',eventKey:'EVT-RACE',sku:'00417',units:4},
  {id:'control-race-b',lane:'fast',tenant:'Harbor',eventKey:'EVT-RACE',sku:'00417',units:4},
  {id:'control-crash',lane:'control',tenant:'Harbor',eventKey:'EVT-CRASH',sku:'00418',units:7},
  {id:'control-conflict-first',lane:'fast',tenant:'Ridge',eventKey:'EVT-CONFLICT',sku:'00417',units:-3},
  {id:'control-conflict-altered',lane:'fast',tenant:'Ridge',eventKey:'EVT-CONFLICT',sku:'00417',units:99,
   dependency:'control-conflict-first'},
  {id:'control-slow',lane:'slow',tenant:'Drift',eventKey:'EVT-SLOW',sku:'00419',units:5},
  {id:'control-broken',lane:'slow',tenant:'Fallow',eventKey:'EVT-BROKEN',sku:'00420',units:11},
];
const ordinary:FixtureJob[]=Array.from({length:count},(_,offset)=>{
  const n=offset+1;
  const term=String(n).padStart(5,'0');
  return {id:`dispatch-${term}`,lane:'fast',tenant:n%2?'Ridge':'Harbor',
          eventKey:`EVT-${term}`,sku:String(417+n%7).padStart(5,'0'),units:(n%4?1:-1)*(1+n%10)};
});
for(const rows of [staged,ordinary])
  for(let i=0;i<rows.length;i+=64)enqueue(queue,rows.slice(i,i+64));

let receiverUrl='';
function rows(sql:string){
  const source=new DatabaseSync(servicePath,{readOnly:true});
  try {return source.prepare(sql).all();} finally {source.close();}
}
function digest(value:unknown){
  return createHash('sha256').update(JSON.stringify(value),'utf8').digest('hex');
}
function stocks(){
  const all=rows('SELECT tenant,event_key,sku,units FROM effects ORDER BY tenant,event_key');
  const stock=rows('SELECT tenant,sku,units FROM stock ORDER BY tenant,sku');
  return {effects:all.length,effectSha256:digest(all.map(x=>[x.tenant,x.event_key,x.sku,x.units])),
          stockSha256:digest(stock.map(x=>[x.tenant,x.sku,x.units]))};
}
function settled(){
  const row=queue.prepare(`SELECT count(*) AS unfinished FROM jobs WHERE state IN ('pending','retry','leased')`).get();
  return row?.unfinished===0?true:undefined;
}
async function stopWorker(child:ChildProcess,kill=false){
  expectedStops.add(child);
  if(child.exitCode!==null || child.signalCode!==null)return;
  const exited=once(child,'exit');
  if(kill) require(child.kill(),'Could not stop the owned worker');
  else child.send('stop');
  await Promise.race([exited,wait(3500,null,{ref:false}).then(()=>{throw Error('Owned worker did not exit');})]);
}

try {
  const service=track(spawn(dotnet,[serverDll,servicePath],{stdio:['ignore','pipe','pipe'],windowsHide:true}), 'Receiver',true);
  let buffer='';
  service.stdout?.on('data',data=>{
    buffer+=String(data);
    let end=buffer.indexOf('\n');
    while(end>=0){
      const line=buffer.slice(0,end).trim();
      buffer=buffer.slice(end+1);
      const match=/^READY (http:\/\/127\.0\.0\.1:[0-9]+)$/.exec(line);
      if(match)receiverUrl=match[1];
      end=buffer.indexOf('\n');
    }
  });
  await until(()=>receiverUrl||undefined,'The owned C# service did not become ready',8000);

  const a=worker('A','fast,control',receiverUrl);
  const b=worker('B','fast',receiverUrl);
  const s=worker('S','slow',receiverUrl);
  const ack=await until(()=>keyed('control-crash','ack_gate'), 'The controlled worker did not reach the post-commit ACK gate',10000);
  const old=queue.prepare(`SELECT id,tenant,event_key,sku,units,attempts,token,state
    FROM jobs WHERE id='control-crash'`).get() as unknown as (Claimed&{state:string});
  const persisted=rows(`SELECT receipt,units FROM effects WHERE tenant='Harbor' AND event_key='EVT-CRASH'`);
  require(old.token&&old.state==='leased'&&old.attempts===1&&persisted.length===1&&persisted[0].receipt===ack.receipt
          &&persisted[0].units===7,'The receiver commit or the interrupted local lease was absent');
  await stopWorker(a,true);
  const killed=ms();
  require(a.exitCode!==null||a.signalCode!==null,'The original worker process did not stop');

  const r=worker('R','control,fast',receiverUrl);
  const reloaded=await until(()=>keyed('control-crash','reclaimed',2),'Restarted worker did not reclaim the elapsed lease',10000);
  const renewed=queue.prepare(`SELECT state,token,worker FROM jobs WHERE id='control-crash'`).get();
  require(renewed?.state==='leased'&&renewed.worker==='R'&&renewed.token!==old.token,
          'Recovery did not own a new active lease');
  const rejected=!settle(queue,old,200,'applied');
  require(rejected,'Original lease could still mark a reclaimed job');
  r.send('continue-reclaim');

  await until(()=>settled()&&keyed('control-crash','settled',2)?true:undefined,'The parallel primary workload did not finish');
  const complete=ms();
  const replayed=keyed('control-crash','settled',2);
  require(replayed?.outcome==='deduplicated'&&replayed.changed,'Replayed receiver result was not deduplicated and marked');
  const initialRun=stocks();
  const states=Object.fromEntries(queue.prepare('SELECT state,count(*) AS count FROM jobs GROUP BY state').all().map(row=>[row.state,row.count]));
  const firstAttempts=queue.prepare('SELECT count(*) AS count FROM attempts').get()?.count;
  const race=queue.prepare(`SELECT outcome FROM attempts WHERE job_id IN ('control-race-a','control-race-b') ORDER BY outcome`)
                  .all().map(row=>row.outcome);
  const competitionResponse=await fetch(new URL('/fixture-proof',receiverUrl),{signal:AbortSignal.timeout(1200),redirect:'error'});
  const competition=await competitionResponse.json();
  require(competitionResponse.ok&&competition.released&&competition.participants.join(',')==='A,B',
          'Receiver did not observe two competing deliveries');
  const slowStart=keyed('control-slow','request');
  const slowDone=keyed('control-slow','settled');
  require(slowStart&&slowDone&&slowDone.changed,'The independent slow tenant did not finish');
  const during=slowDone.healthyCount-slowStart.healthyCount;
  require(during>0,'No parallel healthy work completed while the slow request was open');
  const dead=queue.prepare(`SELECT state,attempts FROM jobs WHERE id='control-broken'`).get();
  const failed=rows(`SELECT count(*) AS count FROM effects WHERE tenant='Fallow'`)[0].count;
  require(dead?.state==='dead'&&dead.attempts===3&&failed===0,'Broken-tenant retry exhaustion or isolation failed');
  await Promise.all([stopWorker(b),stopWorker(r),stopWorker(s)]);

  const repeated=[...ordinary,...staged.filter(row=>!['control-race-b','control-conflict-altered','control-broken'].includes(row.id))]
    .map(row=>({...row,id:`again-${row.id}`,dependency:undefined,lane:row.lane==='slow'?'slow' as const:'fast' as const}));
  for(let i=0;i<repeated.length;i+=64)enqueue(queue,repeated.slice(i,i+64));
  const repeatStart=ms();
  const newB=worker('B','fast',receiverUrl);
  const newR=worker('R','fast',receiverUrl);
  const newS=worker('S','slow',receiverUrl);
  await until(settled,'The independent replay workload did not finish');
  const duplicateCount=queue.prepare(`SELECT count(*) AS n FROM jobs WHERE id LIKE 'again-%' AND state='done'
    AND outcome='deduplicated' AND attempts=1`).get()?.n;
  const final=stocks();
  require(duplicateCount===repeated.length && final.effectSha256===initialRun.effectSha256 &&
          final.stockSha256===initialRun.stockSha256,'Full replay changed effects or failed to settle');
  await Promise.all([stopWorker(newB),stopWorker(newR),stopWorker(newS)]);
  const repeatEnd=ms();
  require(pids.size===7,'Expected seven distinct owned worker OS processes across primary and replay');

  const raceA=keyed('control-race-a','request');
  const raceB=keyed('control-race-b','request');
  require(raceA&&raceB&&raceA.worker!==raceB.worker,'Competing envelopes were not sent by separate processes');
  finalStats={
    fictional:true,regularJobs:count,leaseMilliseconds:LEASE_MS,distinctWorkerProcesses:pids.size,
    receiverCompetition:competition,
    primary:{jobs:count+staged.length,states,attempts:firstAttempts,raceOutcomes:race,...initialRun},
    crash:{effectCommittedAtKill:true,localStateAtKill:old.state,processTerminated:true,
           staleAcknowledgementRejected:rejected,replayedDisposition:replayed.outcome},
    isolation:{healthySettlementsWhileSlow:during,brokenAttempts:dead.attempts,
               brokenOutcome:dead.state,failureTenantEffects:failed,slowRoundTripMs:+(slowDone.milliseconds-slowStart.milliseconds).toFixed(2)},
    repeat:{submitted:repeated.length,deduplicated:duplicateCount,newEffects:final.effects-initialRun.effects,
            effectSha256:final.effectSha256,stockSha256:final.stockSha256,milliseconds:+(repeatEnd-repeatStart).toFixed(2)},
    timeline:[
      {event:'race_envelope_a',lane:raceA.worker,milliseconds:raceA.milliseconds},
      {event:'race_envelope_b',lane:raceB.worker,milliseconds:raceB.milliseconds},
      {event:'slow_start',lane:'S',milliseconds:slowStart.milliseconds},
      {event:'slow_finish',lane:'S',milliseconds:slowDone.milliseconds},
      {event:'crash_ack',lane:'A',milliseconds:ack.milliseconds},
      {event:'worker_stopped',lane:'A',milliseconds:killed},
      {event:'lease_reclaimed',lane:'R',milliseconds:reloaded.milliseconds},
      {event:'replayed',lane:'R',milliseconds:replayed.milliseconds},
      {event:'queue_settled',lane:'R',milliseconds:complete},
    ],
  };
} finally {
  const remaining=[...children];
  for(const child of remaining){
    expectedStops.add(child);
    if(child.exitCode===null&&child.signalCode===null)child.kill();
  }
  await Promise.all(remaining.map(child=>child.exitCode!==null||child.signalCode!==null?undefined:
    Promise.race([once(child,'exit'),wait(3000,null,{ref:false}).then(()=>{throw Error('An owned child did not stop');})])));
  await writeFile(join(output,'private-run.json'),JSON.stringify({workerPids:[...pids],limitedLogs,notices},null,2)+'\n',{flag:'wx'});
  queue.close();
}
require(finalStats,'No verified native fixture output');
await writeFile(join(output,'result.json'),JSON.stringify(finalStats,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({regularJobs:count,elapsedMs:ms(),effects:finalStats.primary,processes:pids.size}));
