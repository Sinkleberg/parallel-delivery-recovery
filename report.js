'use strict';

const report=window.PARALLEL_DELIVERY;
const run=report.full;
const q=selector=>document.querySelector(selector);
const fmt=new Intl.NumberFormat('en-US');
const escape=value=>String(value).replace(/[&<>"']/g,char=>(
  {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]
));
const clock=Object.fromEntries(run.timeline.map(mark=>[mark.event,mark]));
const start=clock.crash_ack.milliseconds;
const elapsed=key=>`+${(clock[key].milliseconds-start).toLocaleString('en-US',{maximumFractionDigits:1})} ms`;
const count=value=>fmt.format(value);
const metric=(value,label)=>`<div class="metric"><strong>${count(value)}</strong><span>${label}</span></div>`;
q('#metrics').innerHTML=[
  metric(run.primary.effects,'Unique effects verified'),
  metric(run.repeat.newEffects,'Extra effects on replay'),
  metric(run.primary.attempts+run.repeat.submitted,'Attempts checked in SQLite'),
].join('');

const card=(heading,detail,accent=false)=>`<div class="outcome ${accent?'accent':''}"><b>${heading}</b><span>${detail}</span></div>`;
q('#outcomes').innerHTML=[
  card('Concurrent duplicate', 'Two actual workers reached the receiver together. The same delivery key produced one effect.'),
  card('Slow tenant isolated',`${count(run.isolation.healthySettlementsWhileSlow)} healthy deliveries completed while the slow tenant waited.`),
  card('Failure stayed scoped', `One conflicting payload was refused. The broken tenant stopped after ${run.isolation.brokenAttempts} attempts with zero stock effects.`,true),
].join('');

const details={
  ack:'Worker A received a successful HTTP response. Its durable outbox row still held the active lease.',
  kill:'The controller inspected the committed receiver row and stopped the worker process before it could settle its outbox row.',
  committed:'The .NET receiver committed the unique receipt and +7 stock update in one SQLite transaction.',
  duplicate:'The second request returned the same stored receipt. It created no new stock effect.',
  reclaimed:'A fresh Node process reclaimed the expired lease. The prior lease token could no longer settle the job.',
  settled:'Worker R marked the outbox row done after the receiver reported that the receipt already existed.',
};

function node(phase,key,title,sub,style=''){
  return `<button type="button" class="node ${style}" data-proof="${key}" style="--phase:${phase}" aria-pressed="false">
    <strong>${title}</strong><span>${sub}</span></button>`;
}
function step(time,title,style=''){
  return `<div class="step ${style}"><small>${time}</small><strong>${title}</strong></div>`;
}
function lane(label,small,...cells){
  return `<div class="lane"><div class="label">${label}<small>${small}</small></div>${cells.join('')}</div>`;
}
function recovery(){
  return `<div class="board" aria-label="Observed replay swimlane">
  <div class="steps"><span></span>
    ${step('0 ms','Acknowledged')}
    ${step(elapsed('worker_stopped'),'Worker stopped','coral')}
    ${step(elapsed('lease_reclaimed'),'Lease reclaimed')}
    ${step(elapsed('replayed'),'Replay settled')}
  </div>
  ${lane('Node worker A','Original process',
    node(2,'ack','HTTP 200 received','Delivery still leased'),
    node(3,'kill','Process stopped','Before local settlement','crash'))}
  ${lane('.NET receiver','Durable SQLite',
    node(2,'committed','+7 units committed','One durable effect','commit'),
    node(5,'duplicate','Receipt reused','No second stock effect'))}
  ${lane('Node worker R','Fresh process',
    node(4,'reclaimed','New lease acquired','Prior token rejected'),
    node(5,'settled','Delivery marked done','Commit preserved'))}
  </div><p class="drill" id="drill" aria-live="polite">Select an event to inspect the recorded control. Equal-width stages show observed times relative to the first acknowledgement.</p>`;
}
function parallel(){
  const workers=run.receiverCompetition.participants;
  return `<div class="detail-page"><table>
  <caption>Two Node OS processes waited together inside the receiver's fixture barrier.</caption>
  <thead><tr><th scope="col">Observation</th><th scope="col">Worker</th><th scope="col">Result</th></tr></thead>
  <tbody><tr><th scope="row">Competing request A</th><td>${escape(workers[0])}</td><td>Entered the shared barrier</td></tr>
  <tr><th scope="row">Competing request B</th><td>${escape(workers[1])}</td><td>Entered the shared barrier</td></tr>
  <tr><th scope="row">Receiver's transaction outcomes</th><td>A and B</td><td>One applied effect, one reused receipt</td></tr>
  <tr><th scope="row">Slow request round trip</th><td>Worker S</td><td>${Math.round(run.isolation.slowRoundTripMs)} ms</td></tr>
  <tr><th scope="row">Healthy deliveries settled within that interval</th><td>Separate workers</td><td>${count(run.isolation.healthySettlementsWhileSlow)}</td></tr>
  </tbody></table><p>${run.distinctWorkerProcesses} distinct worker processes ran across the primary and replay phases. The count includes replacement and replay processes.</p></div>`;
}
function replay(){
  return `<div class="detail-page">
  <div class="replay-band"><article><h3>${count(run.repeat.submitted)} deliveries replayed</h3><p>Fresh worker processes submitted the original effect keys again.</p></article>
  <article><h3>${count(run.repeat.newEffects)} additional effects</h3><p>The receiver returned existing receipts. The inventory and keyed effect hashes matched the original run.</p></article></div>
  <table><thead><tr><th scope="col">Run</th><th scope="col">Primary jobs</th><th scope="col">Unique effects</th><th scope="col">Extra effects</th></tr></thead>
  <tbody><tr><th scope="row">Pilot</th><td>${count(report.pilot.primary.jobs)}</td><td>${count(report.pilot.primary.effects)}</td><td>${report.pilot.repeat.newEffects}</td></tr>
  <tr><th scope="row">Full test</th><td>${count(run.primary.jobs)}</td><td>${count(run.primary.effects)}</td><td>${run.repeat.newEffects}</td></tr>
  </tbody></table></div>`;
}
const views={recovery,parallel,replay};
const labels={
  recovery:['The delivery that survived','One inventory adjustment, from receiver commit through worker loss and re-delivery.'],
  parallel:['Independent workers overlapped','The receiver gated two requests from distinct OS processes to prove overlap.'],
  replay:['Every committed effect replayed','The same keys and signed stock quantities were checked against both SQLite databases.'],
};
const buttons=[...document.querySelectorAll('nav button')];
function open(view){
  q('#panel-title').textContent=labels[view][0];
  q('#panel-summary').textContent=labels[view][1];
  q('#panel-body').innerHTML=views[view]();
  for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.view===view));
  for(const event of q('#panel-body').querySelectorAll('[data-proof]')){
    event.addEventListener('click',()=>{
      for(const sibling of q('#panel-body').querySelectorAll('[data-proof]'))sibling.setAttribute('aria-pressed',String(sibling===event));
      q('#drill').textContent=details[event.dataset.proof];
    });
  }
}
for(const button of buttons)button.addEventListener('click',()=>open(button.dataset.view));
open('recovery');
