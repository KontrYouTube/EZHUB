import test from 'node:test';
import assert from 'node:assert/strict';
import {metadataOnly,enrollmentStatusAt,enrollmentSeatBlocked,canDiscardEnrollment,canRevokeEnrollment} from '../src/enrollmentState.ts';
const before=Date.parse('2026-12-26T18:01:00Z'),after=Date.parse('2026-12-26T18:15:01Z');
const issued={id:'key-fixture',number:2,createdAt:'2026-12-26T18:00:00Z',expiresAt:'2026-12-26T18:15:00Z',revokedAt:null,consumedAt:null,completedAt:null,pcId:null,status:'issued'};
test('public metadata is explicitly projected, excluding a secret or unexpected fields',()=>{
 const row=metadataOnly({...issued,key:'secret-do-not-store',token:'unexpected'});
 assert.deepEqual(row,issued);assert(!JSON.stringify(row).includes('secret-do-not-store'));
});
test('only free seats with no live unused or pending key can issue new keys; expired and revoked allow reissuance',()=>{
 assert.equal(enrollmentStatusAt(issued,before),'issued');assert.equal(enrollmentStatusAt(issued,after),'expired');
 assert.equal(enrollmentSeatBlocked(1,[1],[issued],before),true);
 assert.equal(enrollmentSeatBlocked(2,[],[issued],before),true);
 assert.equal(enrollmentSeatBlocked(2,[],[issued],after),false);
 assert.equal(enrollmentSeatBlocked(2,[],[{...issued,status:'pending'}],after),false);
 assert.equal(enrollmentSeatBlocked(2,[],[{...issued,status:'revoked'}],before),false);
 assert.equal(enrollmentSeatBlocked(3,[],[issued],before),false);
});


test('discard offered only for unresolved revoked/expired pending record; completed and clean keys cannot be discarded',()=>{
 const pending={...issued,pcId:'pending-pc',consumedAt:'2026-12-26T18:03:00Z',status:'pending'};
 assert.equal(canDiscardEnrollment(pending,before),false);
 assert.equal(canDiscardEnrollment(pending,after),true);
 assert.equal(canRevokeEnrollment(pending,after),true);
 assert.equal(canDiscardEnrollment({...pending,status:'revoked',revokedAt:'2026-12-26T18:04:00Z'},before),true);
 assert.equal(canRevokeEnrollment({...pending,status:'revoked',revokedAt:'2026-12-26T18:04:00Z'},after),false);
 assert.equal(canDiscardEnrollment({...pending,status:'completed',completedAt:'2026-12-26T18:05:00Z'},after),false);
 assert.equal(canDiscardEnrollment({...pending,status:'discarded',discardedAt:'2026-12-26T18:16:00Z'},after),false);
 assert.equal(canDiscardEnrollment({...issued,status:'expired'},after),false);
 assert.equal(canRevokeEnrollment({...issued,status:'expired'},after),false);
 assert.equal(metadataOnly({...pending,discardedAt:'2026-12-26T18:16:00Z',key:'secret'}).discardedAt,'2026-12-26T18:16:00Z');
});
