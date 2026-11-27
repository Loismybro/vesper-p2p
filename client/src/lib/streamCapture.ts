import type { SubtitleCue, SubtitleTrackMeta } from '../types/protocol';
import type { UrlClassification, RemuxResult, VideoBridgeResult } from '../types/vesper';

export type CaptureErrorCode =
  | 'NOT_SUPPORTED'
  | 'PERMISSION_DENIED'
  | 'ABORTED'
  | 'CORS_BLOCKED'
  | 'REMUX_FAILED'
  | 'VIDEO_ERROR'
  | 'UNKNOWN';

export class CaptureError extends Error {
  public readonly code: CaptureErrorCode;

  constructor(code: CaptureErrorCode, message: string) {
    super(message);
    this.name = 'CaptureError';
    this.code = code;
  }
}

export function canScreenShare(): boolean {
  return Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getDisplayMedia === 'function',
  );
}

export interface ScreenShareResult {
  stream: MediaStream;
  hasAudio: boolean;
  stop: () => void;
}

export async function startScreenShare(): Promise<ScreenShareResult> {
  if (!canScreenShare()) {
    throw new CaptureError(
      'NOT_SUPPORTED',
      'Screen sharing is unavailable on this browser/OS. Choose a Local VLC File or Stream URL instead.',
    );
  }

  let stream: MediaStream | null = null;

  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: 30, max: 60 },
        width: { ideal: 1920, max: 1920 },
        height: { ideal: 1080, max: 1080 },
      },
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'NotAllowedError') {
      throw new CaptureError(
        'PERMISSION_DENIED',
        'Screen share permission was declined.',
      );
    }
    if (name === 'AbortError') {
      throw new CaptureError('ABORTED', 'Screen share selection was canceled.');
    }

    // Fallback 1: plain boolean audio + video (Safari/Firefox reject audio constraint object)
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
    } catch (err2) {
      const name2 = err2 instanceof DOMException ? err2.name : '';
      if (name2 === 'NotAllowedError') {
        throw new CaptureError(
          'PERMISSION_DENIED',
          'Screen share permission was declined.',
        );
      }
      if (name2 === 'AbortError') {
        throw new CaptureError('ABORTED', 'Screen share selection was canceled.');
      }

      // Fallback 2: video-only if system audio capture is rejected
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: false,
        });
      } catch (err3) {
        const name3 = err3 instanceof DOMException ? err3.name : '';
        if (name3 === 'NotAllowedError') {
          throw new CaptureError(
            'PERMISSION_DENIED',
            'Screen share permission was declined.',
          );
        }
        if (name3 === 'AbortError') {
          throw new CaptureError('ABORTED', 'Screen share selection was canceled.');
        }
        throw new CaptureError(
          'UNKNOWN',
          err3 instanceof Error ? err3.message : 'Failed to start screen share.',
        );
      }
    }
  }

  const capturedStream = stream;
  return {
    stream: capturedStream,
    hasAudio: capturedStream.getAudioTracks().length > 0,
    stop: () => {
      for (const track of capturedStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Safari / iPadOS AudioContext Gesture Unlock & Video Element Bridge
// ---------------------------------------------------------------------------

let sharedAudioCtx: AudioContext | null = null;

interface ElementAudioNodes {
  ctx: AudioContext;
  source: MediaElementAudioSourceNode;
  localGain: GainNode;
  streamDest: MediaStreamAudioDestinationNode;
}

const elementAudioMap = new WeakMap<HTMLVideoElement, ElementAudioNodes>();

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext ||
    null
  );
}

export function getSharedAudioContext(): AudioContext | null {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx;
  }
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  sharedAudioCtx = new Ctor();
  return sharedAudioCtx;
}

export async function unlockSafariAudioContext(
  ctx?: AudioContext | null,
): Promise<AudioContext | null> {
  const target = ctx ?? getSharedAudioContext();
  if (!target) return null;

  if (target.state === 'suspended') {
    await target.resume().catch(() => {});
  }

  // Play 1-sample silent buffer to unlock iOS/iPadOS Safari audio hardware
  try {
    const buffer = target.createBuffer(1, 1, 22050);
    const src = target.createBufferSource();
    src.buffer = buffer;
    src.connect(target.destination);
    src.start(0);
  } catch {
    // Ignore if already unlocked or unavailable
  }

  return target;
}

function getOrCreateElementAudioNodes(
  videoEl: HTMLVideoElement,
): ElementAudioNodes | null {
  const existing = elementAudioMap.get(videoEl);
  if (existing && existing.ctx.state !== 'closed') {
    return existing;
  }
  const ctx = getSharedAudioContext();
  if (!ctx) return null;

  try {
    const source = ctx.createMediaElementSource(videoEl);
    const localGain = ctx.createGain();
    localGain.gain.value = 1;
    const streamDest = ctx.createMediaStreamDestination();

    // Split audio to BOTH local speakers AND outgoing WebRTC stream
    source.connect(localGain);
    localGain.connect(ctx.destination);
    source.connect(streamDest);

    const bundle: ElementAudioNodes = { ctx, source, localGain, streamDest };
    elementAudioMap.set(videoEl, bundle);
    return bundle;
  } catch {
    return null;
  }
}

type VideoWithCapture = HTMLVideoElement & {
  captureStream?: (fps?: number) => MediaStream;
  mozCaptureStream?: (fps?: number) => MediaStream;
  requestVideoFrameCallback?: (
    cb: (now: DOMHighResTimeStamp, metadata: unknown) => void,
  ) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export function createVideoElementBridge(
  videoEl: HTMLVideoElement,
): VideoBridgeResult {
  const el = videoEl as VideoWithCapture;
  const nativeFn =
    typeof el.captureStream === 'function'
      ? el.captureStream
      : typeof el.mozCaptureStream === 'function'
        ? el.mozCaptureStream
        : null;

  if (nativeFn) {
    try {
      const nativeStream = nativeFn.call(el, 30);
      return {
        stream: nativeStream,
        mode: 'native-capture',
        setMonitorVolume: (volume: number) => {
          el.volume = Math.max(0, Math.min(1, volume));
        },
        dispose: () => {
          for (const track of nativeStream.getTracks()) {
            try {
              track.stop();
            } catch {
              // Ignore
            }
          }
        },
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === 'SecurityError') {
        throw new CaptureError(
          'CORS_BLOCKED',
          'Cross-origin video blocked native capture. Routing through CORS proxy...',
        );
      }
      // Fall through to canvas + AudioContext bridge
    }
  }

  // iPadOS / Safari Bridge: hidden <canvas> + Web Audio splitter
  const canvas = document.createElement('canvas');
  const ctx2d = canvas.getContext('2d', { alpha: false });
  if (!ctx2d) {
    throw new CaptureError(
      'NOT_SUPPORTED',
      'Unable to initialize 2D canvas bridge for video capture.',
    );
  }

  const syncCanvasDimensions = () => {
    const rawW = el.videoWidth || 1280;
    const rawH = el.videoHeight || 720;
    const scale = rawW > 1280 ? 1280 / rawW : 1;
    const nextW = Math.max(2, Math.round(rawW * scale) & ~1);
    const nextH = Math.max(2, Math.round(rawH * scale) & ~1);
    if (canvas.width !== nextW || canvas.height !== nextH) {
      canvas.width = nextW;
      canvas.height = nextH;
    }
  };

  syncCanvasDimensions();
  ctx2d.fillStyle = '#07080d';
  ctx2d.fillRect(0, 0, canvas.width, canvas.height);

  let disposed = false;
  let rafId: number | null = null;
  let rvfcId: number | null = null;
  let idleIntervalId: number | null = null;
  let lastDrawTs = 0;

  const drawFrame = () => {
    if (disposed) return;
    syncCanvasDimensions();
    if (el.readyState >= 2 && el.videoWidth > 0 && el.videoHeight > 0) {
      try {
        ctx2d.drawImage(el, 0, 0, canvas.width, canvas.height);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'SecurityError') {
          // Cross-origin tainted frame
          ctx2d.fillStyle = '#07080d';
          ctx2d.fillRect(0, 0, canvas.width, canvas.height);
        }
      }
    }
  };

  const scheduleFrameLoop = () => {
    if (disposed) return;

    if (typeof el.requestVideoFrameCallback === 'function') {
      const onVideoFrame = () => {
        if (disposed) return;
        drawFrame();
        rvfcId = el.requestVideoFrameCallback!(onVideoFrame);
      };
      rvfcId = el.requestVideoFrameCallback(onVideoFrame);
    } else {
      const onRaf = (ts: number) => {
        if (disposed) return;
        if (ts - lastDrawTs >= 32) {
          lastDrawTs = ts;
          drawFrame();
        }
        rafId = window.requestAnimationFrame(onRaf);
      };
      rafId = window.requestAnimationFrame(onRaf);
    }

    // Idle keep-alive redraw while paused so WebRTC canvas stream never stalls black
    idleIntervalId = window.setInterval(() => {
      if (disposed) return;
      if (el.paused || el.ended) {
        drawFrame();
      }
    }, 450);
  };

  const onMetadataOrResize = () => {
    syncCanvasDimensions();
    drawFrame();
  };

  el.addEventListener('loadedmetadata', onMetadataOrResize);
  el.addEventListener('loadeddata', onMetadataOrResize);
  el.addEventListener('seeked', onMetadataOrResize);
  el.addEventListener('resize', onMetadataOrResize);

  drawFrame();
  scheduleFrameLoop();

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream();
  for (const vTrack of canvasStream.getVideoTracks()) {
    combinedStream.addTrack(vTrack);
  }

  const audioNodes = getOrCreateElementAudioNodes(el);
  if (audioNodes) {
    unlockSafariAudioContext(audioNodes.ctx).catch(() => {});
    for (const aTrack of audioNodes.streamDest.stream.getAudioTracks()) {
      combinedStream.addTrack(aTrack);
    }
  }

  return {
    stream: combinedStream,
    mode: 'ipad-canvas-audio-bridge',
    setMonitorVolume: (volume: number) => {
      const clamped = Math.max(0, Math.min(1, volume));
      if (audioNodes) {
        // Keep el.volume at 1 so peer streamDest receives full audio while localGain scales host speakers
        el.volume = 1;
        audioNodes.localGain.gain.value = clamped;
      } else {
        el.volume = clamped;
      }
    },
    dispose: () => {
      disposed = true;
      el.removeEventListener('loadedmetadata', onMetadataOrResize);
      el.removeEventListener('loadeddata', onMetadataOrResize);
      el.removeEventListener('seeked', onMetadataOrResize);
      el.removeEventListener('resize', onMetadataOrResize);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (rvfcId !== null && typeof el.cancelVideoFrameCallback === 'function') {
        try {
          el.cancelVideoFrameCallback(rvfcId);
        } catch {
          // Ignore
        }
        rvfcId = null;
      }
      if (idleIntervalId !== null) {
        window.clearInterval(idleIntervalId);
        idleIntervalId = null;
      }
      for (const track of canvasStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Lazy @ffmpeg/ffmpeg Remux Rescue (.mkv / .avi -> .mp4)
// ---------------------------------------------------------------------------

type FFmpegInstance = import('@ffmpeg/ffmpeg').FFmpeg;
let ffmpegSingleton: FFmpegInstance | null = null;
let ffmpegLoadPromise: Promise<FFmpegInstance> | null = null;

const FFMPEG_CORE_CDNS = [
  'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.9/dist/esm',
  'https://unpkg.com/@ffmpeg/core@0.12.9/dist/esm',
];

async function getLoadedFFmpeg(): Promise<FFmpegInstance> {
  if (ffmpegSingleton && ffmpegSingleton.loaded) {
    return ffmpegSingleton;
  }
  if (ffmpegLoadPromise) return ffmpegLoadPromise;

  ffmpegLoadPromise = (async () => {
    const [{ FFmpeg }, { toBlobURL }] = await Promise.all([
      import('@ffmpeg/ffmpeg'),
      import('@ffmpeg/util'),
    ]);

    const instance = new FFmpeg();
    let lastError: unknown = null;

    for (const baseUrl of FFMPEG_CORE_CDNS) {
      try {
        const [coreURL, wasmURL] = await Promise.all([
          toBlobURL(`${baseUrl}/ffmpeg-core.js`, 'text/javascript'),
          toBlobURL(`${baseUrl}/ffmpeg-core.wasm`, 'application/wasm'),
        ]);
        await instance.load({ coreURL, wasmURL });
        ffmpegSingleton = instance;
        return instance;
      } catch (err) {
        lastError = err;
      }
    }

    ffmpegLoadPromise = null;
    throw new CaptureError(
      'REMUX_FAILED',
      lastError instanceof Error
        ? `Could not load FFmpeg WASM core: ${lastError.message}`
        : 'Could not load FFmpeg WASM core from CDN.',
    );
  })();

  return ffmpegLoadPromise;
}

export async function remuxVideoToMp4(
  file: File,
  onProgress?: (progress: number) => void,
): Promise<RemuxResult> {
  onProgress?.(0.02);
  const ffmpeg = await getLoadedFFmpeg();
  const { fetchFile } = await import('@ffmpeg/util');
  const { FFFSType } = await import('@ffmpeg/ffmpeg');

  const safeExt = file.name.includes('.')
    ? file.name.slice(file.name.lastIndexOf('.')).replace(/[^a-zA-Z0-9.]/g, '')
    : '.mkv';
  const baseName = file.name.replace(/\.[^.]+$/, '') || 'movie';
  const inputMountDir = '/vesper-in';
  const memInputPath = `/input_${Date.now()}${safeExt || '.mkv'}`;
  const outputPath = `/output_${Date.now()}.mp4`;

  let mountedWorkerFs = false;
  let actualInputPath = memInputPath;

  const progressHandler = ({ progress }: { progress: number }) => {
    if (Number.isFinite(progress)) {
      const clamped = Math.max(0.05, Math.min(0.98, progress));
      onProgress?.(clamped);
    }
  };

  ffmpeg.on('progress', progressHandler);

  try {
    // Prefer WORKERFS mount to avoid duplicating multi-GB files in WASM memory
    try {
      await ffmpeg.createDir(inputMountDir).catch(() => {});
      await ffmpeg.mount(FFFSType.WORKERFS, { files: [file] }, inputMountDir);
      actualInputPath = `${inputMountDir}/${file.name}`;
      mountedWorkerFs = true;
    } catch {
      const bytes = await fetchFile(file);
      await ffmpeg.writeFile(memInputPath, bytes);
      actualInputPath = memInputPath;
    }

    // Attempt 1: Pure lossless stream copy (fastest, zero quality loss)
    let exitCode = await ffmpeg.exec([
      '-i',
      actualInputPath,
      '-c',
      'copy',
      '-movflags',
      'frag_keyframe+empty_moov',
      outputPath,
    ]);

    let outBytes: Uint8Array | null = null;
    if (exitCode === 0) {
      try {
        const data = await ffmpeg.readFile(outputPath);
        if (data instanceof Uint8Array && data.byteLength > 1024) {
          outBytes = data;
        }
      } catch {
        outBytes = null;
      }
    }

    // Attempt 2: Keep lossless video, transcode incompatible audio (AC3/DTS/Vorbis -> AAC)
    if (!outBytes) {
      await ffmpeg.deleteFile(outputPath).catch(() => {});
      exitCode = await ffmpeg.exec([
        '-i',
        actualInputPath,
        '-c:v',
        'copy',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        'frag_keyframe+empty_moov',
        outputPath,
      ]);
      if (exitCode === 0) {
        const data = await ffmpeg.readFile(outputPath);
        if (data instanceof Uint8Array && data.byteLength > 1024) {
          outBytes = data;
        }
      }
    }

    if (!outBytes) {
      throw new CaptureError(
        'REMUX_FAILED',
        'Browser remux failed for this codec. Try Dual-File Sync or send the file directly.',
      );
    }

    const copied = new Uint8Array(outBytes.byteLength);
    copied.set(outBytes);
    const outFile = new File([copied.buffer], `${baseName}.mp4`, {
      type: 'video/mp4',
    });
    const objectUrl = URL.createObjectURL(outFile);
    onProgress?.(1);
    return { file: outFile, objectUrl };
  } finally {
    ffmpeg.off('progress', progressHandler);
    await ffmpeg.deleteFile(outputPath).catch(() => {});
    if (mountedWorkerFs) {
      await ffmpeg.unmount(inputMountDir).catch(() => {});
      await ffmpeg.deleteDir(inputMountDir).catch(() => {});
    } else {
      await ffmpeg.deleteFile(memInputPath).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------
// Subtitles (.srt & .vtt) Parser + Active Cue Lookup
// ---------------------------------------------------------------------------

function parseTimestampToSeconds(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  const match = cleaned.match(/^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const msStr = (match[4] ?? '0').padEnd(3, '0').slice(0, 3);
  const ms = Number(msStr);
  if (
    !Number.isFinite(hours) ||
    !Number.isFinite(minutes) ||
    !Number.isFinite(seconds) ||
    !Number.isFinite(ms)
  ) {
    return null;
  }
  return hours * 3600 + minutes * 60 + seconds + ms / 1000;
}

function cleanCueText(raw: string): string {
  return raw
    .replace(/\{\\[^}]*\}/g, '') // Strip ASS override tags like {\an8}
    .replace(/<\/?(?:b|i|u|font|c|v|ruby|rt|lang)[^>]*>/gi, '')
    .replace(/\r/g, '')
    .trim();
}

export function parseSubtitles(
  text: string,
  fileName = 'subtitles.vtt',
  trackId = `sub-${Date.now().toString(36)}`,
): SubtitleCue[] {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const isVtt =
    fileName.toLowerCase().endsWith('.vtt') ||
    normalized.trimStart().startsWith('WEBVTT');

  const cues: SubtitleCue[] = [];

  for (const rawBlock of blocks) {
    const lines = rawBlock
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l, idx, arr) => !(idx === 0 && l === '') && !(idx === arr.length - 1 && l === ''));

    if (lines.length === 0) continue;

    const firstUpper = lines[0]!.trim().toUpperCase();
    if (
      isVtt &&
      (firstUpper.startsWith('WEBVTT') ||
        firstUpper.startsWith('NOTE') ||
        firstUpper.startsWith('STYLE') ||
        firstUpper.startsWith('REGION'))
    ) {
      continue;
    }

    let timingLineIdx = -1;
    for (let i = 0; i < Math.min(lines.length, 3); i += 1) {
      if (lines[i]!.includes('-->')) {
        timingLineIdx = i;
        break;
      }
    }
    if (timingLineIdx === -1) continue;

    const timingLine = lines[timingLineIdx]!;
    const arrowParts = timingLine.split('-->');
    if (arrowParts.length < 2) continue;

    const startRaw = arrowParts[0]!.trim();
    const endPart = arrowParts[1]!.trim().split(/\s+/)[0] ?? '';

    const startTimeSec = parseTimestampToSeconds(startRaw);
    const endTimeSec = parseTimestampToSeconds(endPart);
    if (startTimeSec === null || endTimeSec === null || endTimeSec <= startTimeSec) {
      continue;
    }

    const cueBody = cleanCueText(lines.slice(timingLineIdx + 1).join('\n'));
    if (!cueBody) continue;

    cues.push({
      id: `${trackId}-${cues.length}`,
      trackId,
      index: cues.length,
      startTimeSec,
      endTimeSec,
      text: cueBody,
    });
  }

  cues.sort((a, b) => a.startTimeSec - b.startTimeSec);
  return cues.map((cue, idx) => ({
    ...cue,
    index: idx,
    id: `${trackId}-${idx}`,
  }));
}

export async function parseSubtitleFile(
  file: File,
): Promise<{ track: SubtitleTrackMeta; cues: SubtitleCue[] }> {
  const text = await file.text();
  const trackId = `sub-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const lower = file.name.toLowerCase();
  const format: 'vtt' | 'srt' =
    lower.endsWith('.srt') ? 'srt' : 'vtt';
  const cues = parseSubtitles(text, file.name, trackId);
  const label = file.name.replace(/\.(srt|vtt)$/i, '') || 'Subtitles';

  return {
    track: {
      id: trackId,
      label,
      language: 'und',
      format,
      cueCount: cues.length,
    },
    cues,
  };
}

export function findActiveSubtitleCue(
  cues: SubtitleCue[],
  timeSec: number,
): SubtitleCue | null {
  if (cues.length === 0 || !Number.isFinite(timeSec)) return null;
  let lo = 0;
  let hi = cues.length - 1;
  let candidate: SubtitleCue | null = null;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const cue = cues[mid]!;
    if (cue.startTimeSec <= timeSec) {
      candidate = cue;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate && timeSec >= candidate.startTimeSec && timeSec <= candidate.endTimeSec) {
    return candidate;
  }

  // Scan briefly backwards in case cues overlap slightly
  for (let i = cues.length - 1; i >= 0; i -= 1) {
    const c = cues[i]!;
    if (c.startTimeSec <= timeSec && timeSec <= c.endTimeSec) {
      return c;
    }
    if (c.startTimeSec < timeSec - 60) break;
  }
  return null;
}

// ---------------------------------------------------------------------------
// URL Classification & CORS Stream Proxy Builder
// ---------------------------------------------------------------------------

export function buildProxyUrl(url: string): string {
  return `/api/proxy-stream?url=${encodeURIComponent(url)}`;
}

export function extractYouTubeVideoId(url: URL): string | null {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const seg = url.pathname.split('/').filter(Boolean)[0];
    return seg && /^[a-zA-Z0-9_-]{6,20}$/.test(seg) ? seg : null;
  }
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    const vParam = url.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{6,20}$/.test(vParam)) {
      return vParam;
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (
      parts.length >= 2 &&
      (parts[0] === 'embed' ||
        parts[0] === 'shorts' ||
        parts[0] === 'live' ||
        parts[0] === 'v')
    ) {
      const id = parts[1]!;
      return /^[a-zA-Z0-9_-]{6,20}$/.test(id) ? id : null;
    }
  }
  return null;
}

export function classifyVideoUrl(rawUrl: string): UrlClassification {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { kind: 'invalid', normalizedUrl: '' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: 'invalid', normalizedUrl: trimmed };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { kind: 'invalid', normalizedUrl: trimmed };
  }

  const normalizedUrl = parsed.toString();
  const ytId = extractYouTubeVideoId(parsed);
  if (ytId) {
    return {
      kind: 'youtube',
      normalizedUrl,
      youtubeVideoId: ytId,
    };
  }

  const pathLower = parsed.pathname.toLowerCase();
  if (
    pathLower.endsWith('.m3u8') ||
    pathLower.includes('.m3u8') ||
    parsed.searchParams.get('format')?.toLowerCase() === 'm3u8'
  ) {
    return {
      kind: 'hls',
      normalizedUrl,
      proxyUrl: buildProxyUrl(normalizedUrl),
    };
  }

  return {
    kind: 'direct',
    normalizedUrl,
    proxyUrl: buildProxyUrl(normalizedUrl),
  };
}
