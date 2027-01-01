import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSupportSnapshot, SupportChatGate, SupportUnreadTracker, supportAttempt, supportText } from './supportChat.ts';

const scope={userId:'guest-a',sessionId:'session-a'};
const response={sessionId:scope.sessionId,messages:[{id:'00000000-0000-4000-8000-000000000001',direction:'staff',text:'<b>plain text only</b>',at:'2026-12-30T00:00:00.000Z'}]};
test('only the current authenticated session snapshot may display messages',()=>{
  const gate=new SupportChatGate(scope);
  assert.deepEqual(readSupportSnapshot(gate,{...scope},response),response);
  assert.equal(readSupportSnapshot(gate,{...scope,userId:'guest-b'},response),null);
  assert.equal(readSupportSnapshot(gate,scope,{...response,sessionId:'session-b'}),null);
  assert.equal(readSupportSnapshot(gate,null,response),null);
  gate.revoke();
  assert.equal(readSupportSnapshot(gate,scope,response),null,'transient logout/reconnect/lock cannot revive an old response');
});
test('reject malformed and oversized message data, retain plain text',()=>{
  const gate=new SupportChatGate(scope), item=response.messages[0]!;
  assert.equal(readSupportSnapshot(gate,scope,{...response,messages:[item,item]}),null);
  assert.equal(readSupportSnapshot(gate,scope,{...response,messages:Array.from({length:51},()=>item)}),null);
  for(const patch of [{direction:'other'},{text:'x'.repeat(501)},{text:'\u0000'},{at:'invalid'}]) {
    assert.equal(readSupportSnapshot(gate,scope,{...response,messages:[{...item,...patch}]}),null);
  }
});
test('trim and cap local sends; uncertain retries reuse only the same id and text',()=>{
  assert.equal(supportText('  Help\nplease  '),'Help\nplease');
  assert.equal(supportText(' '),null);
  assert.equal(supportText('\u0000hello'),null);
  assert.equal(supportText('x'.repeat(501)),null);
  let ids=0; const next=()=>String(++ids);
  const first=supportAttempt('help',null,next);
  assert.equal(first.id,'1');
  assert.equal(supportAttempt('help',first,next),first);
  assert.equal(supportAttempt('other',first,next).id,'2');
});

test('closed chat notifies once per staff reply, then marks it read when viewed',()=>{
  const tracker=new SupportUnreadTracker();
  const staff=response.messages[0]! as import('./supportChat.ts').SupportMessage;
  const guest={...staff,id:'00000000-0000-4000-8000-000000000002',direction:'guest' as const};
  const second={...staff,id:'00000000-0000-4000-8000-000000000003'};
  assert.deepEqual(tracker.observe([guest],false),{unread:0,newUnread:0});
  assert.deepEqual(tracker.observe([guest,staff],false),{unread:1,newUnread:1});
  assert.deepEqual(tracker.observe([guest,staff],false),{unread:1,newUnread:0});
  assert.deepEqual(tracker.observe([guest,staff],true),{unread:0,newUnread:0});
  assert.deepEqual(tracker.observe([guest,staff],false),{unread:0,newUnread:0});
  assert.deepEqual(tracker.observe([staff,second],false),{unread:1,newUnread:1});
  assert.deepEqual(new SupportUnreadTracker().observe([],false),{unread:0,newUnread:0});
});

test('closed chat polling is cheap when idle, bounded when waiting, and responsive to follow-up replies',async()=>{
  const { SupportClosedPoll } = await import('./supportChat.ts');
  const poll=new SupportClosedPoll();
  const guest={id:'00000000-0000-4000-8000-000000000004',direction:'guest' as const,text:'help',at:'2026-12-30T00:00:00Z'};
  const staff={...guest,id:'00000000-0000-4000-8000-000000000005',direction:'staff' as const};
  assert.equal(poll.observe([],0),60_000);
  assert.equal(poll.observe([guest],1000),4000);
  assert.equal(poll.observe([guest],120_999),4000);
  assert.equal(poll.observe([guest],121_000),15_000,'late reply remains reasonably responsive');
  assert.equal(poll.observe([guest],300_999),15_000);
  assert.equal(poll.observe([guest],301_000),60_000,'same snapshot cannot extend the bounded window');
  assert.equal(poll.observe([guest,staff],302_000),15_000,'follow-up reply shortly after first staff response');
  assert.equal(poll.observe([guest,staff],421_999),15_000);
  assert.equal(poll.observe([guest,staff],422_000),60_000);
  assert.equal(poll.observe([guest,staff,{...guest,id:'00000000-0000-4000-8000-000000000006'}],423_000),4000);
  assert.equal(poll.failureDelay(),60_000);
  assert.equal(poll.failureDelay(),120_000);
  assert.equal(poll.failureDelay(),240_000);
  assert.equal(poll.failureDelay(),300_000);
  assert.equal(poll.failureDelay(),300_000);
  assert.equal(poll.observe([guest,staff],424_000),15_000);
  assert.equal(poll.failureDelay(),60_000,'success resets error backoff');
});
