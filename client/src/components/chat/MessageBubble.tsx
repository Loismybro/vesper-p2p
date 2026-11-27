import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCheck,
  Clock,
  CornerUpLeft,
  Download,
  FileArchive,
  FileAudio,
  FileCode2,
  FileText,
  Film,
  Image as ImageIcon,
  Pause,
  Pencil,
  Play,
  SmilePlus,
  Trash2,
  X,
} from 'lucide-react';
import type { ChatMessage, TransferPurpose } from '../../types/protocol';

export const QUICK_REACTION_EMOJIS = ['❤️', '😂', '🔥', '👍', '😮', '😢'] as const;

export interface BubbleTransferProgress {
  transferId: string;
  fileName: string;
  purpose: TransferPurpose;
  direction: 'send' | 'receive';
  progress: number;
  totalBytes: number;
  transferredBytes: number;
}

export interface MessageBubbleProps {
  message: ChatMessage;
  isSelf: boolean;
  selfPeerId: string;
  senderColor?: string;
  isGroupStart?: boolean;
  isGroupEnd?: boolean;
  showTimestamp?: boolean;
  mediaUrl?: string | null;
  transferProgress?: BubbleTransferProgress | null;
  waitingForPeer?: boolean;
  searchQuery?: string;
  isHighlighted?: boolean;
  activeVoiceMessageId?: string | null;
  onActivateVoice?: (messageId: string | null) => void;
  onReply?: (message: ChatMessage) => void;
  onEdit?: (messageId: string, newText: string) => void;
  onDelete?: (messageId: string) => void;
  onToggleReaction?: (messageId: string, emoji: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  onOpenImage?: (message: ChatMessage, resolvedSrc: string) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDurationSec(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function computeTransferPercent(transfer?: BubbleTransferProgress | null): number {
  if (!transfer) return 0;
  if (transfer.totalBytes > 0) {
    return Math.min(
      100,
      Math.max(0, Math.round((transfer.transferredBytes / transfer.totalBytes) * 100))
    );
  }
  const normalized =
    transfer.progress <= 1 ? transfer.progress * 100 : transfer.progress;
  return Math.min(100, Math.max(0, Math.round(normalized)));
}

function normalizeWaveform(waveform?: number[]): number[] {
  const TARGET_BARS = 32;
  if (!waveform || waveform.length === 0) {
    return Array.from({ length: TARGET_BARS }, (_, i) => {
      const wave = 0.32 + 0.48 * Math.abs(Math.sin(i * 0.52 + 0.7));
      return Number(wave.toFixed(2));
    });
  }
  if (waveform.length === TARGET_BARS) {
    return waveform.map((v) => Math.min(1, Math.max(0.12, v)));
  }
  return Array.from({ length: TARGET_BARS }, (_, i) => {
    const idx = Math.min(
      waveform.length - 1,
      Math.floor((i / TARGET_BARS) * waveform.length)
    );
    return Math.min(1, Math.max(0.12, waveform[idx] ?? 0.2));
  });
}

function highlightMatches(
  text: string,
  query: string,
  keyPrefix: string
): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed) return text;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={`${keyPrefix}-hl-${idx}`}
        className="rounded bg-cyan-300/30 px-0.5 text-cyan-100 ring-1 ring-cyan-300/40"
      >
        {part}
      </mark>
    ) : (
      part
    )
  );
}

function renderFormattedText(
  text: string,
  searchQuery = ''
): React.ReactNode[] {
  // Tokenize inline code, bold, italic, and http(s) URLs without HTML injection
  const tokenRegex =
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|https?:\/\/[^\s<>"']+)/g;
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const plain = text.slice(lastIndex, match.index);
      nodes.push(
        <React.Fragment key={`t-${keyCounter++}`}>
          {highlightMatches(plain, searchQuery, `p-${keyCounter}`)}
        </React.Fragment>
      );
    }

    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      const inner = token.slice(1, -1);
      nodes.push(
        <code
          key={`c-${keyCounter++}`}
          className="rounded-md border border-white/10 bg-black/35 px-1.5 py-0.5 font-mono text-[0.84em] text-cyan-200"
        >
          {highlightMatches(inner, searchQuery, `c-${keyCounter}`)}
        </code>
      );
    } else if (
      token.startsWith('**') &&
      token.endsWith('**') &&
      token.length >= 4
    ) {
      const inner = token.slice(2, -2);
      nodes.push(
        <strong key={`b-${keyCounter++}`} className="font-semibold text-white">
          {highlightMatches(inner, searchQuery, `b-${keyCounter}`)}
        </strong>
      );
    } else if (
      token.startsWith('*') &&
      token.endsWith('*') &&
      token.length >= 2
    ) {
      const inner = token.slice(1, -1);
      nodes.push(
        <em key={`i-${keyCounter++}`} className="italic text-slate-100">
          {highlightMatches(inner, searchQuery, `i-${keyCounter}`)}
        </em>
      );
    } else if (/^https?:\/\//i.test(token)) {
      let cleanUrl = token;
      let trailing = '';
      while (/[.,!?;:)\]]$/.test(cleanUrl)) {
        trailing = cleanUrl.slice(-1) + trailing;
        cleanUrl = cleanUrl.slice(0, -1);
      }
      nodes.push(
        <React.Fragment key={`u-${keyCounter++}`}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-cyan-300 underline decoration-cyan-400/45 underline-offset-2 transition hover:text-cyan-200"
          >
            {highlightMatches(cleanUrl, searchQuery, `u-${keyCounter}`)}
          </a>
          {trailing}
        </React.Fragment>
      );
    } else {
      nodes.push(token);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex);
    nodes.push(
      <React.Fragment key={`t-${keyCounter++}`}>
        {highlightMatches(tail, searchQuery, `tail-${keyCounter}`)}
      </React.Fragment>
    );
  }

  return nodes;
}

function pickFileIcon(mimeType = '', fileName = '') {
  const lower = `${mimeType} ${fileName}`.toLowerCase();
  if (lower.includes('image')) return ImageIcon;
  if (lower.includes('video') || /\.(mp4|mkv|mov|webm|avi)\b/.test(lower)) {
    return Film;
  }
  if (lower.includes('audio') || /\.(mp3|wav|ogg|m4a|flac)\b/.test(lower)) {
    return FileAudio;
  }
  if (/\.(zip|rar|7z|tar|gz)\b/.test(lower)) return FileArchive;
  if (/\.(ts|tsx|js|jsx|json|py|rs|go|md|html|css)\b/.test(lower)) {
    return FileCode2;
  }
  return FileText;
}

const SPEED_OPTIONS = [1, 1.5, 2] as const;

interface VoiceWaveformPlayerProps {
  messageId: string;
  src: string | null;
  durationMs?: number;
  waveform?: number[];
  isSelf: boolean;
  activeVoiceMessageId?: string | null;
  onActivateVoice?: (messageId: string | null) => void;
}

function VoiceWaveformPlayer({
  messageId,
  src,
  durationMs,
  waveform,
  isSelf,
  activeVoiceMessageId,
  onActivateVoice,
}: VoiceWaveformPlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState((durationMs ?? 0) / 1000);

  const bars = useMemo(() => normalizeWaveform(waveform), [waveform]);
  const speed = SPEED_OPTIONS[speedIdx] ?? 1;

  useEffect(() => {
    if (durationMs && durationMs > 0 && durationSec <= 0) {
      setDurationSec(durationMs / 1000);
    }
  }, [durationMs, durationSec]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.playbackRate = speed;
  }, [speed]);

  useEffect(() => {
    if (
      activeVoiceMessageId !== undefined &&
      activeVoiceMessageId !== messageId &&
      playing
    ) {
      audioRef.current?.pause();
      setPlaying(false);
    }
  }, [activeVoiceMessageId, messageId, playing]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        setCurrentTimeSec(audio.currentTime || 0);
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          setDurationSec(audio.duration);
        }
        raf = requestAnimationFrame(tick);
      }
    };
    if (playing) {
      raf = requestAnimationFrame(tick);
    }
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio || !src) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
      onActivateVoice?.(null);
      return;
    }
    onActivateVoice?.(messageId);
    audio.playbackRate = speed;
    try {
      await audio.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  const cycleSpeed = () => {
    setSpeedIdx((prev) => (prev + 1) % SPEED_OPTIONS.length);
  };

  const seekAtClientX = (clientX: number) => {
    const audio = audioRef.current;
    const track = trackRef.current;
    if (!audio || !track || durationSec <= 0) return;
    const rect = track.getBoundingClientRect();
    const ratio = Math.min(
      1,
      Math.max(0, (clientX - rect.left) / Math.max(1, rect.width))
    );
    const nextSec = ratio * durationSec;
    audio.currentTime = nextSec;
    setCurrentTimeSec(nextSec);
  };

  const progressRatio =
    durationSec > 0 ? Math.min(1, Math.max(0, currentTimeSec / durationSec)) : 0;

  return (
    <div className="flex min-w-[232px] max-w-[300px] items-center gap-2.5 sm:min-w-[260px]">
      {src && (
        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setDurationSec(d);
          }}
          onEnded={() => {
            setPlaying(false);
            setCurrentTimeSec(0);
            onActivateVoice?.(null);
          }}
          onPause={() => setPlaying(false)}
        />
      )}

      <button
        type="button"
        onClick={togglePlay}
        disabled={!src}
        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition active:scale-95 disabled:opacity-45 ${
          isSelf
            ? 'bg-white text-violet-950 shadow-[0_4px_14px_rgba(255,255,255,0.28)] hover:bg-cyan-50'
            : 'bg-cyan-400/20 text-cyan-200 ring-1 ring-cyan-400/40 hover:bg-cyan-400/30'
        }`}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
      >
        {playing ? (
          <Pause className="h-4 w-4 fill-current" />
        ) : (
          <Play className="ml-0.5 h-4 w-4 fill-current" />
        )}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-label="Voice note playback progress"
          aria-valuemin={0}
          aria-valuemax={Math.round(durationSec * 1000)}
          aria-valuenow={Math.round(currentTimeSec * 1000)}
          onClick={(e) => seekAtClientX(e.clientX)}
          onPointerMove={(e) => {
            if (e.buttons === 1) seekAtClientX(e.clientX);
          }}
          onKeyDown={(e) => {
            const audio = audioRef.current;
            if (!audio || durationSec <= 0) return;
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              audio.currentTime = Math.min(durationSec, audio.currentTime + 2);
              setCurrentTimeSec(audio.currentTime);
            } else if (e.key === 'ArrowLeft') {
              e.preventDefault();
              audio.currentTime = Math.max(0, audio.currentTime - 2);
              setCurrentTimeSec(audio.currentTime);
            }
          }}
          className="flex h-7 cursor-pointer touch-none items-center gap-[2.5px] select-none"
        >
          {bars.map((amp, idx) => {
            const barFrac = (idx + 0.5) / bars.length;
            const active = barFrac <= progressRatio;
            return (
              <span
                key={idx}
                className={`flex-1 rounded-full transition-colors duration-100 ${
                  active
                    ? isSelf
                      ? 'bg-cyan-200 shadow-[0_0_6px_rgba(165,243,252,0.7)]'
                      : 'bg-cyan-300 shadow-[0_0_6px_rgba(34,211,238,0.65)]'
                    : isSelf
                      ? 'bg-white/30'
                      : 'bg-white/20'
                }`}
                style={{
                  height: `${Math.max(20, Math.round(amp * 100))}%`,
                }}
              />
            );
          })}
        </div>

        <div className="flex items-center justify-between text-[10.5px] font-mono tabular-nums opacity-80">
          <span>
            {playing || currentTimeSec > 0
              ? `${formatDurationSec(currentTimeSec)} / ${formatDurationSec(durationSec)}`
              : src
                ? formatDurationSec(durationSec)
                : 'Loading audio…'}
          </span>
          <button
            type="button"
            onClick={cycleSpeed}
            className="rounded-md bg-black/25 px-1.5 py-0.5 text-[10px] font-semibold tracking-tight text-white/90 transition hover:bg-black/40"
            title="Change playback speed"
          >
            {speed}x
          </button>
        </div>
      </div>
    </div>
  );
}

export function MessageBubble({
  message,
  isSelf,
  selfPeerId,
  senderColor = '#8b5cf6',
  isGroupStart = true,
  isGroupEnd = true,
  showTimestamp = true,
  mediaUrl,
  transferProgress,
  waitingForPeer = false,
  searchQuery = '',
  isHighlighted = false,
  activeVoiceMessageId,
  onActivateVoice,
  onReply,
  onEdit,
  onDelete,
  onToggleReaction,
  onJumpToMessage,
  onOpenImage,
}: MessageBubbleProps) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(message.text ?? '');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setDraftText(message.text ?? '');
  }, [message.text]);

  useEffect(() => {
    if (!confirmDelete) return;
    const timer = window.setTimeout(() => setConfirmDelete(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmDelete]);

  if (message.kind === 'system') {
    return (
      <div
        id={`msg-${message.id}`}
        className="my-2 flex justify-center px-3"
      >
        <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1 text-[11.5px] text-slate-300 backdrop-blur-md">
          <span>{message.text}</span>
          <span className="text-[10px] text-slate-500">
            {formatTime(message.createdAt)}
          </span>
        </div>
      </div>
    );
  }

  const resolvedMediaUrl = mediaUrl || message.media?.dataUrl || null;
  const isDeleted = Boolean(message.deletedAt);
  const transferPct = computeTransferPercent(transferProgress);
  const reactionsEntries = Object.entries(message.reactions ?? {}).filter(
    ([, peers]) => peers.length > 0
  );

  const cornerClasses = isSelf
    ? `${isGroupStart ? 'rounded-tr-2xl' : 'rounded-tr-md'} ${
        isGroupEnd ? 'rounded-br-md' : 'rounded-br-md'
      } rounded-tl-2xl rounded-bl-2xl`
    : `${isGroupStart ? 'rounded-tl-2xl' : 'rounded-tl-md'} ${
        isGroupEnd ? 'rounded-bl-md' : 'rounded-bl-md'
      } rounded-tr-2xl rounded-br-2xl`;

  const handleSaveEdit = () => {
    const trimmed = draftText.trim();
    if (!trimmed || trimmed === (message.text ?? '').trim()) {
      setEditing(false);
      setDraftText(message.text ?? '');
      return;
    }
    onEdit?.(message.id, trimmed);
    setEditing(false);
  };

  const renderStatusBadge = () => {
    if (!isSelf) return null;
    switch (message.status) {
      case 'sending':
        return waitingForPeer ? (
          <span
            className="inline-flex items-center gap-1 text-slate-400"
            title="Saved locally — will send automatically when a friend joins"
          >
            <Clock className="h-3 w-3" />
            <span>Waiting for friend</span>
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-slate-400">
            <Clock className="h-3 w-3 animate-pulse" />
            <span>Sending…</span>
          </span>
        );
      case 'sent':
        return (
          <span className="inline-flex items-center gap-1 text-slate-400">
            <Check className="h-3 w-3" />
            <span>Sent</span>
          </span>
        );
      case 'delivered':
        return (
          <span className="inline-flex items-center gap-1 text-slate-300">
            <CheckCheck className="h-3 w-3" />
            <span>Delivered</span>
          </span>
        );
      case 'read':
        return (
          <span className="inline-flex items-center gap-1 text-cyan-300">
            <CheckCheck className="h-3 w-3 text-cyan-300" />
            <span>Read</span>
          </span>
        );
      default:
        return null;
    }
  };

  const FileIconComponent = pickFileIcon(
    message.media?.mimeType,
    message.media?.name
  );

  return (
    <div
      id={`msg-${message.id}`}
      className={`group relative flex gap-2.5 px-2 sm:px-4 ${
        isSelf ? 'justify-end' : 'justify-start'
      } ${isGroupStart ? 'mt-2.5' : 'mt-0.5'}`}
    >
      {/* Incoming avatar column */}
      {!isSelf && (
        <div className="flex w-8 shrink-0 flex-col justify-end pb-1">
          {isGroupEnd ? (
            <div
              className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold text-white shadow-md ring-1 ring-white/15"
              style={{ backgroundColor: senderColor }}
              title={message.senderName}
            >
              {getInitials(message.senderName)}
            </div>
          ) : (
            <div className="w-8" />
          )}
        </div>
      )}

      <div
        className={`flex max-w-[84%] flex-col sm:max-w-[72%] lg:max-w-[64%] ${
          isSelf ? 'items-end' : 'items-start'
        }`}
      >
        {/* Sender header on incoming group start */}
        {!isSelf && isGroupStart && (
          <div className="mb-1 flex items-center gap-2 px-1">
            <span className="text-xs font-semibold text-slate-200">
              {message.senderName}
            </span>
          </div>
        )}

        <div
          className={`relative flex items-end gap-1.5 ${
            isSelf ? 'flex-row-reverse' : 'flex-row'
          }`}
        >
          {/* Main bubble */}
          <div
            className={`relative border px-3.5 py-2.5 text-[14.5px] leading-relaxed transition-all duration-300 ${cornerClasses} ${
              isHighlighted
                ? 'ring-2 ring-cyan-300 shadow-[0_0_24px_rgba(34,211,238,0.45)]'
                : ''
            } ${
              isSelf
                ? 'border-violet-400/35 bg-gradient-to-br from-violet-600/85 via-indigo-600/80 to-cyan-600/55 text-white shadow-[0_10px_30px_-14px_rgba(139,92,246,0.6)] backdrop-blur-xl'
                : 'border-white/10 bg-[#121626]/85 text-slate-100 shadow-[0_10px_28px_-14px_rgba(0,0,0,0.65)] backdrop-blur-xl'
            }`}
          >
            {/* Reply-to quote block */}
            {message.replyTo && !isDeleted && (
              <button
                type="button"
                onClick={() => onJumpToMessage?.(message.replyTo!.id)}
                className={`mb-2 flex w-full flex-col rounded-xl border-l-2 px-2.5 py-1.5 text-left transition ${
                  isSelf
                    ? 'border-cyan-300 bg-black/25 hover:bg-black/35'
                    : 'border-violet-400 bg-white/[0.06] hover:bg-white/[0.1]'
                }`}
              >
                <span className="text-[11px] font-semibold text-cyan-200">
                  {message.replyTo.senderName}
                </span>
                <span className="line-clamp-2 text-xs text-slate-300">
                  {message.replyTo.preview}
                </span>
              </button>
            )}

            {isDeleted ? (
              <p className="text-[13.5px] italic text-white/55">
                This message was deleted
              </p>
            ) : editing ? (
              <div className="flex min-w-[210px] flex-col gap-2 sm:min-w-[270px]">
                <textarea
                  autoFocus
                  rows={2}
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSaveEdit();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setEditing(false);
                      setDraftText(message.text ?? '');
                    }
                  }}
                  className="w-full resize-none rounded-xl border border-white/20 bg-black/35 px-2.5 py-1.5 text-sm text-white outline-none focus:border-cyan-300"
                />
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(false);
                      setDraftText(message.text ?? '');
                    }}
                    className="rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-white/20"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveEdit}
                    className="rounded-lg bg-cyan-400 px-2.5 py-1 text-xs font-semibold text-slate-950 hover:bg-cyan-300"
                  >
                    Save
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {/* Inline Image Message */}
                {message.kind === 'image' && (
                  <div className="relative overflow-hidden rounded-xl border border-white/10 bg-black/30">
                    {resolvedMediaUrl ? (
                      <button
                        type="button"
                        onClick={() => onOpenImage?.(message, resolvedMediaUrl)}
                        className="group/img relative block overflow-hidden text-left"
                      >
                        <img
                          src={resolvedMediaUrl}
                          alt={message.media?.name || 'Shared image'}
                          className="max-h-[320px] max-w-[280px] rounded-xl object-cover transition duration-300 group-hover/img:scale-[1.02] sm:max-w-[340px]"
                          loading="lazy"
                        />
                        <span className="pointer-events-none absolute right-2 bottom-2 rounded-lg bg-black/60 px-2 py-0.5 text-[10.5px] font-medium text-white/90 opacity-0 backdrop-blur-md transition group-hover/img:opacity-100">
                          Tap to zoom
                        </span>
                      </button>
                    ) : (
                      <div className="flex h-36 w-56 flex-col items-center justify-center gap-2 p-4 text-xs text-slate-300">
                        <ImageIcon className="h-6 w-6 text-cyan-300" />
                        <span className="truncate max-w-full">
                          {message.media?.name || 'Receiving image…'}
                        </span>
                      </div>
                    )}
                    {transferProgress && transferPct < 100 && (
                      <div className="absolute inset-x-0 bottom-0 bg-black/70 px-2.5 py-1.5 backdrop-blur-md">
                        <div className="mb-1 flex justify-between text-[10px] font-mono text-cyan-200">
                          <span>
                            {transferProgress.direction === 'send'
                              ? 'Sending photo'
                              : 'Receiving photo'}
                          </span>
                          <span>{transferPct}%</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-violet-400 to-cyan-300 transition-all"
                            style={{ width: `${transferPct}%` }}
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* File Download Card */}
                {message.kind === 'file' && (
                  <div className="flex min-w-[220px] max-w-[320px] flex-col gap-2 rounded-xl border border-white/12 bg-black/25 p-2.5">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-500/20 text-cyan-300 ring-1 ring-white/10">
                        <FileIconComponent className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-white">
                          {message.media?.name || 'Shared file'}
                        </div>
                        <div className="text-[11px] text-slate-300/80">
                          {formatBytes(message.media?.size ?? 0)}
                          {transferProgress && transferPct < 100
                            ? ` · ${transferPct}%`
                            : ''}
                        </div>
                      </div>
                      {resolvedMediaUrl ? (
                        <a
                          href={resolvedMediaUrl}
                          download={message.media?.name || 'download'}
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-cyan-400/20 text-cyan-200 ring-1 ring-cyan-400/35 transition hover:bg-cyan-400/30"
                          title="Download file"
                          aria-label={`Download ${message.media?.name || 'file'}`}
                        >
                          <Download className="h-4 w-4" />
                        </a>
                      ) : (
                        <span className="rounded-lg bg-white/10 px-2 py-1 text-[10px] text-slate-300">
                          {transferProgress ? `${transferPct}%` : 'Pending'}
                        </span>
                      )}
                    </div>

                    {transferProgress && transferPct < 100 && (
                      <div>
                        <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-violet-400 to-cyan-300 transition-all"
                            style={{ width: `${transferPct}%` }}
                          />
                        </div>
                        <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-300">
                          <span>
                            {transferProgress.direction === 'send'
                              ? 'Uploading P2P…'
                              : 'Receiving P2P…'}
                          </span>
                          <span>
                            {formatBytes(transferProgress.transferredBytes)} /{' '}
                            {formatBytes(transferProgress.totalBytes)}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Interactive Waveform Voice Note */}
                {message.kind === 'voice' && (
                  <VoiceWaveformPlayer
                    messageId={message.id}
                    src={resolvedMediaUrl}
                    durationMs={message.media?.durationMs}
                    waveform={message.media?.waveform}
                    isSelf={isSelf}
                    activeVoiceMessageId={activeVoiceMessageId}
                    onActivateVoice={onActivateVoice}
                  />
                )}

                {/* Text body with Markdown-lite */}
                {message.text && (
                  <div className="whitespace-pre-wrap break-words">
                    {renderFormattedText(message.text, searchQuery)}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Hover / Tap Action Bar */}
          {!isDeleted && !editing && (
            <div
              className={`relative flex items-center gap-0.5 self-center transition-opacity ${
                pickerOpen || confirmDelete
                  ? 'opacity-100'
                  : 'opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100'
              }`}
            >
              <button
                type="button"
                onClick={() => setPickerOpen((v) => !v)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-[#141829]/90 text-slate-300 transition hover:bg-white/15 hover:text-white"
                title="React"
                aria-label="Add reaction"
              >
                <SmilePlus className="h-3.5 w-3.5" />
              </button>

              {onReply && (
                <button
                  type="button"
                  onClick={() => {
                    setPickerOpen(false);
                    onReply(message);
                  }}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-[#141829]/90 text-slate-300 transition hover:bg-white/15 hover:text-white"
                  title="Reply"
                  aria-label="Reply to message"
                >
                  <CornerUpLeft className="h-3.5 w-3.5" />
                </button>
              )}

              {isSelf && message.kind === 'text' && onEdit && (
                <button
                  type="button"
                  onClick={() => {
                    setPickerOpen(false);
                    setEditing(true);
                  }}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-[#141829]/90 text-slate-300 transition hover:bg-white/15 hover:text-white"
                  title="Edit"
                  aria-label="Edit message"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}

              {isSelf && onDelete && (
                confirmDelete ? (
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmDelete(false);
                      onDelete(message.id);
                    }}
                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-rose-400/50 bg-rose-500/25 px-2 text-[10.5px] font-semibold text-rose-100 transition hover:bg-rose-500/40"
                  >
                    Delete?
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-white/10 bg-[#141829]/90 text-slate-300 transition hover:bg-rose-500/20 hover:text-rose-200"
                    title="Delete"
                    aria-label="Delete message"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )
              )}

              {/* Quick Emoji Picker Popover */}
              {pickerOpen && (
                <div
                  className={`absolute bottom-9 z-30 flex items-center gap-1 rounded-full border border-white/15 bg-[#101322]/95 px-2 py-1 shadow-2xl backdrop-blur-xl ${
                    isSelf ? 'right-0' : 'left-0'
                  }`}
                >
                  {QUICK_REACTION_EMOJIS.map((emoji) => {
                    const reacted = Boolean(
                      message.reactions?.[emoji]?.includes(selfPeerId)
                    );
                    return (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          onToggleReaction?.(message.id, emoji);
                          setPickerOpen(false);
                        }}
                        className={`flex h-7 w-7 items-center justify-center rounded-full text-base transition hover:scale-125 ${
                          reacted ? 'bg-violet-500/35 ring-1 ring-violet-400' : ''
                        }`}
                      >
                        {emoji}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setPickerOpen(false)}
                    className="ml-0.5 flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-white/10 hover:text-white"
                    aria-label="Close reaction picker"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Reactions bar */}
        {reactionsEntries.length > 0 && !isDeleted && (
          <div
            className={`mt-1 flex flex-wrap gap-1 px-1 ${
              isSelf ? 'justify-end' : 'justify-start'
            }`}
          >
            {reactionsEntries.map(([emoji, peerIds]) => {
              const reactedBySelf = peerIds.includes(selfPeerId);
              return (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => onToggleReaction?.(message.id, emoji)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
                    reactedBySelf
                      ? 'border-violet-400/50 bg-violet-500/25 text-white shadow-[0_0_12px_rgba(139,92,246,0.3)]'
                      : 'border-white/10 bg-white/[0.05] text-slate-200 hover:bg-white/10'
                  }`}
                >
                  <span>{emoji}</span>
                  <span className="font-mono text-[10.5px] opacity-85">
                    {peerIds.length}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Timestamp + Edited + Status footer */}
        {(showTimestamp || isGroupEnd) && (
          <div
            className={`mt-1 flex items-center gap-2 px-1 text-[10.5px] text-slate-400 ${
              isSelf ? 'justify-end' : 'justify-start'
            }`}
          >
            <span>{formatTime(message.createdAt)}</span>
            {message.editedAt && !isDeleted && (
              <span className="italic text-slate-500">(edited)</span>
            )}
            {isGroupEnd && renderStatusBadge()}
          </div>
        )}
      </div>
    </div>
  );
}

export default MessageBubble;
