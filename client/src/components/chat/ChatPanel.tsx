import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Copy,
  Check,
  Database,
  Download,
  LogOut,
  Mic,
  Paperclip,
  Pause,
  Play,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import type {
  ChatMessage,
  ChatReplyTo,
  PeerState,
  TransferPurpose,
} from '../../types/protocol';
import { ClickSpark, VoicePill } from '../reactbits';
import { ImageLightbox, type LightboxImageItem } from './ImageLightbox';
import {
  MessageBubble,
  type BubbleTransferProgress,
} from './MessageBubble';

export type ChatTransportMode =
  | 'p2p-direct'
  | 'turn-relay'
  | 'ws-fallback'
  | 'connecting';

export interface ChatTransferProgress {
  transferId: string;
  fileName: string;
  purpose: TransferPurpose;
  direction: 'send' | 'receive';
  progress: number;
  totalBytes: number;
  transferredBytes: number;
}

export interface VoiceNoteDraft {
  blob: Blob;
  mimeType: string;
  durationMs: number;
  waveform: number[];
  dataUrl: string;
}

export interface ChatPanelProps {
  roomCode: string;
  selfPeerId: string;
  selfName: string;
  selfColor?: string;
  peers: PeerState[];
  messages: ChatMessage[];
  mediaUrls?: Record<string, string>;
  transfers?: Record<string, ChatTransferProgress>;
  typingPeerNames?: string[];
  transportMode?: ChatTransportMode;
  rttMs?: number | null;
  saveHistoryLocally: boolean;
  inviteUrl?: string;
  topSlot?: ReactNode;
  headerExtra?: ReactNode;
  onSendMessage: (
    text: string,
    replyTo?: ChatReplyTo
  ) => void | Promise<unknown>;
  onSendFiles: (files: File[]) => void | Promise<unknown>;
  onStartVoiceRecord: () => void | Promise<unknown>;
  onStopVoiceRecord: () =>
    | Promise<VoiceNoteDraft | null | void>
    | VoiceNoteDraft
    | null
    | void;
  onCancelVoiceRecord?: () => void;
  onSendVoiceDraft?: (
    draft: VoiceNoteDraft,
    replyTo?: ChatReplyTo
  ) => void | Promise<unknown>;
  onEditMessage: (messageId: string, newText: string) => void | Promise<unknown>;
  onDeleteMessage: (messageId: string) => void | Promise<unknown>;
  onToggleReaction: (messageId: string, emoji: string) => void | Promise<unknown>;
  onTypingChange?: (isTyping: boolean) => void;
  onToggleSaveHistory: (enabled: boolean) => void;
  onExportBackup: () => string | Promise<string>;
  onImportBackup: (rawJson: string) => void | Promise<unknown>;
  onClearRoomHistory: () => void | Promise<unknown>;
  onOpenTheater?: () => void;
  onLeaveRoom?: () => void;
}

function getDateKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function formatDateSeparator(ms: number): string {
  const target = new Date(ms);
  const now = new Date();
  const todayKey = getDateKey(now.getTime());
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const targetKey = getDateKey(ms);

  if (targetKey === todayKey) return 'Today';
  if (targetKey === getDateKey(yesterday.getTime())) return 'Yesterday';
  return target.toLocaleDateString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function makeReplyPreview(message: ChatMessage): ChatReplyTo {
  let preview = message.text?.trim() || '';
  if (!preview) {
    if (message.kind === 'image') {
      preview = `📷 ${message.media?.name || 'Photo'}`;
    } else if (message.kind === 'voice') {
      preview = `🎙️ Voice note (${formatDurationMs(message.media?.durationMs ?? 0)})`;
    } else if (message.kind === 'file') {
      preview = `📎 ${message.media?.name || 'File'}`;
    } else {
      preview = 'Message';
    }
  }
  return {
    id: message.id,
    senderName: message.senderName,
    preview: preview.slice(0, 120),
  };
}

interface DraftVoicePreviewProps {
  draft: VoiceNoteDraft;
  onDiscard: () => void;
  onSend: () => void;
  sending: boolean;
}

function DraftVoicePreview({
  draft,
  onDiscard,
  onSend,
  sending,
}: DraftVoicePreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);

  const bars = useMemo(() => {
    const src = draft.waveform.length > 0 ? draft.waveform : Array(32).fill(0.4);
    return Array.from({ length: 32 }, (_, i) => {
      const idx = Math.min(src.length - 1, Math.floor((i / 32) * src.length));
      return Math.min(1, Math.max(0.14, src[idx] ?? 0.3));
    });
  }, [draft.waveform]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        const dur =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : draft.durationMs / 1000;
        setProgress(dur > 0 ? Math.min(1, audio.currentTime / dur) : 0);
        raf = requestAnimationFrame(tick);
      }
    };
    if (playing) raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, draft.durationMs]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
      setPlaying(false);
      return;
    }
    try {
      await audio.play();
      setPlaying(true);
    } catch {
      setPlaying(false);
    }
  };

  return (
    <div className="mb-2 flex items-center gap-2.5 rounded-2xl border border-cyan-400/30 bg-cyan-950/25 px-3 py-2 backdrop-blur-xl">
      <audio
        ref={audioRef}
        src={draft.dataUrl}
        preload="metadata"
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
        }}
        onPause={() => setPlaying(false)}
      />

      <button
        type="button"
        onClick={togglePlay}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cyan-400/20 text-cyan-200 ring-1 ring-cyan-300/40 transition hover:bg-cyan-400/30"
        aria-label={playing ? 'Pause voice preview' : 'Play voice preview'}
      >
        {playing ? (
          <Pause className="h-3.5 w-3.5 fill-current" />
        ) : (
          <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
        )}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center justify-between text-[11px] font-medium text-cyan-100">
          <span>Voice Note Ready</span>
          <span className="font-mono text-cyan-300">
            {formatDurationMs(draft.durationMs)}
          </span>
        </div>
        <div className="flex h-4 items-center gap-[2px]">
          {bars.map((amp, i) => (
            <span
              key={i}
              className={`flex-1 rounded-full transition-colors ${
                (i + 0.5) / bars.length <= progress
                  ? 'bg-cyan-300'
                  : 'bg-white/25'
              }`}
              style={{ height: `${Math.max(22, Math.round(amp * 100))}%` }}
            />
          ))}
        </div>
      </div>

      <button
        type="button"
        onClick={onDiscard}
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-slate-300 transition hover:bg-rose-500/20 hover:text-rose-200"
        title="Discard voice note"
        aria-label="Discard voice note"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>

      <button
        type="button"
        disabled={sending}
        onClick={onSend}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-500 to-cyan-400 px-3 text-xs font-semibold text-slate-950 shadow-lg transition hover:brightness-110 disabled:opacity-50"
      >
        <Send className="h-3.5 w-3.5" />
        <span>Send</span>
      </button>
    </div>
  );
}

export function ChatPanel({
  roomCode,
  selfPeerId,
  selfName,
  selfColor = '#8b5cf6',
  peers,
  messages,
  mediaUrls = {},
  transfers = {},
  typingPeerNames = [],
  transportMode = 'connecting',
  rttMs,
  saveHistoryLocally,
  inviteUrl,
  topSlot,
  headerExtra,
  onSendMessage,
  onSendFiles,
  onStartVoiceRecord,
  onStopVoiceRecord,
  onCancelVoiceRecord,
  onSendVoiceDraft,
  onEditMessage,
  onDeleteMessage,
  onToggleReaction,
  onTypingChange,
  onToggleSaveHistory,
  onExportBackup,
  onImportBackup,
  onClearRoomHistory,
  onOpenTheater,
  onLeaveRoom,
}: ChatPanelProps) {
  const [text, setText] = useState('');
  const [replyingTo, setReplyingTo] = useState<ChatReplyTo | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCursor, setSearchCursor] = useState(0);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [backupOpen, setBackupOpen] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [unreadBelow, setUnreadBelow] = useState(0);
  const [activeVoiceMessageId, setActiveVoiceMessageId] = useState<string | null>(
    null
  );
  const [voiceInstantSend, setVoiceInstantSend] = useState(false);
  const [isVoiceRecording, setIsVoiceRecording] = useState(false);
  const [pendingVoiceDraft, setPendingVoiceDraft] =
    useState<VoiceNoteDraft | null>(null);
  const [sendingVoiceDraft, setSendingVoiceDraft] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImageItem | null>(
    null
  );

  const feedRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const backupRef = useRef<HTMLDivElement | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const isTypingSentRef = useRef(false);
  const prevMessageCountRef = useRef(messages.length);
  const dragDepthRef = useRef(0);

  const resolvedInviteUrl = useMemo(() => {
    if (inviteUrl) return inviteUrl;
    if (typeof window === 'undefined') return `?room=${roomCode}`;
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomCode);
    return url.toString();
  }, [inviteUrl, roomCode]);

  const peerColorMap = useMemo(() => {
    const map: Record<string, string> = { [selfPeerId]: selfColor };
    for (const p of peers) {
      if (p.avatarColor) map[p.peerId] = p.avatarColor;
    }
    return map;
  }, [peers, selfPeerId, selfColor]);

  const transferById = useMemo(() => {
    const map: Record<string, BubbleTransferProgress> = {};
    for (const t of Object.values(transfers)) {
      map[t.transferId] = t;
    }
    return map;
  }, [transfers]);

  const activeTransfers = useMemo(() => {
    return Object.values(transfers).filter((t) => {
      if (t.totalBytes > 0) return t.transferredBytes < t.totalBytes;
      const pct = t.progress <= 1 ? t.progress * 100 : t.progress;
      return pct < 100;
    });
  }, [transfers]);

  const imageGallery = useMemo<LightboxImageItem[]>(() => {
    return messages
      .filter((m) => m.kind === 'image' && !m.deletedAt)
      .map((m) => {
        const tid = m.media?.transferId;
        const src =
          mediaUrls[m.id] ||
          (tid ? mediaUrls[tid] : undefined) ||
          m.media?.dataUrl ||
          '';
        return {
          id: m.id,
          src,
          name: m.media?.name,
          senderName: m.senderName,
          createdAt: m.createdAt,
          sizeBytes: m.media?.size,
        };
      })
      .filter((item) => Boolean(item.src));
  }, [messages, mediaUrls]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return messages
      .filter((m) => {
        if (m.deletedAt) return false;
        const body = `${m.text ?? ''} ${m.media?.name ?? ''} ${m.senderName}`.toLowerCase();
        return body.includes(q);
      })
      .map((m) => m.id);
  }, [messages, searchQuery]);

  const scrollToMessage = useCallback((messageId: string) => {
    const el = document.getElementById(`msg-${messageId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedId(messageId);
    window.setTimeout(() => {
      setHighlightedId((curr) => (curr === messageId ? null : curr));
    }, 1800);
  }, []);

  useEffect(() => {
    if (searchMatches.length === 0) {
      setSearchCursor(0);
      return;
    }
    const clampedIdx = Math.min(searchCursor, searchMatches.length - 1);
    setSearchCursor(clampedIdx);
    scrollToMessage(searchMatches[clampedIdx]);
  }, [searchMatches, searchCursor, scrollToMessage]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const feed = feedRef.current;
    if (!feed) return;
    feed.scrollTo({ top: feed.scrollHeight, behavior });
    setUnreadBelow(0);
  }, []);

  useEffect(() => {
    const prevCount = prevMessageCountRef.current;
    prevMessageCountRef.current = messages.length;
    if (messages.length <= prevCount) return;

    const latest = messages[messages.length - 1];
    if (isAtBottom || latest?.senderId === selfPeerId) {
      requestAnimationFrame(() => scrollToBottom('smooth'));
    } else {
      setUnreadBelow((n) => n + (messages.length - prevCount));
    }
  }, [messages, isAtBottom, selfPeerId, scrollToBottom]);

  useEffect(() => {
    scrollToBottom('auto');
  }, [roomCode, scrollToBottom]);

  useEffect(() => {
    if (!backupOpen) {
      setConfirmClear(false);
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      if (
        backupRef.current &&
        !backupRef.current.contains(e.target as Node)
      ) {
        setBackupOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [backupOpen]);

  useEffect(() => {
    return () => {
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
      if (isTypingSentRef.current) onTypingChange?.(false);
    };
  }, [onTypingChange]);

  const adjustTextareaHeight = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(140, Math.max(40, ta.scrollHeight))}px`;
  };

  const stopTypingSignal = useCallback(() => {
    if (typingTimerRef.current) {
      window.clearTimeout(typingTimerRef.current);
      typingTimerRef.current = null;
    }
    if (isTypingSentRef.current) {
      isTypingSentRef.current = false;
      onTypingChange?.(false);
    }
  }, [onTypingChange]);

  const bumpTypingSignal = () => {
    if (!isTypingSentRef.current) {
      isTypingSentRef.current = true;
      onTypingChange?.(true);
    }
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    typingTimerRef.current = window.setTimeout(() => {
      isTypingSentRef.current = false;
      onTypingChange?.(false);
    }, 2200);
  };

  const handleSendText = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const replySnapshot = replyingTo ?? undefined;
    setText('');
    setReplyingTo(null);
    stopTypingSignal();
    if (textareaRef.current) {
      textareaRef.current.style.height = '40px';
    }
    await onSendMessage(trimmed, replySnapshot);
    requestAnimationFrame(() => scrollToBottom('smooth'));
  };

  const handleCopyInvite = async () => {
    try {
      await navigator.clipboard.writeText(resolvedInviteUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const handleCopyRoomCode = async () => {
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // Clipboard fallback ignored cleanly
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `Join Vesper Room #${roomCode}`,
          text: `Join my private Vesper room (#${roomCode}) for chat & watch party!`,
          url: resolvedInviteUrl,
        });
        return;
      } catch {
        // User cancelled or share failed; fallback to copy
      }
    }
    await handleCopyInvite();
  };

  const handleExportClick = async () => {
    const raw = await onExportBackup();
    const blob = new Blob([raw], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `vesper-room-${roomCode}-backup.json`;
    a.click();
    URL.revokeObjectURL(url);
    setBackupOpen(false);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const raw = await file.text();
    await onImportBackup(raw);
    setBackupOpen(false);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items ?? []);
    const pastedFiles: File[] = [];
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) pastedFiles.push(file);
      }
    }
    if (pastedFiles.length > 0) {
      e.preventDefault();
      void onSendFiles(pastedFiles);
    }
  };

  const handleVoiceStart = async () => {
    setVoiceError(null);
    setIsVoiceRecording(true);
    try {
      await onStartVoiceRecord();
    } catch (err) {
      setIsVoiceRecording(false);
      setVoiceError(
        err instanceof Error
          ? err.message
          : 'Microphone access was blocked by the browser.'
      );
    }
  };

  const handleVoiceStop = async (info: { reason: string; duration: number }) => {
    setIsVoiceRecording(false);
    const cancelled =
      info.reason === 'cancel' ||
      info.reason === 'escape' ||
      info.reason === 'unmount' ||
      info.reason === 'disabled' ||
      info.reason === 'mic-denied';

    if (cancelled) {
      onCancelVoiceRecord?.();
      return;
    }

    try {
      const result = await onStopVoiceRecord();
      if (!result) return;
      if (voiceInstantSend || !onSendVoiceDraft) {
        if (onSendVoiceDraft) {
          const replySnapshot = replyingTo ?? undefined;
          setReplyingTo(null);
          await onSendVoiceDraft(result, replySnapshot);
        }
      } else {
        setPendingVoiceDraft(result);
      }
    } catch (err) {
      setVoiceError(
        err instanceof Error ? err.message : 'Could not finish voice recording.'
      );
    }
  };

  const handleSendPendingVoice = async () => {
    if (!pendingVoiceDraft || !onSendVoiceDraft || sendingVoiceDraft) return;
    setSendingVoiceDraft(true);
    try {
      const replySnapshot = replyingTo ?? undefined;
      setReplyingTo(null);
      await onSendVoiceDraft(pendingVoiceDraft, replySnapshot);
      setPendingVoiceDraft(null);
    } finally {
      setSendingVoiceDraft(false);
    }
  };

  const primaryPeer = peers[0];
  const connectedPeerCount = peers.filter(
    (p) => p.connectionState === 'connected' || p.dataChannelOpen
  ).length;
  const headerPeerLabel =
    peers.length === 0
      ? 'Private Room'
      : peers.length === 1
        ? primaryPeer.displayName
        : `${primaryPeer.displayName} +${peers.length - 1}`;

  const transportBadge = (() => {
    switch (transportMode) {
      case 'p2p-direct':
        return {
          label: 'P2P Direct ⚡',
          cls: 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200',
          icon: Zap,
        };
      case 'turn-relay':
        return {
          label: 'Relay Fallback',
          cls: 'border-amber-400/35 bg-amber-500/15 text-amber-200',
          icon: Wifi,
        };
      case 'ws-fallback':
        return {
          label: 'Relay Fallback',
          cls: 'border-violet-400/35 bg-violet-500/15 text-violet-200',
          icon: Wifi,
        };
      default:
        return {
          label: peers.length > 0 ? 'Negotiating P2P…' : 'Waiting for Friend',
          cls: 'border-white/15 bg-white/[0.06] text-slate-300',
          icon: Wifi,
        };
    }
  })();

  const TransportIcon = transportBadge.icon;
  const supportsNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  // Feed rows with date separators and grouping metadata
  const feedItems = useMemo(() => {
    const out: Array<
      | { type: 'date'; key: string; label: string }
      | {
          type: 'msg';
          message: ChatMessage;
          isGroupStart: boolean;
          isGroupEnd: boolean;
          showTimestamp: boolean;
        }
    > = [];

    let lastDateKey = '';
    for (let i = 0; i < messages.length; i++) {
      const curr = messages[i];
      const currDate = getDateKey(curr.createdAt);
      if (currDate !== lastDateKey) {
        out.push({
          type: 'date',
          key: `date-${currDate}-${curr.id}`,
          label: formatDateSeparator(curr.createdAt),
        });
        lastDateKey = currDate;
      }

      const prev = i > 0 ? messages[i - 1] : undefined;
      const next = i < messages.length - 1 ? messages[i + 1] : undefined;

      const samePrev =
        Boolean(prev) &&
        prev!.kind !== 'system' &&
        curr.kind !== 'system' &&
        prev!.senderId === curr.senderId &&
        getDateKey(prev!.createdAt) === currDate &&
        curr.createdAt - prev!.createdAt < 180_000;

      const sameNext =
        Boolean(next) &&
        next!.kind !== 'system' &&
        curr.kind !== 'system' &&
        next!.senderId === curr.senderId &&
        getDateKey(next!.createdAt) === currDate &&
        next!.createdAt - curr.createdAt < 180_000;

      out.push({
        type: 'msg',
        message: curr,
        isGroupStart: !samePrev,
        isGroupEnd: !sameNext,
        showTimestamp: !sameNext,
      });
    }
    return out;
  }, [messages]);

  return (
    <section
      className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-3xl border border-white/10 bg-[#090b13]/88 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.85)] backdrop-blur-2xl"
      onDragEnter={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragActive(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepthRef.current = 0;
        setDragActive(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length > 0) void onSendFiles(files);
      }}
    >
      {/* Drag & drop glass overlay */}
      {dragActive && (
        <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-violet-950/55 backdrop-blur-md">
          <div className="flex flex-col items-center gap-2 rounded-3xl border-2 border-dashed border-cyan-300/70 bg-[#0b0e18]/90 px-8 py-7 text-center shadow-2xl">
            <Paperclip className="h-8 w-8 text-cyan-300" />
            <p className="font-display text-base font-semibold text-white">
              Drop photos or files to send P2P
            </p>
            <p className="text-xs text-slate-300">
              Direct chunked transfer over WebRTC DataChannel
            </p>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="relative z-20 flex flex-col gap-2 border-b border-white/10 bg-[#0b0d17]/75 px-3.5 py-3 backdrop-blur-xl sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Friend / Room identity */}
          <div className="flex min-w-0 items-center gap-2.5">
            {onLeaveRoom && (
              <button
                type="button"
                onClick={onLeaveRoom}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-slate-300 transition hover:bg-white/10 hover:text-white"
                title="Back to Lobby"
                aria-label="Leave room"
              >
                <LogOut className="h-4 w-4 rotate-180" />
              </button>
            )}

            <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/30 to-cyan-400/25 font-display text-sm font-bold text-white ring-1 ring-white/15">
              {primaryPeer ? primaryPeer.displayName.slice(0, 2).toUpperCase() : '#'}
              <span
                className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0b0d17] ${
                  connectedPeerCount > 0
                    ? 'bg-emerald-400 shadow-[0_0_8px_#10b981]'
                    : peers.length > 0
                      ? 'bg-amber-400 animate-pulse'
                      : 'bg-slate-500'
                }`}
              />
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate font-display text-sm font-bold text-white sm:text-base">
                  {headerPeerLabel}
                </h2>
                <button
                  type="button"
                  onClick={handleCopyRoomCode}
                  className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.05] px-2 py-0.5 font-mono text-[11px] font-medium text-violet-200 transition hover:bg-white/10"
                  title="Copy room code"
                >
                  <span>#{roomCode}</span>
                  {copiedCode ? (
                    <Check className="h-3 w-3 text-emerald-300" />
                  ) : (
                    <Copy className="h-2.5 w-2.5 opacity-60" />
                  )}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span>
                  {typingPeerNames.length > 0
                    ? `${typingPeerNames.join(', ')} typing…`
                    : connectedPeerCount > 0
                      ? 'Connected · End-to-end DataChannel'
                      : peers.length > 0
                        ? 'Establishing direct P2P link…'
                        : 'Share code or invite link to start'}
                </span>
              </div>
            </div>
          </div>

          {/* Telemetry & Actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Transport Telemetry Pill */}
            <div
              className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-[11px] font-medium ${transportBadge.cls}`}
              title="WebRTC DataChannel transport mode"
            >
              <TransportIcon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{transportBadge.label}</span>
              {rttMs != null && rttMs >= 0 && (
                <span className="font-mono text-[10.5px] opacity-90">
                  {Math.round(rttMs)} ms
                </span>
              )}
            </div>

            {/* Copy Invite Link */}
            <button
              type="button"
              onClick={handleCopyInvite}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.05] px-2.5 text-xs font-medium text-slate-200 transition hover:bg-white/10"
              title="Copy room invite link"
            >
              {copiedLink ? (
                <Check className="h-3.5 w-3.5 text-emerald-300" />
              ) : (
                <Copy className="h-3.5 w-3.5 text-cyan-300" />
              )}
              <span className="hidden md:inline">
                {copiedLink ? 'Copied!' : 'Invite'}
              </span>
            </button>

            {/* Native Share */}
            {supportsNativeShare && (
              <button
                type="button"
                onClick={handleNativeShare}
                className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-slate-200 transition hover:bg-white/10"
                title="Share invite"
                aria-label="Share invite link"
              >
                <Share2 className="h-3.5 w-3.5 text-violet-300" />
              </button>
            )}

            {/* Chat Search toggle */}
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setSearchQuery('');
              }}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-xl border transition ${
                searchOpen
                  ? 'border-cyan-400/45 bg-cyan-400/15 text-cyan-200'
                  : 'border-white/10 bg-white/[0.05] text-slate-200 hover:bg-white/10'
              }`}
              title="Search chat history"
              aria-label="Toggle chat search"
              aria-expanded={searchOpen}
            >
              <Search className="h-3.5 w-3.5" />
            </button>

            {/* Persistence / Backup Dropdown */}
            <div ref={backupRef} className="relative">
              <button
                type="button"
                onClick={() => setBackupOpen((v) => !v)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition ${
                  saveHistoryLocally
                    ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
                    : 'border-amber-400/25 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20'
                }`}
                title="Local IndexedDB persistence & backup"
                aria-expanded={backupOpen}
              >
                {saveHistoryLocally ? (
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <Database className="h-3.5 w-3.5 text-amber-300" />
                )}
                <span className="hidden xl:inline">
                  {saveHistoryLocally ? 'Saved locally ✓' : 'Ephemeral'}
                </span>
              </button>

              {backupOpen && (
                <div className="absolute top-10 right-0 z-50 w-72 rounded-2xl border border-white/15 bg-[#0e111d]/95 p-3 shadow-2xl backdrop-blur-2xl">
                  <div className="mb-2.5 flex items-start justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.04] p-2.5">
                    <div>
                      <div className="text-xs font-semibold text-white">
                        {saveHistoryLocally
                          ? 'Saved locally in IndexedDB ✓'
                          : 'Ephemeral Session Mode'}
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                        {saveHistoryLocally
                          ? 'Messages & voice notes persist across reloads and auto-sync on reconnect.'
                          : 'New messages stay in memory only until this tab closes.'}
                      </p>
                    </div>
                  </div>

                  {/* Toggle Local History vs Ephemeral */}
                  <button
                    type="button"
                    onClick={() => onToggleSaveHistory(!saveHistoryLocally)}
                    className="mb-2 flex w-full items-center justify-between rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-left text-xs font-medium text-slate-100 transition hover:bg-white/10"
                  >
                    <span>Save history locally</span>
                    <span
                      className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition ${
                        saveHistoryLocally ? 'bg-emerald-500' : 'bg-slate-700'
                      }`}
                    >
                      <span
                        className={`h-4 w-4 rounded-full bg-white transition-transform ${
                          saveHistoryLocally ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </span>
                  </button>

                  <div className="flex flex-col gap-1.5">
                    <button
                      type="button"
                      onClick={handleExportClick}
                      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-cyan-200 transition hover:bg-cyan-400/15"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export JSON Backup</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => importInputRef.current?.click()}
                      className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium text-violet-200 transition hover:bg-violet-400/15"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Import Backup (.json)</span>
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        if (!confirmClear) {
                          setConfirmClear(true);
                          return;
                        }
                        setConfirmClear(false);
                        await onClearRoomHistory();
                        setBackupOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-xs font-medium transition ${
                        confirmClear
                          ? 'bg-rose-500/25 text-rose-100 ring-1 ring-rose-400/40'
                          : 'text-rose-300 hover:bg-rose-500/15'
                      }`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>
                        {confirmClear
                          ? 'Tap again to clear history'
                          : 'Clear Room History'}
                      </span>
                    </button>
                  </div>

                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportFile}
                    className="hidden"
                  />
                </div>
              )}
            </div>

            {/* Optional Theater / Watch Party launcher */}
            {onOpenTheater && (
              <button
                type="button"
                onClick={onOpenTheater}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-violet-400/35 bg-gradient-to-r from-violet-600/35 to-cyan-500/25 px-2.5 text-xs font-semibold text-white transition hover:brightness-115"
                title="Open Watch Party Studio"
              >
                <Clapperboard className="h-3.5 w-3.5 text-cyan-300" />
                <span className="hidden sm:inline">Watch Party</span>
              </button>
            )}

            {headerExtra}
          </div>
        </div>

        {/* Collapsible Search Bar */}
        {searchOpen && (
          <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-black/35 px-3 py-1.5">
            <Search className="h-3.5 w-3.5 text-slate-400" />
            <input
              type="search"
              autoFocus
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchCursor(0);
              }}
              placeholder="Search messages, filenames, or sender…"
              className="min-w-0 flex-1 bg-transparent text-xs text-white placeholder-slate-500 outline-none"
            />
            {searchQuery.trim() && (
              <span className="font-mono text-[11px] text-slate-400">
                {searchMatches.length === 0
                  ? '0 matches'
                  : `${searchCursor + 1}/${searchMatches.length}`}
              </span>
            )}
            <button
              type="button"
              disabled={searchMatches.length === 0}
              onClick={() =>
                setSearchCursor((i) =>
                  searchMatches.length === 0
                    ? 0
                    : (i - 1 + searchMatches.length) % searchMatches.length
                )
              }
              className="rounded-lg p-1 text-slate-300 hover:bg-white/10 disabled:opacity-35"
              aria-label="Previous search match"
            >
              <ChevronUp className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={searchMatches.length === 0}
              onClick={() =>
                setSearchCursor((i) =>
                  searchMatches.length === 0 ? 0 : (i + 1) % searchMatches.length
                )
              }
              className="rounded-lg p-1 text-slate-300 hover:bg-white/10 disabled:opacity-35"
              aria-label="Next search match"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery('');
              }}
              className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
              aria-label="Close search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </header>

      {/* Optional embedded top slot (e.g., Audio VcBar) */}
      {topSlot && (
        <div className="relative z-10 border-b border-white/[0.06] px-3 py-2 sm:px-4">
          {topSlot}
        </div>
      )}

      {/* Message Feed */}
      <div
        ref={feedRef}
        onScroll={() => {
          const el = feedRef.current;
          if (!el) return;
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          const nearBottom = dist <= 120;
          setIsAtBottom(nearBottom);
          if (nearBottom) setUnreadBelow(0);
        }}
        className="relative flex-1 overflow-y-auto px-1 py-4 sm:px-2"
      >
        {messages.length === 0 ? (
          <div className="mx-auto my-8 flex max-w-md flex-col items-center rounded-3xl border border-white/10 bg-white/[0.03] px-6 py-8 text-center backdrop-blur-xl">
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/30 to-cyan-400/25 font-mono text-lg font-bold text-cyan-200 ring-1 ring-white/15">
              #
            </div>
            <h3 className="font-display text-base font-bold text-white">
              Room #{roomCode} is live
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              No sign-in required. Send texts, photos, files, and voice notes directly over WebRTC — everything is saved locally in your browser&apos;s IndexedDB.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={handleCopyInvite}
                className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-400/15 px-3.5 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-400/25"
              >
                {copiedLink ? (
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>{copiedLink ? 'Invite Link Copied!' : 'Copy Invite Link'}</span>
              </button>
              {onOpenTheater && (
                <button
                  type="button"
                  onClick={onOpenTheater}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/35 bg-violet-500/15 px-3.5 py-2 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/25"
                >
                  <Clapperboard className="h-3.5 w-3.5" />
                  <span>Start Watch Party</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          feedItems.map((entry) => {
            if (entry.type === 'date') {
              return (
                <div
                  key={entry.key}
                  className="my-3 flex items-center justify-center gap-3 px-4"
                >
                  <span className="h-px flex-1 bg-white/[0.07]" />
                  <span className="rounded-full border border-white/10 bg-[#0d101b]/90 px-3 py-0.5 text-[10.5px] font-medium text-slate-400">
                    {entry.label}
                  </span>
                  <span className="h-px flex-1 bg-white/[0.07]" />
                </div>
              );
            }

            const msg = entry.message;
            const tid = msg.media?.transferId;
            return (
              <MessageBubble
                key={msg.id}
                message={msg}
                isSelf={msg.senderId === selfPeerId}
                selfPeerId={selfPeerId}
                senderColor={peerColorMap[msg.senderId] || '#8b5cf6'}
                isGroupStart={entry.isGroupStart}
                isGroupEnd={entry.isGroupEnd}
                showTimestamp={entry.showTimestamp}
                mediaUrl={
                  mediaUrls[msg.id] ?? (tid ? mediaUrls[tid] : undefined) ?? null
                }
                transferProgress={tid ? transferById[tid] ?? null : null}
                waitingForPeer={peers.length === 0}
                searchQuery={searchQuery}
                isHighlighted={highlightedId === msg.id}
                activeVoiceMessageId={activeVoiceMessageId}
                onActivateVoice={setActiveVoiceMessageId}
                onReply={(target) => {
                  setReplyingTo(makeReplyPreview(target));
                  textareaRef.current?.focus();
                }}
                onEdit={onEditMessage}
                onDelete={onDeleteMessage}
                onToggleReaction={onToggleReaction}
                onJumpToMessage={scrollToMessage}
                onOpenImage={(imgMsg, resolvedSrc) =>
                  setLightboxImage({
                    id: imgMsg.id,
                    src: resolvedSrc,
                    name: imgMsg.media?.name,
                    senderName: imgMsg.senderName,
                    createdAt: imgMsg.createdAt,
                    sizeBytes: imgMsg.media?.size,
                  })
                }
              />
            );
          })
        )}

        {/* Live typing indicator pill */}
        {typingPeerNames.length > 0 && (
          <div className="mt-2.5 flex items-center gap-2 px-4">
            <div className="inline-flex items-center gap-2 rounded-2xl border border-white/10 bg-[#131728]/90 px-3.5 py-2 text-xs text-slate-300 shadow-lg backdrop-blur-xl">
              <span className="flex items-center gap-1">
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-cyan-300 [animation-delay:-0.25s]" />
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-violet-300 [animation-delay:-0.12s]" />
                <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-cyan-300" />
              </span>
              <span>
                {typingPeerNames.join(', ')}{' '}
                {typingPeerNames.length === 1 ? 'is' : 'are'} typing…
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Scroll to latest floating pill */}
      {!isAtBottom && (
        <div className="pointer-events-none absolute right-4 bottom-24 z-20 flex justify-end">
          <button
            type="button"
            onClick={() => scrollToBottom('smooth')}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-cyan-400/35 bg-[#0e1322]/95 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 shadow-xl backdrop-blur-xl transition hover:scale-105"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>{unreadBelow > 0 ? `${unreadBelow} new` : 'Latest'}</span>
          </button>
        </div>
      )}

      {/* Composer */}
      <div className="relative z-20 border-t border-white/10 bg-[#0b0d17]/85 px-3 py-2.5 backdrop-blur-xl sm:px-4 sm:py-3">
        {/* Active P2P file/media transfer progress bar */}
        {activeTransfers.length > 0 && (
          <div className="mb-2 flex flex-col gap-1.5">
            {activeTransfers.map((t) => {
              const pct =
                t.totalBytes > 0
                  ? Math.min(100, Math.round((t.transferredBytes / t.totalBytes) * 100))
                  : Math.min(100, Math.round(t.progress <= 1 ? t.progress * 100 : t.progress));
              return (
                <div
                  key={t.transferId}
                  className="rounded-xl border border-cyan-400/25 bg-cyan-950/20 px-3 py-1.5"
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                    <span className="truncate font-medium text-cyan-100">
                      {t.direction === 'send' ? 'Sending' : 'Receiving'}: {t.fileName}
                    </span>
                    <span className="shrink-0 font-mono text-cyan-300">{pct}%</span>
                  </div>
                  <div className="h-1 overflow-hidden rounded-full bg-white/15">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-violet-400 to-cyan-300 transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Reply preview bar */}
        {replyingTo && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-2xl border border-violet-400/30 bg-violet-500/10 px-3 py-2">
            <button
              type="button"
              onClick={() => scrollToMessage(replyingTo.id)}
              className="min-w-0 flex-1 text-left"
            >
              <div className="text-[11px] font-semibold text-violet-200">
                Replying to {replyingTo.senderName}
              </div>
              <div className="truncate text-xs text-slate-300">
                {replyingTo.preview}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setReplyingTo(null)}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"
              aria-label="Cancel reply"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Voice preview-before-send bar */}
        {pendingVoiceDraft && (
          <DraftVoicePreview
            draft={pendingVoiceDraft}
            sending={sendingVoiceDraft}
            onDiscard={() => setPendingVoiceDraft(null)}
            onSend={handleSendPendingVoice}
          />
        )}

        {voiceError && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-rose-500/30 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-200">
            <span>{voiceError}</span>
            <button
              type="button"
              onClick={() => setVoiceError(null)}
              className="text-rose-200/80 hover:text-white"
              aria-label="Dismiss voice error"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <div className="flex items-end gap-2">
          {/* File / photo attach */}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = '';
              if (files.length > 0) void onSendFiles(files);
            }}
          />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.05] text-slate-300 transition hover:border-cyan-400/35 hover:bg-white/10 hover:text-cyan-200"
            title="Attach photo or file"
            aria-label="Attach photo or file"
          >
            <Paperclip className="h-4 w-4" />
          </button>

          {/* Auto-resizing textarea */}
          <div
            className={`relative flex min-w-0 flex-1 items-center rounded-2xl border border-white/12 bg-white/[0.04] px-3 py-1 transition focus-within:border-violet-400/50 focus-within:bg-white/[0.06] ${
              isVoiceRecording ? 'opacity-30' : 'opacity-100'
            }`}
          >
            <textarea
              ref={textareaRef}
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                adjustTextareaHeight();
                if (e.target.value.trim()) bumpTypingSignal();
                else stopTypingSignal();
              }}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  void handleSendText();
                }
              }}
              placeholder="Message… (**bold**, *italic*, `code`, paste images)"
              className="max-h-[140px] min-h-[34px] w-full resize-none bg-transparent py-1.5 text-[14.5px] leading-snug text-white placeholder-slate-500 outline-none"
            />
          </div>

          {/* Voice recording mode toggle (Preview vs Instant) + VoicePill (reactive="simulated" for single iPad getUserMedia!) */}
          <div className="relative z-20 flex shrink-0 items-center gap-1.5">
            {onSendVoiceDraft && !isVoiceRecording && (
              <button
                type="button"
                onClick={() => setVoiceInstantSend((v) => !v)}
                className={`hidden h-10 items-center gap-1 rounded-2xl border px-2 text-[10.5px] font-medium transition sm:inline-flex ${
                  voiceInstantSend
                    ? 'border-cyan-400/35 bg-cyan-400/15 text-cyan-200'
                    : 'border-white/10 bg-white/[0.04] text-slate-400 hover:text-slate-200'
                }`}
                title={
                  voiceInstantSend
                    ? 'Voice notes send immediately on stop (click for Preview mode)'
                    : 'Voice notes open preview before sending (click for Instant mode)'
                }
              >
                <Mic className="h-3 w-3" />
                <span>{voiceInstantSend ? 'Instant' : 'Preview'}</span>
              </button>
            )}

            <VoicePill
              reactive="simulated"
              mode="auto"
              size={40}
              reach={12}
              showTime
              waveform
              slideToCancel
              accentColor="#22d3ee"
              iconColor="#cbd5e1"
              background="#15192b"
              ariaLabel="Record voice message"
              onStart={handleVoiceStart}
              onStop={handleVoiceStop}
            />
          </div>

          {/* Send Button */}
          <ClickSpark
            className="inline-flex h-auto w-auto shrink-0"
            sparkColor={['#8b5cf6', '#22d3ee', '#f4f5fb']}
            sparkCount={10}
            sparkRadius={22}
          >
            <button
              type="button"
              disabled={!text.trim()}
              onClick={() => void handleSendText()}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-cyan-400 text-slate-950 shadow-[0_8px_24px_-6px_rgba(34,211,238,0.5)] transition hover:brightness-110 active:scale-95 disabled:cursor-default disabled:from-white/10 disabled:to-white/10 disabled:text-slate-500 disabled:shadow-none"
              title="Send message"
              aria-label="Send message"
            >
              <Send className="h-4 w-4" />
            </button>
          </ClickSpark>
        </div>
      </div>

      {/* Fullscreen Image Lightbox */}
      <ImageLightbox
        open={Boolean(lightboxImage)}
        image={lightboxImage}
        images={imageGallery}
        onClose={() => setLightboxImage(null)}
        onSelectImage={(img) => setLightboxImage(img)}
      />
    </section>
  );
}

export default ChatPanel;
