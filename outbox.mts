import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const LEASE_MS = 1600;
export const MAX_ATTEMPTS = 3;
export const RETRY_DELAY_MS = 65;

export interface FixtureJob {
  id: string;
  lane: 'fast' | 'slow' | 'control';
  tenant: string;
  eventKey: string;
  sku: string;
  units: number;
  dependency?: string;
}

export interface Claimed {
  id: string;
  tenant: string;
  event_key: string;
  sku: string;
  units: number;
  attempts: number;
  token: string;
}

export function open(path:string) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;');
  return db;
}

function transaction<T>(db:DatabaseSync, fn:()=>T):T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (operation) {
    db.exec('ROLLBACK');
    throw operation;
  }
}

export function create(path:string) {
  const db=open(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE jobs(
      seq INTEGER PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      lane TEXT NOT NULL CHECK(lane IN ('fast','slow','control')),
      tenant TEXT NOT NULL, event_key TEXT NOT NULL, sku TEXT NOT NULL, units INTEGER NOT NULL,
      depends_on TEXT REFERENCES jobs(id),
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','leased','retry','done','conflict','dead')),
      available_at INTEGER NOT NULL DEFAULT 0, lease_until INTEGER, token TEXT, worker TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, outcome TEXT
    );
    CREATE INDEX jobs_claim ON jobs(lane,state,available_at,lease_until,seq);
    CREATE TABLE attempts(
      job_id TEXT NOT NULL REFERENCES jobs(id),
      attempt_no INTEGER NOT NULL,
      worker TEXT NOT NULL, started_at INTEGER NOT NULL,
      ended_at INTEGER, response_status INTEGER, outcome TEXT,
      PRIMARY KEY(job_id,attempt_no)
    );
  `);
  return db;
}

export function enqueue(db:DatabaseSync, rows:FixtureJob[]) {
  const statement=db.prepare('INSERT INTO jobs(id,lane,tenant,event_key,sku,units,depends_on) VALUES(?,?,?,?,?,?,?)');
  transaction(db,()=> {
    for(const row of rows)statement.run(row.id,row.lane,row.tenant,row.eventKey,row.sku,row.units,row.dependency??null);
  });
}

export function claim(db:DatabaseSync, lanes:string[], worker:string, now=Date.now()):Claimed|undefined {
  return transaction(db,()=>{
    const row=db.prepare(`
      SELECT q.id,q.tenant,q.event_key,q.sku,q.units,q.attempts,q.state FROM jobs q
      WHERE q.lane IN (${lanes.map(()=>'?').join(',')})
        AND (((q.state='pending' OR q.state='retry') AND q.available_at<=?)
          OR (q.state='leased' AND q.lease_until<=?))
        AND (q.depends_on IS NULL OR EXISTS(SELECT 1 FROM jobs p WHERE p.id=q.depends_on AND p.state='done'))
      ORDER BY q.seq LIMIT 1
    `).get(...lanes,now,now) as (Omit<Claimed,'token'>&{state:string})|undefined;
    if(!row)return;
    if(row.state==='leased'){
      const analysis=db.prepare(`UPDATE attempts SET ended_at=?,outcome='abandoned'
        WHERE job_id=? AND attempt_no=? AND ended_at IS NULL`).run(now,row.id,row.attempts);
      if(analysis.changes!==1)throw Error('Reclaimed lease lacks exactly one open attempt');
    }
    if(row.attempts>=MAX_ATTEMPTS){
      db.prepare(`UPDATE jobs SET state='dead',outcome='lease_exhausted',token=NULL,lease_until=NULL WHERE id=?`).run(row.id);
      return;
    }
    const token=randomUUID();
    const next=row.attempts+1;
    db.prepare(`UPDATE jobs SET state='leased',lease_until=?,token=?,worker=?,attempts=?
      WHERE id=?`).run(now+LEASE_MS,token,worker,next,row.id);
    db.prepare('INSERT INTO attempts(job_id,attempt_no,worker,started_at) VALUES(?,?,?,?)').run(row.id,next,worker,now);
    return {id:row.id,tenant:row.tenant,event_key:row.event_key,sku:row.sku,units:row.units,attempts:next,token};
  });
}

export function settle(db:DatabaseSync, job:Claimed, status:number, kind:string, now=Date.now()):boolean {
  return transaction(db,()=>{
    const success=status===200&&(kind==='applied'||kind==='deduplicated');
    const conflict=status===409&&kind==='conflict';
    const state=success?'done':conflict?'conflict':job.attempts>=MAX_ATTEMPTS?'dead':'retry';
    const changed=db.prepare(`UPDATE jobs SET state=?,outcome=?,token=NULL,lease_until=NULL,available_at=?
      WHERE id=? AND state='leased' AND token=? AND lease_until>?`)
      .run(state,kind,now+RETRY_DELAY_MS*job.attempts,job.id,job.token,now);
    if(changed.changes!==1)return false;
    const attempt=db.prepare(`UPDATE attempts SET ended_at=?,response_status=?,outcome=?
      WHERE job_id=? AND attempt_no=? AND ended_at IS NULL`).run(now,status,kind,job.id,job.attempts);
    if(attempt.changes!==1)throw Error('A settled lease lacks a matching open attempt');
    return true;
  });
}
