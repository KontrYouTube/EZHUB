import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LocalMicrophoneTest, MICROPHONE_TEST_MS, MICROPHONE_MONITOR_GAIN, type MicTestState } from './localMicrophoneTest.ts';

function fixture() {
  let now = 0, eligible = true, stops = 0, closes = 0, captures = 0;
  const listeners = new Map<string, () => void>();
  const ticks = new Map<number, () => void>();
  const updates: [MicTestState, number][] = [];
  const connections: unknown[] = [];
  let disconnected = 0, id = 0;
  const track = {
    readyState: 'live', muted: false, stop: () => { stops++; },
    addEventListener: (name: string, fn: () => void) => { listeners.set(name,fn); },
    removeEventListener: (name: string) => { listeners.delete(name); },
  };
  const stream = {getTracks:()=>[track], getAudioTracks:()=>[track]} as unknown as MediaStream;
  const node = () => ({connect:(target:unknown)=>{connections.push(target);},disconnect:()=>{disconnected++;}});
  const amplifier = {...node(),gain:{value: 1}};
  const ctx = {
    state:'running', destination:{},
    resume:()=>Promise.resolve(), close:()=>{closes++;return Promise.resolve();},
    createMediaStreamSource:()=>node(), createAnalyser:()=>({...node(),fftSize:1024,
      getFloatTimeDomainData:(a:Float32Array)=>a.fill(.4)}),
    createDynamicsCompressor:()=>({...node(),threshold:{value:0},knee:{value:0},ratio:{value:0},attack:{value:0},release:{value:0}}),
    createGain:()=>amplifier,
  };
  let capture = ()=>Promise.resolve(stream);
  const test = new LocalMicrophoneTest({
    capture:()=>{captures++;return capture();},context:()=>ctx as unknown as AudioContext,now:()=>now,
    interval:(fn)=>{ticks.set(++id,fn);return id as unknown as ReturnType<typeof setInterval>},
    clear:(i)=>{ticks.delete(i as unknown as number);},
  },(state,level)=>updates.push([state,level]),()=>eligible);
  return {test,updates,track,stream,listeners,ticks,connections,amplifier,ctx,
    get counts(){return {stops,closes,captures,disconnected}},setCapture:(fn:()=>Promise<MediaStream>)=>{capture=fn;},
    tick:(delta:number)=>{now+=delta;for(const cb of [...ticks.values()])cb();},
    revoke:()=>{eligible=false;},};
}
test('only after explicit start, limited output and local level, then manual stop', async () => {
  const f=fixture(); assert.equal(f.counts.captures,0);
  await f.test.start(); assert.equal(f.test.active,true);
  assert.equal(f.amplifier.gain.value,MICROPHONE_MONITOR_GAIN);
  assert.equal(f.connections.length,4); assert.equal(f.connections.at(-1),f.ctx.destination);
  f.tick(100);assert.deepEqual(f.updates.at(-1),['active',40]);
  f.test.stop();assert.deepEqual(f.counts,{stops:1,closes:1,captures:1,disconnected:4});
  assert.equal(f.listeners.size,0);assert.equal(f.ticks.size,0);
});
test('automatically ends after 15 seconds',async()=>{
  const f=fixture();await f.test.start();f.tick(MICROPHONE_TEST_MS);
  assert.deepEqual(f.updates.at(-1),['finished',0]);assert.equal(f.counts.stops,1);assert.equal(f.counts.closes,1);
});
test('session invalidation prevents capture and revokes a running test',async()=>{
  const f=fixture();await f.test.start();f.revoke();f.tick(100);
  assert.deepEqual(f.updates.at(-1),['idle',0]);assert.equal(f.counts.stops,1);
  await f.test.start();assert.equal(f.counts.captures,1);
});
test('late permission after stop is discarded and never connected',async()=>{
  const f=fixture();let resolve!: (s:MediaStream)=>void;f.setCapture(()=>new Promise(r=>{resolve=r;}));
  const pending=f.test.start();f.test.stop();resolve(f.stream);await pending;
  assert.equal(f.connections.length,0);assert.equal(f.counts.stops,1);assert.equal(f.ticks.size,0);
});
test('late permission after timeout is discarded',async()=>{
  const f=fixture();let resolve!: (s:MediaStream)=>void;f.setCapture(()=>new Promise(r=>{resolve=r;}));
  const pending=f.test.start();f.tick(MICROPHONE_TEST_MS);resolve(f.stream);await pending;
  assert.equal(f.connections.length,0);assert.equal(f.counts.stops,1);
  assert.deepEqual(f.updates.at(-1),['finished',0]);
});
test('stale queued callback cannot cancel new generation',async()=>{
  const f=fixture();await f.test.start();const stale=[...f.ticks.values()][0];f.test.stop();await f.test.start();stale();
  assert.equal(f.test.active,true);assert.equal(f.counts.stops,1);
});
test('permission denied and device disconnected clean up',async()=>{
  const f=fixture();f.setCapture(()=>Promise.reject(new DOMException('denied','NotAllowedError')));
  await f.test.start();assert.deepEqual(f.updates.at(-1),['denied',0]);assert.equal(f.counts.closes,1);
  f.setCapture(()=>Promise.resolve(f.stream));await f.test.start();f.listeners.get('ended')?.();
  assert.deepEqual(f.updates.at(-1),['unavailable',0]);assert.equal(f.counts.stops,1);
});
test('missing device handled without starting playback',async()=>{
  const f=fixture();f.setCapture(()=>Promise.reject(new DOMException('missing','NotFoundError')));
  await f.test.start();assert.deepEqual(f.updates.at(-1),['missing',0]);assert.equal(f.connections.length,0);
});
