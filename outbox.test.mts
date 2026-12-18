import assert from 'node:assert/strict';
import test from 'node:test';
import { claim, create, enqueue, LEASE_MS, settle } from './outbox.mts';

const job={id:'fixture',lane:'fast' as const,tenant:'Harbor',eventKey:'EVT-TEST',sku:'00417',units:4};

test('expiry permits one new owner and rejects an obsolete settlement before and after',()=>{
  const db=create(':memory:');
  try {
    enqueue(db,[job]);
    const old=claim(db,['fast'],'A',100)!;
    assert.equal(claim(db,['fast'],'B',100+LEASE_MS-1),undefined);
    const fresh=claim(db,['fast'],'R',100+LEASE_MS)!;
    assert.notEqual(old.token,fresh.token);
    assert.equal(settle(db,old,200,'applied',100+LEASE_MS+1),false);
    assert.equal(settle(db,fresh,200,'deduplicated',100+LEASE_MS+2),true);
    assert.equal(settle(db,fresh,200,'deduplicated',100+LEASE_MS+3),false);
    const attempts=db.prepare('SELECT outcome FROM attempts ORDER BY attempt_no').all().map(row=>row.outcome);
    assert.deepEqual(attempts,['abandoned','deduplicated']);
  } finally {db.close();}
});

test('lane mismatch and incomplete predecessor keep jobs unavailable',()=>{
  const db=create(':memory:');
  try {
    enqueue(db,[job,{...job,id:'second',lane:'slow',dependency:job.id}]);
    assert.equal(claim(db,['slow'],'S',100),undefined);
    const picked=claim(db,['fast'],'A',100)!;
    assert.equal(picked.id,job.id);
    assert.equal(settle(db,picked,200,'applied',101),true);
    assert.equal(claim(db,['slow'],'S',102)!.id,'second');
  } finally {db.close();}
});

test('retries defer eligibility and terminal conflicts do not retry',()=>{
  const db=create(':memory:');
  try {
    enqueue(db,[job]);
    const first=claim(db,['fast'],'A',100)!;
    assert.equal(settle(db,first,503,'tenant_unavailable',120),true);
    assert.equal(claim(db,['fast'],'A',184),undefined);
    const retry=claim(db,['fast'],'B',185)!;
    assert.equal(retry.attempts,2);
    assert.equal(settle(db,retry,409,'conflict',190),true);
    assert.equal(claim(db,['fast'],'B',10000),undefined);
  } finally {db.close();}
});
