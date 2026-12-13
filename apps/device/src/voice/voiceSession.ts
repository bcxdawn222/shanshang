export type VoiceState = 'idle' | 'recording' | 'speaking' | 'cooling';
const RATE = 16000;

export function resampleMono(input: Float32Array, sourceRate: number): Float32Array {
  if (sourceRate === RATE) return input;
  const length = Math.round(input.length * RATE / sourceRate);
  const output = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const position = i * sourceRate / RATE;
    const left = Math.floor(position), right = Math.min(left + 1, input.length - 1);
    output[i] = input[left] + (input[right] - input[left]) * (position - left);
  }
  return output;
}

export function encodeWav(input: Float32Array, sourceRate = RATE): Blob {
  const samples = resampleMono(input, sourceRate);
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(bytes);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}

interface SessionOptions {
  maxSeconds?: number;
  onState(state: VoiceState): void;
  onAudio(audio: Blob): void;
}

/** 只持有独立的麦克风流；任何清理都不接触页面的摄像头或远端轨道。 */
export class VoiceSession {
  private stream?: MediaStream;
  private context?: AudioContext;
  private input?: MediaStreamAudioSourceNode;
  private processor?: ScriptProcessorNode;
  private silence?: GainNode;
  private chunks: Float32Array[] = [];
  private sampleCount = 0;
  private state: VoiceState = 'idle';
  private epoch = 0;
  private disposed = false;
  private acquiring = false;
  private limitTimer?: ReturnType<typeof setTimeout>;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private tailTimer?: ReturnType<typeof setTimeout>;
  private audio?: HTMLAudioElement;
  private audioUrl?: string;
  private finishSpeech?: () => void;
  private visibility = () => { if (document.visibilityState === 'hidden') this.cancel(); };
  private pagehide = () => this.cancel();

  constructor(private options: SessionOptions) {
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('pagehide', this.pagehide);
  }
  get recording() { return this.state === 'recording'; }
  get busy() { return this.state !== 'idle' || this.acquiring; }
  private setState(state: VoiceState) { this.state = state; this.options.onState(state); }

  async start(): Promise<boolean> {
    if (this.disposed || this.busy) return false;
    this.acquiring = true;
    const epoch = ++this.epoch;
    clearTimeout(this.idleTimer);
    try {
      if (this.stream) {
        const tracks = typeof this.stream.getAudioTracks === 'function'
          ? this.stream.getAudioTracks()
          : this.stream.getTracks();
        if (tracks.some(track => track.readyState === 'ended')) {
          this.releaseMicrophone();
        }
      }
      if (!this.stream) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
          video: false,
        });
        if (this.disposed || epoch !== this.epoch) { stream.getTracks().forEach(track => track.stop()); return false; }
        this.stream = stream;
      }
      if (!this.context) {
        try { this.context = new AudioContext({ sampleRate: RATE }); }
        catch { this.context = new AudioContext(); }
      }
      const context = this.context;
      await context.resume();
      if (this.disposed || epoch !== this.epoch) return false;
      this.chunks = [];
      this.sampleCount = 0;
      this.input = context.createMediaStreamSource(this.stream);
      this.processor = context.createScriptProcessor(4096, 1, 1);
      this.silence = context.createGain();
      this.silence.gain.value = 0;
      const maximum = Math.floor(Math.min(15, this.options.maxSeconds ?? 15) * context.sampleRate);
      this.processor.onaudioprocess = event => {
        if (!this.recording) return;
        const input = event.inputBuffer.getChannelData(0);
        const count = Math.min(input.length, maximum - this.sampleCount);
        this.chunks.push(input.slice(0, count));
        this.sampleCount += count;
        if (this.sampleCount >= maximum) this.stop();
      };
      this.input.connect(this.processor);
      this.processor.connect(this.silence);
      this.silence.connect(context.destination);
      this.setState('recording');
      this.limitTimer = setTimeout(() => this.stop(), Math.min(15, this.options.maxSeconds ?? 15) * 1000);
      return true;
    } catch (error) {
      if (epoch === this.epoch) this.releaseMicrophone();
      throw error;
    } finally { if (epoch === this.epoch) this.acquiring = false; }
  }

  stop(deliver = true): Blob | null {
    if (!this.recording) return null;
    clearTimeout(this.limitTimer);
    if (this.processor) this.processor.onaudioprocess = null;
    this.input?.disconnect(); this.processor?.disconnect(); this.silence?.disconnect();
    this.input = undefined; this.processor = undefined; this.silence = undefined;
    const rate = this.context?.sampleRate ?? RATE;
    const samples = new Float32Array(this.sampleCount);
    let offset = 0;
    for (const chunk of this.chunks) { samples.set(chunk, offset); offset += chunk.length; }
    this.chunks = [];
    this.setState('idle');
    this.idleTimer = setTimeout(() => this.releaseMicrophone(), 30000);
    const wav = deliver && Math.round(samples.length * RATE / rate) >= RATE * 0.3 ? encodeWav(samples, rate) : null;
    if (wav) this.options.onAudio(wav);
    return wav;
  }

  async play(blob: Blob): Promise<void> {
    if (this.disposed || this.busy) return;
    const epoch = ++this.epoch;
    this.setState('speaking');
    this.audioUrl = URL.createObjectURL(blob);
    const audio = new Audio(this.audioUrl);
    this.audio = audio;
    try {
      await new Promise<void>((resolve, reject) => {
        this.finishSpeech = resolve;
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error('播报暂不可用'));
        void audio.play().catch(reject);
      });
    } finally {
      this.clearSpeech();
      if (!this.disposed && epoch === this.epoch && this.state === 'speaking') {
        this.setState('cooling');
        await new Promise<void>(resolve => {
          this.finishSpeech = resolve;
          this.tailTimer = setTimeout(resolve, 300);
        });
        this.finishSpeech = undefined;
        if (!this.disposed && epoch === this.epoch) this.setState('idle');
      }
    }
  }

  async speakLocal(text: string): Promise<void> {
    const clean = text.trim();
    if (!clean || this.disposed || this.busy || typeof speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') return;
    const epoch = ++this.epoch;
    this.setState('speaking');
    try {
      await new Promise<void>(resolve => {
        this.finishSpeech = resolve;
        const utter = new SpeechSynthesisUtterance(clean);
        utter.lang = 'zh-CN';
        const voice = speechSynthesis.getVoices().find(v => /^zh/i.test(v.lang));
        if (voice) utter.voice = voice;
        utter.onend = () => resolve();
        utter.onerror = () => resolve();
        speechSynthesis.cancel();
        speechSynthesis.speak(utter);
      });
    } finally {
      if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
      if (!this.disposed && epoch === this.epoch && this.state === 'speaking') {
        this.setState('cooling');
        await new Promise<void>(resolve => {
          this.finishSpeech = resolve;
          this.tailTimer = setTimeout(resolve, 300);
        });
        this.finishSpeech = undefined;
        if (!this.disposed && epoch === this.epoch) this.setState('idle');
      }
    }
  }

  private clearSpeech() {
    if (this.audio) { this.audio.onended = null; this.audio.onerror = null; this.audio.pause(); }
    if (this.audioUrl) URL.revokeObjectURL(this.audioUrl);
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    this.audio = undefined; this.audioUrl = undefined;
  }
  private releaseMicrophone() {
    clearTimeout(this.idleTimer);
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    if (this.context) void this.context.close().catch(error => console.warn('[voice] 关闭音频上下文失败', error));
    this.context = undefined;
  }
  cancel() {
    this.epoch++;
    this.stop(false);
    clearTimeout(this.limitTimer); clearTimeout(this.idleTimer); clearTimeout(this.tailTimer);
    this.finishSpeech?.(); this.finishSpeech = undefined;
    this.clearSpeech();
    this.releaseMicrophone();
    this.acquiring = false;
    this.setState('idle');
  }
  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    document.removeEventListener('visibilitychange', this.visibility);
    window.removeEventListener('pagehide', this.pagehide);
  }
}
