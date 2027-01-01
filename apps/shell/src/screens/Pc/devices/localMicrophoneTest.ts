/** Local, user-initiated microphone monitoring. No recorder, storage, IPC or networking. */
export const MICROPHONE_TEST_MS = 15_000;
export const MICROPHONE_MONITOR_GAIN = 0.15;
export type MicTestState = 'idle' | 'starting' | 'active' | 'finished' | 'denied' | 'missing' | 'unavailable';

type AudioGraph = {
  readonly context: AudioContext;
  readonly nodes: AudioNode[];
  readonly source: MediaStreamAudioSourceNode;
  readonly analyser: AnalyserNode;
};

export interface MicrophoneTestDependencies {
  capture: () => Promise<MediaStream>;
  context: () => AudioContext;
  now: () => number;
  interval: (callback: () => void, ms: number) => ReturnType<typeof setInterval>;
  clear: (timer: ReturnType<typeof setInterval>) => void;
}

export class LocalMicrophoneTest {
  private generation = 0;
  private graph: AudioGraph | null = null;
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private removeTrackListeners: (() => void) | null = null;
  private state: MicTestState = 'idle';

  private readonly deps: MicrophoneTestDependencies;
  private readonly publish: (state: MicTestState, level: number) => void;
  private readonly eligible: () => boolean;

  constructor(deps: MicrophoneTestDependencies, publish: (state: MicTestState, level: number) => void,
              eligible: () => boolean) {
    this.deps = deps;
    this.publish = publish;
    this.eligible = eligible;
  }

  get running(): boolean { return this.state === 'starting' || this.state === 'active'; }
  get active(): boolean { return this.state === 'active'; }

  private update(state: MicTestState, level = 0): void {
    this.state = state;
    this.publish(state, level);
  }

  stop(state: MicTestState = 'idle'): void {
    ++this.generation;
    if (this.timer !== null) {
      this.deps.clear(this.timer);
      this.timer = null;
    }
    this.removeTrackListeners?.();
    this.removeTrackListeners = null;
    for (const node of this.graph?.nodes ?? []) {
      try { node.disconnect(); } catch { /* continue cleanup */ }
    }
    this.graph = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    const context = this.context;
    this.context = null;
    if (context && context.state !== 'closed') void context.close().catch(() => undefined);
    this.update(state);
  }

  async start(): Promise<void> {
    if (this.running || !this.eligible()) return;
    const run = ++this.generation;
    const deadline = this.deps.now() + MICROPHONE_TEST_MS;
    const valid = (): boolean => run === this.generation && this.eligible() && this.deps.now() < deadline;
    this.update('starting');
    this.timer = this.deps.interval(() => {
      if (run === this.generation && !valid()) this.stop(this.eligible() ? 'finished' : 'idle');
    }, 100);
    try {
      // Both begin in the explicit click gesture. Do not ask for microphone permission until then.
      const context = this.deps.context();
      this.context = context;
      const resume = context.resume();
      // Attach rejection handler immediately; getUserMedia may remain pending.
      void resume.catch(() => { if (run === this.generation) this.stop('unavailable'); });
      const stream = await this.deps.capture();
      if (!valid()) {
        stream.getTracks().forEach(track => track.stop());
        if (run === this.generation) this.stop('idle');
        return;
      }
      this.stream = stream;
      const tracks = stream.getAudioTracks();
      if (tracks.length !== 1 || tracks[0].readyState !== 'live') {
        this.stop('missing');
        return;
      }
      const track = tracks[0];
      const ended = (): void => { if (run === this.generation) this.stop('unavailable'); };
      track.addEventListener('ended', ended);
      track.addEventListener('mute', ended);
      this.removeTrackListeners = () => {
        track.removeEventListener('ended', ended);
        track.removeEventListener('mute', ended);
      };
      await resume;
      if (!valid()) {
        if (run === this.generation) this.stop('idle');
        return;
      }
      if (context.state !== 'running') { this.stop('unavailable'); return; }
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      const limiter = context.createDynamicsCompressor();
      const gain = context.createGain();
      analyser.fftSize = 1024;
      limiter.threshold.value = -24;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.1;
      gain.gain.value = MICROPHONE_MONITOR_GAIN;
      this.graph = { context, nodes: [source, analyser, limiter, gain], source, analyser };
      source.connect(analyser);
      analyser.connect(limiter);
      limiter.connect(gain);
      gain.connect(context.destination);
      const samples = new Float32Array(analyser.fftSize);
      this.deps.clear(this.timer!);
      this.update('active');
      this.timer = this.deps.interval(() => {
        if (run !== this.generation) return;
        if (!valid()) {
          this.stop(this.eligible() ? 'finished' : 'idle');
          return;
        }
        try {
          if (context.state !== 'running' || track.readyState !== 'live' || track.muted) {
            this.stop('unavailable');
            return;
          }
          analyser.getFloatTimeDomainData(samples);
          // Derive only a local scalar for the meter; never persist or return raw samples.
          let peak = 0;
          for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
          samples.fill(0);
          this.update('active', Math.round(Math.min(1, peak) * 100));
        } catch { this.stop('unavailable'); }
      }, 100);
    } catch (error) {
      if (run !== this.generation) return;
      const name = error instanceof Error ? error.name : '';
      this.stop(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied'
        : name === 'NotFoundError' || name === 'OverconstrainedError' ? 'missing' : 'unavailable');
    }
  }
}

export const browserMicrophoneTestDependencies: MicrophoneTestDependencies = {
  capture: () => {
    if (!navigator.mediaDevices?.getUserMedia) return Promise.reject(new Error('Microphone unavailable'));
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
      video: false,
    });
  },
  context: () => new AudioContext(),
  now: () => Date.now(),
  interval: (callback, ms) => setInterval(callback, ms),
  clear: timer => clearInterval(timer),
};
