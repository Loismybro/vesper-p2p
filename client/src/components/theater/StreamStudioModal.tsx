import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Captions,
  CheckCircle2,
  FileVideo,
  Film,
  FolderOpen,
  Globe,
  HardDriveUpload,
  Loader2,
  MonitorPlay,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  Tv,
  Upload,
  Users,
  Wand2,
  X,
  Clapperboard,
} from 'lucide-react';
import type {
  PeerInfo,
  StreamSource,
  SubtitleCue,
  SubtitleTrackMeta,
} from '../../types/protocol';
import {
  BorderGlow,
  GradientText,
  RubberSegment,
  ShinyText,
  SpecularButton,
  SpotlightCard,
  type RubberSegmentItem,
} from '../reactbits';
import { parseSubtitleFileText } from './SubtitleOverlay';

export type StudioTabMode = 'local-file' | 'screen' | 'url' | 'dual-sync';

export interface StudioSubtitleSelection {
  file: File;
  track: SubtitleTrackMeta;
  cues: SubtitleCue[];
}

export interface StudioLocalFileLaunchPayload {
  file: File;
  objectUrl: string;
  title: string;
  durationSec?: number;
  transmuxed?: boolean;
  subtitle?: StudioSubtitleSelection | null;
}

export interface StudioScreenShareLaunchPayload {
  subtitle?: StudioSubtitleSelection | null;
}

export interface StudioUrlLaunchPayload {
  rawUrl: string;
  detectedType: 'youtube' | 'hls' | 'url';
  title: string;
  youtubeVideoId?: string;
  subtitle?: StudioSubtitleSelection | null;
}

export interface StudioDualSyncLaunchPayload {
  file: File;
  objectUrl: string;
  title: string;
  durationSec?: number;
  transmuxed?: boolean;
  subtitle?: StudioSubtitleSelection | null;
}

export interface StreamStudioModalProps {
  open: boolean;
  onClose: () => void;
  /** True on desktop & iPadOS 27+, false when Safari blocks getDisplayMedia */
  canScreenShare: boolean;
  /** Optional initial tab selection */
  initialTab?: StudioTabMode;
  /** Current active theater source (used to show Dual-File Sync partner info) */
  currentSource?: StreamSource | null;
  /** Connected room peers for readiness indicators */
  peers?: PeerInfo[];
  /** Peer readiness map (`peerId -> ready`) for Dual-File Sync */
  peerReadyMap?: Record<string, boolean>;
  /** Launch local / iPad VLC video stream */
  onStartLocalFile: (payload: StudioLocalFileLaunchPayload) => void | Promise<void>;
  /** Launch screen / desktop VLC window share */
  onStartScreenShare: (payload?: StudioScreenShareLaunchPayload) => void | Promise<void>;
  /** Launch YouTube / HLS / direct web video URL */
  onStartUrlStream: (payload: StudioUrlLaunchPayload) => void | Promise<void>;
  /** Launch or join Dual-File Sync watch party */
  onStartDualSync: (payload: StudioDualSyncLaunchPayload) => void | Promise<void>;
  /** Optional browser lossless remux rescue callback (progress 0..100) */
  onRemuxFile?: (
    file: File,
    onProgress: (progressPercent: number) => void
  ) => Promise<{ file: File; objectUrl: string }>;
  /** Optional P2P file transfer fallback */
  onSendFileToFriend?: (file: File) => void | Promise<void>;
  /** External busy indicator while starting stream */
  isStarting?: boolean;
  /** Optional external error banner */
  errorMessage?: string | null;
}

type ProbeStatus = 'idle' | 'probing' | 'ready' | 'unsupported';

interface FileProbeInfo {
  status: ProbeStatus;
  objectUrl: string | null;
  durationSec?: number;
  width?: number;
  height?: number;
  transmuxed?: boolean;
  reason?: string;
}

interface UrlClassification {
  valid: boolean;
  type: 'youtube' | 'hls' | 'url';
  normalizedUrl: string;
  youtubeVideoId?: string;
  pillLabel: string;
  hint: string;
}

const SAMPLE_STREAMS: Array<{
  id: string;
  label: string;
  badge: string;
  url: string;
  title: string;
}> = [
  {
    id: 'bbb-mp4',
    label: 'Big Buck Bunny (MP4)',
    badge: 'Direct MP4',
    url: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
    title: 'Big Buck Bunny (1080p MP4)',
  },
  {
    id: 'mux-hls',
    label: 'Mux Test Stream (HLS)',
    badge: 'HLS .m3u8',
    url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
    title: 'Big Buck Bunny (HLS Live/VOD)',
  },
  {
    id: 'bbb-yt',
    label: 'Big Buck Bunny 4K (YouTube)',
    badge: 'YouTube',
    url: 'https://www.youtube.com/watch?v=aqz-KE-bpKQ',
    title: 'Big Buck Bunny 60fps (YouTube)',
  },
];

const VIDEO_ACCEPT = 'video/*,.mkv,.avi,.mov,.mp4,.m4v,.webm,.ts';
const SUBTITLE_ACCEPT = '.srt,.vtt,text/vtt,application/x-subrip';
const UNCOMMON_EXT_RE = /\.(mkv|avi|flv|wmv|ts|m2ts|divx)$/i;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, idx);
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

function formatDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return 'Unknown length';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toUpperCase() : 'VIDEO';
}

function extractYouTubeVideoId(url: URL): string | undefined {
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (host === 'youtu.be') {
    const id = url.pathname.split('/').filter(Boolean)[0];
    return id && /^[\w-]{11}$/.test(id) ? id : undefined;
  }
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    const vParam = url.searchParams.get('v');
    if (vParam && /^[\w-]{11}$/.test(vParam)) return vParam;
    const segments = url.pathname.split('/').filter(Boolean);
    if (
      segments.length >= 2 &&
      ['shorts', 'embed', 'live', 'v'].includes(segments[0]) &&
      /^[\w-]{11}$/.test(segments[1])
    ) {
      return segments[1];
    }
  }
  return undefined;
}

function classifyUrl(rawInput: string): UrlClassification {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      valid: false,
      type: 'url',
      normalizedUrl: '',
      pillLabel: 'Paste a URL',
      hint: 'Supports YouTube links, HLS (.m3u8), MP4, WebM, MOV, and web video URLs.',
    };
  }

  let normalized = trimmed;
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(normalized)) {
    normalized = `https://${normalized}`;
  }

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        valid: false,
        type: 'url',
        normalizedUrl: normalized,
        pillLabel: 'Unsupported Protocol',
        hint: 'Please enter an http:// or https:// stream URL.',
      };
    }

    const ytId = extractYouTubeVideoId(parsed);
    if (ytId) {
      return {
        valid: true,
        type: 'youtube',
        normalizedUrl: parsed.toString(),
        youtubeVideoId: ytId,
        pillLabel: 'YouTube',
        hint: `Synchronized YouTube Player (Video ID: ${ytId})`,
      };
    }

    const fullLower = parsed.toString().toLowerCase();
    if (
      parsed.pathname.toLowerCase().includes('.m3u8') ||
      fullLower.includes('format=m3u8')
    ) {
      return {
        valid: true,
        type: 'hls',
        normalizedUrl: parsed.toString(),
        pillLabel: 'HLS Live/VOD',
        hint: 'Adaptive HLS stream via hls.js / Safari native HLS + auto CORS proxy.',
      };
    }

    return {
      valid: true,
      type: 'url',
      normalizedUrl: parsed.toString(),
      pillLabel: 'Direct Video + Auto CORS Proxy',
      hint: 'Plays directly and automatically falls back through /api/proxy-stream if CORS blocks.',
    };
  } catch {
    return {
      valid: false,
      type: 'url',
      normalizedUrl: trimmed,
      pillLabel: 'Invalid URL',
      hint: 'Check the URL format and include a valid domain.',
    };
  }
}

export const StreamStudioModal: React.FC<StreamStudioModalProps> = ({
  open,
  onClose,
  canScreenShare,
  initialTab = 'local-file',
  currentSource,
  peers = [],
  peerReadyMap = {},
  onStartLocalFile,
  onStartScreenShare,
  onStartUrlStream,
  onStartDualSync,
  onRemuxFile,
  onSendFileToFriend,
  isStarting = false,
  errorMessage = null,
}) => {
  const [activeTab, setActiveTab] = useState<StudioTabMode>(initialTab);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [probe, setProbe] = useState<FileProbeInfo>({
    status: 'idle',
    objectUrl: null,
  });
  const [dragActive, setDragActive] = useState(false);

  const [subtitleSelection, setSubtitleSelection] =
    useState<StudioSubtitleSelection | null>(null);
  const [subtitleError, setSubtitleError] = useState<string | null>(null);

  const [isRemuxing, setIsRemuxing] = useState(false);
  const [remuxProgress, setRemuxProgress] = useState(0);
  const [remuxNotice, setRemuxNotice] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const [urlInput, setUrlInput] = useState('');
  const [urlTitle, setUrlTitle] = useState('');

  const videoInputRef = useRef<HTMLInputElement>(null);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const probeUrlRef = useRef<string | null>(null);
  const handedOffUrlRef = useRef<string | null>(null);
  const remuxMaxSeenRef = useRef(0);

  const isIPadOrIOS = useMemo(() => {
    if (typeof navigator === 'undefined') return false;
    return (
      /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
      (/Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
    );
  }, []);

  // Sync initialTab when modal opens
  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      setLocalError(null);
      setRemuxNotice(null);
    }
  }, [open, initialTab]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isStarting && !isRemuxing) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, isStarting, isRemuxing, onClose]);

  // Revoke un-launched probe object URLs cleanly on unmount
  useEffect(() => {
    return () => {
      if (
        probeUrlRef.current &&
        probeUrlRef.current !== handedOffUrlRef.current
      ) {
        URL.revokeObjectURL(probeUrlRef.current);
      }
    };
  }, []);

  const probeVideoFile = useCallback(
    (file: File, options?: { existingUrl?: string; transmuxed?: boolean }) => {
      if (
        probeUrlRef.current &&
        probeUrlRef.current !== options?.existingUrl &&
        probeUrlRef.current !== handedOffUrlRef.current
      ) {
        URL.revokeObjectURL(probeUrlRef.current);
      }

      const objectUrl = options?.existingUrl ?? URL.createObjectURL(file);
      probeUrlRef.current = objectUrl;

      setSelectedFile(file);
      setLocalError(null);
      setProbe({
        status: 'probing',
        objectUrl,
        transmuxed: options?.transmuxed,
      });

      const video = document.createElement('video');
      video.preload = 'metadata';
      video.muted = true;
      video.playsInline = true;

      let settled = false;
      const cleanup = () => {
        video.removeEventListener('loadedmetadata', onMeta);
        video.removeEventListener('canplay', onCanPlay);
        video.removeEventListener('error', onError);
        window.clearTimeout(timer);
        video.removeAttribute('src');
        video.load();
      };

      const finishReady = () => {
        if (settled) return;
        settled = true;
        const w = video.videoWidth || 0;
        const h = video.videoHeight || 0;
        const dur = Number.isFinite(video.duration) ? video.duration : undefined;
        cleanup();

        if (w === 0 && UNCOMMON_EXT_RE.test(file.name)) {
          setProbe({
            status: 'unsupported',
            objectUrl,
            durationSec: dur,
            transmuxed: options?.transmuxed,
            reason: `This browser loaded "${getFileExtension(file.name)}" without a decodable video track. Use Format Rescue below for smooth playback.`,
          });
          return;
        }

        setProbe({
          status: 'ready',
          objectUrl,
          durationSec: dur,
          width: w || undefined,
          height: h || undefined,
          transmuxed: options?.transmuxed,
        });
      };

      const finishUnsupported = (reason: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        setProbe({
          status: 'unsupported',
          objectUrl,
          transmuxed: options?.transmuxed,
          reason,
        });
      };

      const onMeta = () => {
        if (video.videoWidth > 0) {
          finishReady();
        } else if (UNCOMMON_EXT_RE.test(file.name)) {
          finishUnsupported(
            `Safari/this browser cannot natively decode the video codec inside ${getFileExtension(file.name)}. Rescue it losslessly or sync locally!`
          );
        } else {
          // Wait briefly for canplay in case dimensions settle slightly later
          window.setTimeout(() => {
            if (!settled) finishReady();
          }, 250);
        }
      };

      const onCanPlay = () => finishReady();

      const onError = () => {
        finishUnsupported(
          `Your browser cannot natively decode "${file.name}" (${getFileExtension(file.name)}). Choose a 1-click Format Rescue option below!`
        );
      };

      video.addEventListener('loadedmetadata', onMeta);
      video.addEventListener('canplay', onCanPlay);
      video.addEventListener('error', onError);

      const timer = window.setTimeout(() => {
        if (!settled) {
          if (UNCOMMON_EXT_RE.test(file.name)) {
            finishUnsupported(
              `Native preview timed out for ${getFileExtension(file.name)}. Remux to MP4 or use P2P transfer / Dual-File Sync.`
            );
          } else {
            finishReady();
          }
        }
      }, 3500);

      video.src = objectUrl;
    },
    []
  );

  const handleVideoFileSelect = useCallback(
    (file: File | undefined | null) => {
      if (!file) return;
      setRemuxNotice(null);
      setRemuxProgress(0);
      probeVideoFile(file);
    },
    [probeVideoFile]
  );

  const handleSubtitleFileSelect = useCallback(
    async (file: File | undefined | null) => {
      if (!file) return;
      setSubtitleError(null);
      try {
        const text = await file.text();
        const parsed = parseSubtitleFileText(text, file.name);
        if (parsed.cues.length === 0) {
          setSubtitleError(
            `No valid cues found in "${file.name}". Ensure it is a valid .srt or .vtt file.`
          );
          return;
        }
        setSubtitleSelection({
          file,
          track: parsed.track,
          cues: parsed.cues,
        });
      } catch {
        setSubtitleError(`Could not read subtitle file "${file.name}".`);
      }
    },
    []
  );

  const handleRemux = async () => {
    if (!selectedFile) return;
    if (!onRemuxFile) {
      setLocalError(
        'In-browser lossless remux engine is unavailable right now — try Send File via P2P or Dual-File Sync.'
      );
      return;
    }

    setIsRemuxing(true);
    setRemuxProgress(2);
    remuxMaxSeenRef.current = 0;
    setLocalError(null);
    setRemuxNotice('Loading lossless FFmpeg WebAssembly core...');

    try {
      const result = await onRemuxFile(selectedFile, (rawPct) => {
        if (!Number.isFinite(rawPct)) return;
        if (rawPct > 1) remuxMaxSeenRef.current = Math.max(remuxMaxSeenRef.current, rawPct);
        const normalized =
          rawPct <= 1 && remuxMaxSeenRef.current <= 1 ? rawPct * 100 : rawPct;
        const clamped = Math.max(2, Math.min(100, Math.round(normalized)));
        setRemuxProgress(clamped);
        setRemuxNotice(
          clamped < 15
            ? 'Preparing lossless MP4 container...'
            : `Losslessly remuxing streams to MP4 (${clamped}%)...`
        );
      });

      setRemuxProgress(100);
      setRemuxNotice('Lossless MP4 rescue complete! Ready to stream.');
      probeVideoFile(result.file, {
        existingUrl: result.objectUrl,
        transmuxed: true,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Lossless remux could not repackage this codec.';
      setLocalError(
        `${msg} You can still send the file via P2P or open it on both devices with Dual-File Sync.`
      );
      setRemuxNotice(null);
    } finally {
      setIsRemuxing(false);
    }
  };

  const handleSendP2P = async () => {
    if (!selectedFile || !onSendFileToFriend) return;
    setLocalError(null);
    try {
      await onSendFileToFriend(selectedFile);
      onClose();
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Could not start P2P file transfer.'
      );
    }
  };

  const handleLaunchLocal = async () => {
    if (!selectedFile || !probe.objectUrl || probe.status !== 'ready') return;
    setLocalError(null);
    handedOffUrlRef.current = probe.objectUrl;
    const cleanTitle = selectedFile.name.replace(/\.[^.]+$/, '') || selectedFile.name;
    try {
      await onStartLocalFile({
        file: selectedFile,
        objectUrl: probe.objectUrl,
        title: cleanTitle,
        durationSec: probe.durationSec,
        transmuxed: probe.transmuxed,
        subtitle: subtitleSelection,
      });
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Failed to start local movie stream.'
      );
    }
  };

  const handleLaunchDualSync = async () => {
    if (!selectedFile || !probe.objectUrl || probe.status !== 'ready') return;
    setLocalError(null);
    handedOffUrlRef.current = probe.objectUrl;
    const cleanTitle = selectedFile.name.replace(/\.[^.]+$/, '') || selectedFile.name;
    try {
      await onStartDualSync({
        file: selectedFile,
        objectUrl: probe.objectUrl,
        title: cleanTitle,
        durationSec: probe.durationSec,
        transmuxed: probe.transmuxed,
        subtitle: subtitleSelection,
      });
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Failed to start Dual-File Sync.'
      );
    }
  };

  const urlInfo = useMemo(() => classifyUrl(urlInput), [urlInput]);

  const handleLaunchUrl = async (override?: { url: string; title: string }) => {
    const targetRaw = override ? override.url : urlInput;
    const info = classifyUrl(targetRaw);
    if (!info.valid) {
      setLocalError(info.hint);
      return;
    }
    setLocalError(null);
    const derivedTitle =
      override?.title ||
      urlTitle.trim() ||
      (info.type === 'youtube'
        ? `YouTube (${info.youtubeVideoId})`
        : info.type === 'hls'
          ? 'HLS Watch Stream'
          : 'Web Video Stream');

    try {
      await onStartUrlStream({
        rawUrl: info.normalizedUrl,
        detectedType: info.type,
        title: derivedTitle,
        youtubeVideoId: info.youtubeVideoId,
        subtitle: info.type === 'youtube' ? null : subtitleSelection,
      });
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Failed to start URL stream.'
      );
    }
  };

  const handleLaunchScreenShare = async () => {
    setLocalError(null);
    try {
      await onStartScreenShare({ subtitle: subtitleSelection });
    } catch (err) {
      setLocalError(
        err instanceof Error
          ? err.message
          : 'Screen capture was cancelled or blocked by the browser.'
      );
    }
  };

  const tabItems: RubberSegmentItem[] = useMemo(
    () => [
      {
        value: 'local-file',
        label: 'VLC / File',
        icon: <FolderOpen className="h-3.5 w-3.5 shrink-0" />,
      },
      {
        value: 'screen',
        label: 'Screen Share',
        icon: <MonitorPlay className="h-3.5 w-3.5 shrink-0" />,
      },
      {
        value: 'url',
        label: 'URL / YouTube',
        icon: <Globe className="h-3.5 w-3.5 shrink-0" />,
      },
      {
        value: 'dual-sync',
        label: 'Dual Sync',
        icon: <Users className="h-3.5 w-3.5 shrink-0" />,
      },
    ],
    []
  );

  const dualSyncFilenameMismatch = useMemo(() => {
    if (
      activeTab !== 'dual-sync' ||
      !selectedFile ||
      currentSource?.type !== 'dual-sync' ||
      !currentSource.fileName
    ) {
      return false;
    }
    return currentSource.fileName !== selectedFile.name;
  }, [activeTab, selectedFile, currentSource]);

  if (!open) return null;

  const activeError = errorMessage || localError;

  const renderSubtitlePicker = () => (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="grid h-8 w-8 place-items-center rounded-xl bg-cyan-500/15 text-cyan-300 border border-cyan-400/25">
            <Captions className="h-4 w-4" />
          </span>
          <div>
            <p className="text-xs font-semibold text-slate-100">
              Optional Subtitles (.srt / .vtt)
            </p>
            <p className="text-[11px] text-slate-400">
              {subtitleSelection
                ? `${subtitleSelection.file.name} • ${subtitleSelection.cues.length} cues synced`
                : 'Synced cleanly over P2P DataChannel to your friend'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {subtitleSelection && (
            <button
              type="button"
              onClick={() => {
                setSubtitleSelection(null);
                setSubtitleError(null);
                if (subtitleInputRef.current) subtitleInputRef.current.value = '';
              }}
              className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
            >
              Remove
            </button>
          )}
          <button
            type="button"
            onClick={() => subtitleInputRef.current?.click()}
            className="rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-500/20 cursor-pointer"
          >
            {subtitleSelection ? 'Replace .srt/.vtt' : 'Choose .srt / .vtt'}
          </button>
        </div>
      </div>

      <input
        ref={subtitleInputRef}
        type="file"
        accept={SUBTITLE_ACCEPT}
        className="sr-only"
        onChange={(e) => handleSubtitleFileSelect(e.target.files?.[0])}
      />

      {subtitleError && (
        <p className="mt-2 text-xs text-amber-300">{subtitleError}</p>
      )}
    </div>
  );

  const renderDropzoneAndProbe = (mode: 'local-file' | 'dual-sync') => (
    <div className="space-y-3.5">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) handleVideoFileSelect(dropped);
        }}
        onClick={() => videoInputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            videoInputRef.current?.click();
          }
        }}
        className={`group relative flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border border-dashed px-5 py-7 text-center transition-all ${
          dragActive
            ? 'border-cyan-400 bg-cyan-500/12 shadow-[0_0_32px_rgba(34,211,238,0.18)]'
            : selectedFile
              ? 'border-violet-400/45 bg-violet-500/[0.07] hover:border-violet-400/70'
              : 'border-white/15 bg-white/[0.025] hover:border-violet-400/50 hover:bg-white/[0.04]'
        }`}
      >
        <input
          ref={videoInputRef}
          type="file"
          accept={VIDEO_ACCEPT}
          className="sr-only"
          onChange={(e) => handleVideoFileSelect(e.target.files?.[0])}
        />

        <div className="grid h-12 w-12 place-items-center rounded-2xl border border-violet-400/30 bg-gradient-to-br from-violet-500/25 to-cyan-500/20 text-violet-200 shadow-inner">
          {selectedFile ? <FileVideo className="h-6 w-6" /> : <Upload className="h-6 w-6" />}
        </div>

        <div className="space-y-1">
          <p className="text-sm font-semibold text-white">
            {selectedFile ? selectedFile.name : 'Choose Video or Drop Movie File'}
          </p>
          <p className="text-xs text-slate-400">
            {selectedFile
              ? `${formatBytes(selectedFile.size)} • ${getFileExtension(selectedFile.name)}${
                  probe.durationSec ? ` • ${formatDuration(probe.durationSec)}` : ''
                }${probe.width && probe.height ? ` • ${probe.width}×${probe.height}` : ''}`
              : 'Supports MP4, M4V, MOV, WebM, MKV, AVI, TS'}
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/8 px-3 py-1 text-xs font-medium text-slate-200 transition group-hover:border-violet-400/40 group-hover:bg-violet-500/20">
          <FolderOpen className="h-3.5 w-3.5 text-cyan-300" />
          {selectedFile ? 'Change Video File' : 'Choose Video'}
        </span>
      </div>

      {/* Probe Status / Format Rescue */}
      {probe.status === 'probing' && (
        <div className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.04] px-3.5 py-2.5 text-xs text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
          <span>Checking browser codec compatibility...</span>
        </div>
      )}

      {probe.status === 'ready' && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
            <span className="font-medium">
              {probe.transmuxed
                ? 'Lossless MP4 Rescued & Ready to Stream'
                : 'Native Playback Ready'}
            </span>
          </div>
          {mode === 'local-file' && (
            <button
              type="button"
              onClick={() => setActiveTab('dual-sync')}
              className="text-[11px] font-medium text-cyan-300 underline decoration-cyan-400/50 underline-offset-2 hover:text-cyan-200 cursor-pointer"
            >
              Both have this file? Switch to Dual Sync
            </button>
          )}
        </div>
      )}

      {probe.status === 'unsupported' && selectedFile && (
        <SpotlightCard
          className="!rounded-2xl !border !border-amber-400/35 !bg-[#16121f]/90 !p-4"
          spotlightColor="#f59e0b"
          intensity={0.14}
        >
          <div className="space-y-3">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <div className="space-y-1">
                <p className="text-xs font-semibold text-amber-200">
                  Format Rescue Needed ({getFileExtension(selectedFile.name)})
                </p>
                <p className="text-xs leading-relaxed text-slate-300">
                  {probe.reason ||
                    'Your browser cannot natively decode this container. Rescue it cleanly with zero crashes:'}
                </p>
              </div>
            </div>

            {isRemuxing && (
              <div className="space-y-1.5 rounded-xl border border-violet-400/25 bg-black/30 p-3">
                <div className="flex items-center justify-between text-[11px] font-medium text-violet-200">
                  <span className="flex items-center gap-1.5">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
                    {remuxNotice || 'Remuxing to MP4...'}
                  </span>
                  <span className="font-mono tabular-nums">{remuxProgress}%</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-violet-500 via-fuchsia-400 to-cyan-400 transition-all duration-200"
                    style={{ width: `${remuxProgress}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={isRemuxing || isStarting}
                onClick={handleRemux}
                className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/25 px-3 py-2 text-xs font-semibold text-white transition hover:bg-violet-500/35 disabled:opacity-50 cursor-pointer"
              >
                <Wand2 className="h-3.5 w-3.5 text-cyan-300" />
                Remux to MP4 in Browser (Lossless)
              </button>

              {onSendFileToFriend && (
                <button
                  type="button"
                  disabled={isRemuxing || isStarting}
                  onClick={handleSendP2P}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25 disabled:opacity-50 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  Send File to Friend via P2P
                </button>
              )}

              {mode === 'local-file' && (
                <button
                  type="button"
                  disabled={isRemuxing || isStarting}
                  onClick={() => setActiveTab('dual-sync')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/8 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/12 disabled:opacity-50 cursor-pointer"
                >
                  <Users className="h-3.5 w-3.5" />
                  Switch to Dual-File Sync
                </button>
              )}
            </div>
          </div>
        </SpotlightCard>
      )}

      {remuxNotice && !isRemuxing && probe.status === 'ready' && (
        <p className="text-xs font-medium text-emerald-300">{remuxNotice}</p>
      )}
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-[#04050a]/80 p-3 sm:p-5 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-labelledby="stream-studio-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isStarting && !isRemuxing) {
          onClose();
        }
      }}
    >
      <BorderGlow
        className="w-full max-w-2xl max-h-[92dvh] shadow-[0_28px_90px_rgba(0,0,0,0.85)]"
        backgroundColor="#0b0d16"
        borderRadius={24}
        colors={['#8b5cf6', '#a78bfa', '#22d3ee']}
        glowColor="263 85 68"
        glowIntensity={0.85}
        fillOpacity={0.28}
      >
        <div className="flex max-h-[92dvh] flex-col">
          {/* Header */}
          <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4 sm:px-6">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="grid h-7 w-7 place-items-center rounded-lg bg-gradient-to-br from-violet-500/30 to-cyan-500/25 border border-violet-400/35 text-violet-200">
                  <Tv className="h-4 w-4" />
                </span>
                <h2
                  id="stream-studio-title"
                  className="font-display text-lg sm:text-xl font-bold tracking-tight"
                >
                  <GradientText
                    colors={['#f4f5fb', '#c4b5fd', '#22d3ee']}
                    animationSpeed={7}
                  >
                    Watch-Together Stream Studio
                  </GradientText>
                </h2>
              </div>
              <p className="text-xs text-slate-400">
                Stream from iPad VLC, desktop screen, YouTube/HLS, or dual 4K local sync — audio & movie only.
              </p>
            </div>

            <button
              type="button"
              onClick={onClose}
              disabled={isStarting || isRemuxing}
              aria-label="Close Stream Studio"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-slate-300 transition hover:bg-white/12 hover:text-white disabled:opacity-40 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* 4-Mode RubberSegment Tabs */}
          <div className="border-b border-white/8 bg-white/[0.015] px-4 py-3 sm:px-6 overflow-x-auto">
            <RubberSegment
              items={tabItems}
              value={activeTab}
              onChange={(val) => {
                setLocalError(null);
                setActiveTab(val as StudioTabMode);
              }}
              size="md"
              radius={14}
              equalSlots={false}
              trackColor="rgba(18, 21, 36, 0.95)"
              thumbColor="#7c3aed"
              textColor="#a1a8c5"
              activeTextColor="#ffffff"
              className="w-full min-w-max sm:min-w-0"
              aria-label="Stream source mode"
            />
          </div>

          {/* Body */}
          <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
            {activeError && (
              <div className="flex items-start gap-2.5 rounded-xl border border-rose-400/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                <span>{activeError}</span>
              </div>
            )}

            {/* TAB 1: iPad / Device Video (VLC Folder) */}
            {activeTab === 'local-file' && (
              <div className="space-y-4">
                <div className="rounded-2xl border border-violet-400/25 bg-gradient-to-r from-violet-500/12 via-indigo-500/8 to-cyan-500/10 p-3.5">
                  <div className="flex items-start gap-2.5">
                    <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" />
                    <div className="space-y-1">
                      <p className="text-xs font-semibold text-white">
                        iPad + VLC Direct Movie Picker
                        {isIPadOrIOS && (
                          <span className="ml-2 rounded-full border border-cyan-400/35 bg-cyan-400/15 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                            iPadOS Detected
                          </span>
                        )}
                      </p>
                      <p className="text-xs leading-relaxed text-slate-300">
                        On iPad, tap <strong className="text-white">Choose Video</strong> →{' '}
                        <strong className="text-white">Browse</strong> →{' '}
                        <strong className="text-white">On My iPad</strong> →{' '}
                        <strong className="text-cyan-200">VLC</strong> to pick any movie directly.
                      </p>
                    </div>
                  </div>
                </div>

                {renderDropzoneAndProbe('local-file')}
                {renderSubtitlePicker()}

                <div className="flex items-center justify-end gap-3 pt-1">
                  <SpecularButton
                    size="md"
                    radius={14}
                    tint="#8b5cf6"
                    tintOpacity={0.28}
                    lineColor="#22d3ee"
                    disabled={
                      !selectedFile ||
                      probe.status !== 'ready' ||
                      isStarting ||
                      isRemuxing
                    }
                    onClick={handleLaunchLocal}
                  >
                    {isStarting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Starting Stream...
                      </>
                    ) : (
                      <>
                        <Play className="h-4 w-4 fill-current" />
                        Stream Movie to Room
                      </>
                    )}
                  </SpecularButton>
                </div>
              </div>
            )}

            {/* TAB 2: Screen / VLC App Share */}
            {activeTab === 'screen' && (
              <div className="space-y-4">
                {canScreenShare ? (
                  <>
                    <SpotlightCard
                      className="!rounded-2xl !border !border-white/12 !bg-white/[0.03] !p-5"
                      spotlightColor="#8b5cf6"
                      intensity={0.18}
                    >
                      <div className="flex flex-col items-center gap-4 text-center">
                        <div className="grid h-14 w-14 place-items-center rounded-2xl border border-cyan-400/35 bg-gradient-to-br from-violet-500/25 to-cyan-500/20 text-cyan-200">
                          <MonitorPlay className="h-7 w-7" />
                        </div>
                        <div className="space-y-1.5 max-w-md">
                          <h3 className="font-display text-base font-semibold text-white">
                            Share Screen or Desktop VLC Window + Audio
                          </h3>
                          <p className="text-xs leading-relaxed text-slate-300">
                            Capture your VLC player window, browser tab, or full display in real time. For synced movie sound on Chrome/Edge, check{' '}
                            <strong className="text-cyan-200">Share tab/system audio</strong> in the browser prompt.
                          </p>
                        </div>

                        <SpecularButton
                          size="lg"
                          radius={16}
                          tint="#8b5cf6"
                          tintOpacity={0.32}
                          lineColor="#22d3ee"
                          disabled={isStarting}
                          onClick={handleLaunchScreenShare}
                        >
                          {isStarting ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin" />
                              Requesting Screen Share...
                            </>
                          ) : (
                            <>
                              <MonitorPlay className="h-4 w-4" />
                              Share Screen / VLC Window + Audio
                            </>
                          )}
                        </SpecularButton>
                      </div>
                    </SpotlightCard>

                    {renderSubtitlePicker()}
                  </>
                ) : (
                  <SpotlightCard
                    className="!rounded-2xl !border !border-cyan-400/25 !bg-[#111424]/90 !p-5"
                    spotlightColor="#22d3ee"
                    intensity={0.14}
                  >
                    <div className="space-y-4">
                      <div className="flex items-start gap-3">
                        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-300">
                          <Tv className="h-5 w-5" />
                        </span>
                        <div className="space-y-1.5">
                          <h3 className="text-sm font-semibold text-white">
                            Screen Capture Blocked by iPadOS Safari
                          </h3>
                          <p className="text-xs leading-relaxed text-slate-300">
                            This Safari / iPadOS version does not allow websites to record system or VLC app screens via{' '}
                            <code className="rounded bg-white/10 px-1 py-0.5 font-mono text-[11px] text-cyan-200">
                              getDisplayMedia
                            </code>
                            . Switch seamlessly with zero errors using either option below:
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2.5">
                        <button
                          type="button"
                          onClick={() => setActiveTab('local-file')}
                          className="inline-flex items-center gap-2 rounded-xl border border-violet-400/40 bg-violet-500/25 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-violet-500/35 cursor-pointer"
                        >
                          <FolderOpen className="h-4 w-4 text-cyan-300" />
                          Local VLC File (On My iPad → VLC)
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTab('url')}
                          className="inline-flex items-center gap-2 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-4 py-2.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25 cursor-pointer"
                        >
                          <Globe className="h-4 w-4" />
                          Stream URL / YouTube / HLS
                        </button>
                      </div>
                    </div>
                  </SpotlightCard>
                )}
              </div>
            )}

            {/* TAB 3: Any URL / YouTube / HLS */}
            {activeTab === 'url' && (
              <div className="space-y-4">
                <div className="space-y-2.5 rounded-2xl border border-white/10 bg-white/[0.025] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="vesper-stream-url"
                      className="text-xs font-semibold text-slate-200"
                    >
                      Paste YouTube, HLS (.m3u8), or Direct Video URL
                    </label>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                        urlInfo.type === 'youtube'
                          ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                          : urlInfo.type === 'hls'
                            ? 'border-cyan-400/35 bg-cyan-500/15 text-cyan-200'
                            : urlInfo.valid
                              ? 'border-violet-400/35 bg-violet-500/15 text-violet-200'
                              : 'border-white/12 bg-white/5 text-slate-400'
                      }`}
                    >
                      {urlInfo.type === 'youtube' ? (
                        <Clapperboard className="h-3 w-3" />
                      ) : (
                        <Film className="h-3 w-3" />
                      )}
                      {urlInfo.pillLabel}
                    </span>
                  </div>

                  <input
                    id="vesper-stream-url"
                    type="url"
                    value={urlInput}
                    onChange={(e) => {
                      setLocalError(null);
                      setUrlInput(e.target.value);
                    }}
                    placeholder="https://www.youtube.com/watch?v=... or https://.../stream.m3u8 or .mp4"
                    className="w-full rounded-xl border border-white/12 bg-[#07080d]/85 px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-violet-400/60 focus:outline-none focus:ring-2 focus:ring-violet-500/25"
                  />

                  <p className="text-[11px] text-slate-400">{urlInfo.hint}</p>

                  <input
                    type="text"
                    value={urlTitle}
                    onChange={(e) => setUrlTitle(e.target.value)}
                    placeholder="Optional Watch Party title (e.g. Movie Night)"
                    className="w-full rounded-xl border border-white/10 bg-[#07080d]/60 px-3.5 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:border-cyan-400/50 focus:outline-none"
                  />
                </div>

                {/* Quick Sample Instant-Test Buttons */}
                <div className="space-y-2">
                  <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                    Instant Test Samples
                  </p>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {SAMPLE_STREAMS.map((sample) => (
                      <button
                        key={sample.id}
                        type="button"
                        disabled={isStarting}
                        onClick={() => {
                          setUrlInput(sample.url);
                          setUrlTitle(sample.title);
                          void handleLaunchUrl({
                            url: sample.url,
                            title: sample.title,
                          });
                        }}
                        className="flex flex-col items-start gap-1 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-left transition hover:border-violet-400/45 hover:bg-violet-500/10 cursor-pointer disabled:opacity-50"
                      >
                        <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                          {sample.badge}
                        </span>
                        <span className="text-xs font-medium text-slate-100 line-clamp-1">
                          {sample.label}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                {urlInfo.type !== 'youtube' && renderSubtitlePicker()}

                <div className="flex items-center justify-end gap-3 pt-1">
                  <SpecularButton
                    size="md"
                    radius={14}
                    tint="#8b5cf6"
                    tintOpacity={0.28}
                    lineColor="#22d3ee"
                    disabled={!urlInfo.valid || isStarting}
                    onClick={() => handleLaunchUrl()}
                  >
                    {isStarting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Connecting Stream...
                      </>
                    ) : (
                      <>
                        <Play className="h-4 w-4 fill-current" />
                        Start URL Watch Party
                      </>
                    )}
                  </SpecularButton>
                </div>
              </div>
            )}

            {/* TAB 4: Dual-File Sync Watch */}
            {activeTab === 'dual-sync' && (
              <div className="space-y-4">
                <div className="rounded-2xl border border-cyan-400/25 bg-gradient-to-r from-cyan-500/12 via-violet-500/10 to-transparent p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-white flex items-center gap-1.5">
                      <HardDriveUpload className="h-4 w-4 text-cyan-300" />
                      Dual-File Sync Watch (Zero Upload 4K)
                    </p>
                    <ShinyText
                      text="Millisecond Sync"
                      color="#94a3b8"
                      shineColor="#67e8f9"
                      speed={3}
                      className="text-[11px] font-semibold"
                    />
                  </div>
                  <p className="text-xs leading-relaxed text-slate-300">
                    Both peers pick the same movie file locally for crisp native 4K playback while Vesper syncs play, pause, seek, and subtitles over P2P.
                  </p>
                </div>

                {/* Partner Dual-Sync File Expectation + Friend Readiness Badges */}
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-200">
                      Friend Readiness
                    </span>
                    {currentSource?.type === 'dual-sync' && currentSource.fileName && (
                      <span className="truncate max-w-[260px] rounded-full border border-violet-400/30 bg-violet-500/15 px-2.5 py-0.5 text-[11px] text-violet-200">
                        Active: {currentSource.fileName}
                      </span>
                    )}
                  </div>

                  {peers.length === 0 ? (
                    <p className="text-xs text-slate-400">
                      Waiting for a friend to join this room — you can still queue your local file now!
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      {peers.map((peer) => {
                        const isReady = Boolean(peerReadyMap[peer.peerId]);
                        return (
                          <span
                            key={peer.peerId}
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
                              isReady
                                ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                                : 'border-amber-400/25 bg-amber-500/10 text-amber-200'
                            }`}
                          >
                            {isReady ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <RefreshCw className="h-3 w-3 animate-spin text-amber-300" />
                            )}
                            <span>{peer.displayName}</span>
                            <span className="opacity-75">
                              {isReady ? 'Ready' : 'Waiting for file'}
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {dualSyncFilenameMismatch && (
                    <p className="text-[11px] text-amber-300">
                      Heads up: your filename differs from "{currentSource?.fileName}". Sync still works if it is the same cut/duration!
                    </p>
                  )}
                </div>

                {renderDropzoneAndProbe('dual-sync')}
                {renderSubtitlePicker()}

                <div className="flex items-center justify-end gap-3 pt-1">
                  <SpecularButton
                    size="md"
                    radius={14}
                    tint="#06b6d4"
                    tintOpacity={0.28}
                    lineColor="#a78bfa"
                    disabled={
                      !selectedFile ||
                      probe.status !== 'ready' ||
                      isStarting ||
                      isRemuxing
                    }
                    onClick={handleLaunchDualSync}
                  >
                    {isStarting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Syncing File...
                      </>
                    ) : (
                      <>
                        <Users className="h-4 w-4" />
                        {currentSource?.type === 'dual-sync'
                          ? 'Ready & Sync My Local File'
                          : 'Start Dual-File Sync Watch'}
                      </>
                    )}
                  </SpecularButton>
                </div>
              </div>
            )}
          </div>
        </div>
      </BorderGlow>
    </div>
  );
};

export default StreamStudioModal;
