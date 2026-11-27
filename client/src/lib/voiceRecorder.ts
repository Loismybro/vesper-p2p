import type { VoiceRecordingProgress, VoiceRecordingResult } from '../types/vesper';

const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4;codecs=mp4a.40.2',
  'audio/mp4',
  'audio/ogg;codecs=opus',
];

const WAVEFORM_BARS = 32;

export function selectSupportedAudioMimeType(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
  for (const mime of PREFERRED_MIME_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Ignore browser quirks
    }
  }
  return '';
}

function resampleWaveform(samples: number[], barCount = WAVEFORM_BARS): number[] {
  if (samples.length === 0) {
    return Array.from({ length: barCount }, () => 0.12);
  }
  if (samples.length <= barCount) {
    const out: number[] = [];
    for (let i = 0; i < barCount; i += 1) {
      const idx = Math.min(
        samples.length - 1,
        Math.floor((i / barCount) * samples.length),
      );
      out.push(Math.max(0.08, Math.min(1, samples[idx] ?? 0.12)));
    }
    return out;
  }

  const out: number[] = [];
  const bucketSize = samples.length / barCount;
  for (let i = 0; i < barCount; i += 1) {
    const start = Math.floor(i * bucketSize);
    const end = Math.max(start + 1, Math.floor((i + 1) * bucketSize));
    let peak = 0;
    for (let j = start; j < end && j < samples.length; j += 1) {
      if (samples[j]! > peak) peak = samples[j]!;
    }
    out.push(Math.max(0.08, Math.min(1, Number(peak.toFixed(3)))));
  }
  return out;
}

function encodeWavFromPcm(chunks: Float32Array[], sampleRate: number): Blob {
  let totalSamples = 0;
  for (const chunk of chunks) {
    totalSamples += chunk.length;
  }
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, totalSamples * 2, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, chunk[i]!));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : '');
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read audio blob'));
    reader.readAsDataURL(blob);
  });
}

export class VoiceRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private scriptProcessor: ScriptProcessorNode | null = null;
  private silentGain: GainNode | null = null;

  private chunks: BlobPart[] = [];
  private pcmChunks: Float32Array[] = [];
  private levelHistory: number[] = [];
  private sampleTimer: number | null = null;
  private startedAt = 0;
  private recording = false;
  private activeMimeType = 'audio/webm';
  private usingWavFallback = false;

  public isRecording(): boolean {
    return this.recording;
  }

  public async start(
    onProgress?: (progress: VoiceRecordingProgress) => void,
  ): Promise<void> {
    if (this.recording) {
      throw new Error('Voice recorder is already active.');
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone recording is not supported in this browser.');
    }

    // STRICTLY AUDIO ONLY — NEVER request camera/video!
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    this.stream = stream;
    this.chunks = [];
    this.pcmChunks = [];
    this.levelHistory = [];
    this.startedAt = performance.now();
    this.recording = true;

    const AudioCtxCtor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;

    if (AudioCtxCtor) {
      const ctx = new AudioCtxCtor();
      this.audioCtx = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      this.sourceNode = source;
      this.analyser = analyser;
    }

    const selectedMime = selectSupportedAudioMimeType();

    if (selectedMime !== null && typeof MediaRecorder !== 'undefined') {
      this.usingWavFallback = false;
      const options: MediaRecorderOptions = selectedMime
        ? { mimeType: selectedMime }
        : {};
      const recorder = new MediaRecorder(stream, options);
      this.activeMimeType = recorder.mimeType || selectedMime || 'audio/webm';
      this.recorder = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          this.chunks.push(ev.data);
        }
      };

      try {
        recorder.start(250);
      } catch {
        recorder.start();
      }
    } else if (this.audioCtx && this.sourceNode) {
      // Pure WebAudio WAV fallback when MediaRecorder is unavailable
      this.usingWavFallback = true;
      this.activeMimeType = 'audio/wav';
      const processor = this.audioCtx.createScriptProcessor(4096, 1, 1);
      const zeroGain = this.audioCtx.createGain();
      zeroGain.gain.value = 0;

      processor.onaudioprocess = (ev) => {
        if (!this.recording) return;
        const input = ev.inputBuffer.getChannelData(0);
        this.pcmChunks.push(new Float32Array(input));
      };

      this.sourceNode.connect(processor);
      processor.connect(zeroGain);
      zeroGain.connect(this.audioCtx.destination);
      this.scriptProcessor = processor;
      this.silentGain = zeroGain;
    } else {
      this.cleanup();
      throw new Error('No audio recording API available on this device.');
    }

    const timeData = this.analyser ? new Uint8Array(this.analyser.fftSize) : null;

    this.sampleTimer = window.setInterval(() => {
      if (!this.recording) return;
      let level = 0.1;
      if (this.analyser && timeData) {
        this.analyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i += 1) {
          const norm = (timeData[i]! - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / timeData.length);
        level = Math.max(0.08, Math.min(1, rms * 3.8));
      }
      this.levelHistory.push(level);
      const durationMs = Math.max(0, Math.round(performance.now() - this.startedAt));
      if (onProgress) {
        onProgress({
          durationMs,
          level,
          waveform: resampleWaveform(this.levelHistory, WAVEFORM_BARS),
        });
      }
    }, 60);
  }

  public async stop(): Promise<VoiceRecordingResult> {
    if (!this.recording) {
      throw new Error('Voice recorder is not currently recording.');
    }

    const durationMs = Math.max(150, Math.round(performance.now() - this.startedAt));
    this.recording = false;

    if (this.sampleTimer !== null) {
      window.clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }

    let blob: Blob;
    let mimeType = this.activeMimeType;

    if (this.usingWavFallback) {
      const sampleRate = this.audioCtx?.sampleRate ?? 44100;
      blob = encodeWavFromPcm(this.pcmChunks, sampleRate);
      mimeType = 'audio/wav';
    } else if (this.recorder) {
      const rec = this.recorder;
      if (rec.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          const prevStop = rec.onstop;
          rec.onstop = (ev) => {
            if (typeof prevStop === 'function') prevStop.call(rec, ev);
            resolve();
          };
          try {
            rec.stop();
          } catch {
            resolve();
          }
        });
      }
      mimeType = rec.mimeType || this.activeMimeType || 'audio/webm';
      blob = new Blob(this.chunks, { type: mimeType });
    } else {
      blob = new Blob([], { type: mimeType });
    }

    const waveform = resampleWaveform(this.levelHistory, WAVEFORM_BARS);
    this.cleanup();
    const dataUrl = await blobToDataUrl(blob);

    return {
      blob,
      mimeType,
      durationMs,
      waveform,
      dataUrl,
    };
  }

  public cancel(): void {
    this.recording = false;
    if (this.sampleTimer !== null) {
      window.clearInterval(this.sampleTimer);
      this.sampleTimer = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch {
        // Ignore stop errors
      }
    }
    this.cleanup();
  }

  private cleanup(): void {
    this.chunks = [];
    this.pcmChunks = [];
    this.recorder = null;

    if (this.scriptProcessor) {
      try {
        this.scriptProcessor.disconnect();
      } catch {
        // Ignore
      }
      this.scriptProcessor = null;
    }
    if (this.silentGain) {
      try {
        this.silentGain.disconnect();
      } catch {
        // Ignore
      }
      this.silentGain = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // Ignore
      }
      this.sourceNode = null;
    }
    this.analyser = null;

    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.stream = null;
    }
  }
}

export function createVoiceRecorder(): VoiceRecorder {
  return new VoiceRecorder();
}
