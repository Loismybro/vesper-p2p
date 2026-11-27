import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Clock,
  Headphones,
  Loader2,
  MessageSquare,
  Plus,
  Sparkles,
  Trash2,
  Tv,
  Upload,
} from 'lucide-react';
import {
  AnimatedList,
  BorderGlow,
  ClickSpark,
  CodeSlots,
  GlassSurface,
  GradientText,
  RubberSegment,
  SoftAurora,
  SpecularButton,
  SplitText,
  SpotlightCard,
  type AnimatedListItem,
} from '../reactbits';

export interface LobbyRoomSummary {
  roomCode: string;
  label: string;
  lastPeerName?: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastMessagePreview?: string;
  unreadCount: number;
}

export type LobbyConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'waking'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export interface LobbyViewProps {
  displayName: string;
  avatarColor: string;
  onChangeDisplayName: (name: string) => void;
  onChangeAvatarColor: (color: string) => void;
  initialRoomCode?: string;
  recentRooms: LobbyRoomSummary[];
  connectionStatus: LobbyConnectionStatus;
  errorMessage?: string | null;
  onClearError?: () => void;
  onCreateRoom: (options?: { label?: string }) => void | Promise<unknown>;
  onJoinRoom: (roomCode: string) => void | Promise<unknown>;
  onDeleteRecentRoom?: (roomCode: string) => void | Promise<unknown>;
  onImportBackup?: (rawJson: string) => void | Promise<unknown>;
}

const ACCENT_PALETTE = [
  { color: '#8b5cf6', name: 'Electric Violet' },
  { color: '#22d3ee', name: 'Neon Cyan' },
  { color: '#ec4899', name: 'Rose Pulse' },
  { color: '#10b981', name: 'Emerald' },
  { color: '#f59e0b', name: 'Amber Glow' },
  { color: '#6366f1', name: 'Indigo' },
] as const;

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'V';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function formatRelativeTime(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

export function LobbyView({
  displayName,
  avatarColor,
  onChangeDisplayName,
  onChangeAvatarColor,
  initialRoomCode = '',
  recentRooms,
  connectionStatus,
  errorMessage,
  onClearError,
  onCreateRoom,
  onJoinRoom,
  onDeleteRecentRoom,
  onImportBackup,
}: LobbyViewProps) {
  const cleanInitialCode = initialRoomCode.replace(/\D/g, '').slice(0, 6);
  const [mode, setMode] = useState<'create' | 'join'>(
    cleanInitialCode ? 'join' : 'create'
  );
  const [roomLabel, setRoomLabel] = useState('');
  const [joinCode, setJoinCode] = useState(cleanInitialCode);
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (cleanInitialCode) {
      setMode('join');
      setJoinCode(cleanInitialCode);
    }
  }, [cleanInitialCode]);

  const activeError = errorMessage || localError;
  const isBusy =
    submitting ||
    connectionStatus === 'connecting' ||
    connectionStatus === 'waking';

  const ensureNickname = (): string | null => {
    const trimmed = displayName.trim();
    if (!trimmed) {
      setLocalError('Pick a nickname first so your friend knows who joined.');
      return null;
    }
    return trimmed;
  };

  const handleCreate = async () => {
    setLocalError(null);
    onClearError?.();
    if (!ensureNickname() || isBusy) return;
    setSubmitting(true);
    try {
      await onCreateRoom(
        roomLabel.trim() ? { label: roomLabel.trim() } : undefined
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleJoin = async (explicitCode?: string) => {
    setLocalError(null);
    onClearError?.();
    if (!ensureNickname() || isBusy) return;
    const codeToJoin = explicitCode
      ? explicitCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12)
      : joinCode.replace(/\D/g, '').slice(0, 6);
    if (explicitCode ? codeToJoin.length < 4 : codeToJoin.length !== 6) {
      setLocalError('Enter a full 6-digit room code to join.');
      return;
    }
    setSubmitting(true);
    try {
      await onJoinRoom(codeToJoin);
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onImportBackup) return;
    try {
      const raw = await file.text();
      await onImportBackup(raw);
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Could not import backup JSON.'
      );
    }
  };

  const recentRoomMap = useMemo(() => {
    const map: Record<string, LobbyRoomSummary> = {};
    for (const r of recentRooms) map[r.roomCode] = r;
    return map;
  }, [recentRooms]);

  const animatedItems: AnimatedListItem[] = useMemo(
    () =>
      recentRooms.map((room) => ({
        id: room.roomCode,
        title: room.label || room.lastPeerName || `Room #${room.roomCode}`,
        description: room.lastMessagePreview || 'Tap to rejoin room',
        meta: formatRelativeTime(room.updatedAt),
      })),
    [recentRooms]
  );

  const connectionBanner = (() => {
    switch (connectionStatus) {
      case 'waking':
        return {
          text: 'Waking signaling server (cold start)…',
          tone: 'text-amber-200 border-amber-400/30 bg-amber-500/10',
          spin: true,
        };
      case 'connecting':
      case 'reconnecting':
        return {
          text: 'Connecting to room signaling…',
          tone: 'text-cyan-200 border-cyan-400/30 bg-cyan-500/10',
          spin: true,
        };
      default:
        return null;
    }
  })();

  return (
    <div className="relative min-h-[100dvh] w-full overflow-x-hidden bg-[#07080d] text-slate-100 vesper-safe-area">
      {/* SoftAurora WebGL Atmospheric Backdrop */}
      <div className="pointer-events-none fixed inset-0 z-0 opacity-85">
        <SoftAurora
          color1="#8b5cf6"
          color2="#22d3ee"
          speed={0.55}
          brightness={0.62}
          opacity={0.78}
          bandHeight={0.42}
          bandSpread={1.15}
          enableMouseInteraction
          clickPulse
        />
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 50% 18%, rgba(7,8,13,0.18) 0%, rgba(7,8,13,0.78) 65%, rgba(7,8,13,0.96) 100%)',
          }}
        />
      </div>

      {/* Main Content */}
      <main className="relative z-10 mx-auto flex min-h-[100dvh] w-full max-w-6xl flex-col items-center justify-center px-4 py-8 sm:px-6 lg:py-12">
        {/* Hero Header */}
        <div className="mb-8 flex max-w-2xl flex-col items-center text-center">
          <GlassSurface
            width="fit-content"
            height="auto"
            borderRadius={999}
            refraction={false}
            backgroundOpacity={0.14}
            blur={14}
            className="mb-4 px-2 py-0.5"
          >
            <div className="flex items-center gap-2 px-2 py-0.5 text-xs font-medium text-slate-200">
              <Sparkles className="h-3.5 w-3.5 text-cyan-300" />
              <span>Instant P2P · Zero Sign-In · Saved Locally</span>
            </div>
          </GlassSurface>

          <SplitText
            text="Vesper"
            tag="h1"
            trigger="load"
            effect="blur"
            splitType="chars"
            delay={45}
            duration={0.8}
            className="font-display text-5xl font-extrabold tracking-tight text-white sm:text-6xl"
          />

          <p className="mt-3 text-base text-slate-300 sm:text-lg">
            Private peer-to-peer{' '}
            <GradientText
              colors={['#c4b5fd', '#22d3ee', '#f4f5fb']}
              animationSpeed={6}
              className="font-display font-semibold"
            >
              messaging, audio VC & watch parties
            </GradientText>{' '}
            in one shared room.
          </p>

          {/* Feature Highlights */}
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-300">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 backdrop-blur-md">
              <MessageSquare className="h-3.5 w-3.5 text-violet-300" />
              Text, Photos, Files & Voice Notes
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 backdrop-blur-md">
              <Headphones className="h-3.5 w-3.5 text-emerald-300" />
              Audio-Only Voice Chat
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 backdrop-blur-md">
              <Tv className="h-3.5 w-3.5 text-cyan-300" />
              iPad VLC & Watch Sync
            </span>
          </div>
        </div>

        {/* Lobby Grid: Room Entry + Recent Rooms */}
        <div
          className={`grid w-full gap-6 ${
            recentRooms.length > 0
              ? 'max-w-5xl grid-cols-1 lg:grid-cols-12'
              : 'max-w-xl grid-cols-1'
          }`}
        >
          {/* Primary Room Card */}
          <div
            className={
              recentRooms.length > 0 ? 'lg:col-span-7' : 'col-span-1'
            }
          >
            <BorderGlow
              backgroundColor="#0c0e18"
              borderRadius={28}
              glowRadius={28}
              glowIntensity={0.85}
              glowColor="262 85% 68%"
              colors={['#8b5cf6', '#a78bfa', '#22d3ee']}
              fillOpacity={0.45}
              className="w-full shadow-[0_28px_90px_-30px_rgba(139,92,246,0.45)]"
            >
              <div className="flex flex-col gap-5 p-5 sm:p-7">
                {/* Identity Strip: Nickname + Accent Color Picker */}
                <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
                    <div
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl font-display text-lg font-bold text-white shadow-lg ring-2 ring-white/15 transition-colors"
                      style={{ backgroundColor: avatarColor }}
                    >
                      {getInitials(displayName)}
                    </div>

                    <div className="min-w-0 flex-1">
                      <label
                        htmlFor="vesper-nickname"
                        className="mb-1.5 block text-xs font-semibold tracking-wide text-slate-300 uppercase"
                      >
                        Your Nickname
                      </label>
                      <input
                        id="vesper-nickname"
                        type="text"
                        maxLength={28}
                        value={displayName}
                        onChange={(e) => {
                          onChangeDisplayName(e.target.value);
                          if (localError) setLocalError(null);
                        }}
                        placeholder="Enter a nickname (e.g. Alex)"
                        className="w-full rounded-xl border border-white/12 bg-[#07080d]/85 px-3.5 py-2.5 text-sm font-medium text-white placeholder-slate-500 outline-none transition focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-400/20"
                      />
                    </div>
                  </div>

                  {/* Accent Color Swatches */}
                  <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11.5px] text-slate-400">
                      Chat badge accent
                    </span>
                    <div className="flex items-center gap-2">
                      {ACCENT_PALETTE.map((swatch) => {
                        const selected =
                          avatarColor.toLowerCase() ===
                          swatch.color.toLowerCase();
                        return (
                          <button
                            key={swatch.color}
                            type="button"
                            onClick={() => onChangeAvatarColor(swatch.color)}
                            title={swatch.name}
                            aria-label={`Select ${swatch.name} accent`}
                            aria-pressed={selected}
                            className={`h-6 w-6 rounded-full transition-transform ${
                              selected
                                ? 'scale-115 ring-2 ring-white ring-offset-2 ring-offset-[#0c0e18]'
                                : 'opacity-75 hover:scale-105 hover:opacity-100'
                            }`}
                            style={{ backgroundColor: swatch.color }}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Create vs Join Mode Switcher */}
                <div className="flex justify-center">
                  <RubberSegment
                    items={[
                      { value: 'create', label: 'Create Private Room' },
                      { value: 'join', label: 'Join 6-Digit Code' },
                    ]}
                    value={mode}
                    onChange={(val) => {
                      setMode(val as 'create' | 'join');
                      setLocalError(null);
                      onClearError?.();
                    }}
                    trackColor="rgba(255,255,255,0.06)"
                    thumbColor="#8b5cf6"
                    textColor="#a1a8c5"
                    activeTextColor="#ffffff"
                    size="md"
                    radius={14}
                    className="w-full"
                    aria-label="Room action mode"
                  />
                </div>

                {/* Invite Link Banner */}
                {cleanInitialCode && mode === 'join' && (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-cyan-400/30 bg-cyan-400/10 px-3.5 py-2 text-xs text-cyan-100">
                    <span>
                      Invite detected for room{' '}
                      <strong className="font-mono">#{cleanInitialCode}</strong>
                    </span>
                    <span className="text-[11px] text-cyan-300">
                      Ready to join
                    </span>
                  </div>
                )}

                {mode === 'create' ? (
                  <div className="flex flex-col gap-4">
                    <div>
                      <label
                        htmlFor="vesper-room-label"
                        className="mb-1.5 block text-xs font-medium text-slate-300"
                      >
                        Room label{' '}
                        <span className="text-slate-500">(optional)</span>
                      </label>
                      <input
                        id="vesper-room-label"
                        type="text"
                        maxLength={40}
                        value={roomLabel}
                        onChange={(e) => setRoomLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleCreate();
                          }
                        }}
                        placeholder="e.g. Movie Night with Sam"
                        className="w-full rounded-xl border border-white/12 bg-[#07080d]/85 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-violet-400/60"
                      />
                    </div>

                    <ClickSpark
                      sparkColor={['#8b5cf6', '#22d3ee', '#f4f5fb']}
                      sparkCount={12}
                    >
                      <SpecularButton
                        size="lg"
                        radius={16}
                        tint="#8b5cf6"
                        tintOpacity={0.28}
                        textColor="#ffffff"
                        lineColor="#22d3ee"
                        baseColor="#6d28d9"
                        disabled={isBusy}
                        onClick={() => void handleCreate()}
                        className="w-full font-display font-semibold"
                      >
                        {isBusy ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Plus className="h-4 w-4" />
                        )}
                        <span>
                          {isBusy ? 'Opening Room…' : 'Create Private Room'}
                        </span>
                      </SpecularButton>
                    </ClickSpark>

                    <p className="text-center text-xs text-slate-400">
                      Generates a private 6-digit code & shareable invite link. No account needed.
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-4">
                    <div className="text-center">
                      <p className="text-xs font-medium text-slate-300">
                        Enter your friend&apos;s 6-digit room code
                      </p>
                    </div>

                    <div
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && joinCode.length === 6) {
                          e.preventDefault();
                          void handleJoin();
                        }
                      }}
                    >
                      <CodeSlots
                        length={6}
                        value={joinCode}
                        onChange={(code) => {
                          setJoinCode(code);
                          if (localError) setLocalError(null);
                          onClearError?.();
                        }}
                        status={activeError ? 'error' : 'idle'}
                        slotSize={42}
                        gap={7}
                        radius={12}
                        accentColor={avatarColor}
                        inkColor="#f4f5fb"
                        slotColor="#161a2b"
                        digitColor="#07080d"
                        ariaLabel="6-digit room code"
                      />
                    </div>

                    <ClickSpark
                      sparkColor={['#22d3ee', '#8b5cf6', '#f4f5fb']}
                      sparkCount={12}
                    >
                      <SpecularButton
                        size="lg"
                        radius={16}
                        tint="#22d3ee"
                        tintOpacity={0.22}
                        textColor="#ffffff"
                        lineColor="#8b5cf6"
                        baseColor="#0e7490"
                        disabled={isBusy || joinCode.length < 6}
                        onClick={() => void handleJoin()}
                        className="w-full font-display font-semibold"
                      >
                        {isBusy ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <ArrowRight className="h-4 w-4" />
                        )}
                        <span>{isBusy ? 'Joining Room…' : 'Join Room'}</span>
                      </SpecularButton>
                    </ClickSpark>
                  </div>
                )}

                {/* Status / Error banners */}
                {connectionBanner && (
                  <div
                    className={`flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs ${connectionBanner.tone}`}
                  >
                    {connectionBanner.spin && (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    )}
                    <span>{connectionBanner.text}</span>
                  </div>
                )}

                {activeError && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-500/35 bg-rose-500/12 px-3.5 py-2.5 text-xs text-rose-200">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-300" />
                    <span>{activeError}</span>
                  </div>
                )}
              </div>
            </BorderGlow>
          </div>

          {/* 1-Tap Recent Rooms */}
          {recentRooms.length > 0 && (
            <div className="lg:col-span-5">
              <SpotlightCard
                spotlightColor="#22d3ee"
                intensity={0.14}
                borderGlow={0.55}
                className="flex h-full flex-col justify-between border border-white/10 !bg-[#0c0e18]/85 !p-5 backdrop-blur-2xl"
              >
                <div>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Clock className="h-4 w-4 text-cyan-300" />
                      <h2 className="font-display text-sm font-bold text-white">
                        Recent Rooms
                      </h2>
                    </div>
                    <span className="rounded-full bg-white/[0.06] px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                      1-tap rejoin
                    </span>
                  </div>

                  <AnimatedList
                    items={animatedItems}
                    frame={false}
                    theme="dark"
                    width="100%"
                    maxHeight={340}
                    gap={8}
                    radius={14}
                    accentColor={avatarColor}
                    onItemSelect={(item) => {
                      if (typeof item === 'object' && item.id) {
                        void handleJoin(String(item.id));
                      }
                    }}
                    renderItem={(item) => {
                      const entry =
                        typeof item === 'object' ? item : { title: item };
                      const room = entry.id
                        ? recentRoomMap[String(entry.id)]
                        : undefined;
                      if (!room) return null;

                      return (
                        <div className="flex w-full items-center justify-between gap-3">
                          <div className="flex min-w-0 flex-1 items-center gap-3">
                            <div className="flex h-10 w-14 shrink-0 flex-col items-center justify-center rounded-xl border border-white/10 bg-[#090b13] font-mono text-[11px] font-bold text-cyan-200">
                              <span>#{room.roomCode}</span>
                            </div>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="truncate text-sm font-semibold text-white">
                                  {room.label ||
                                    room.lastPeerName ||
                                    `Room ${room.roomCode}`}
                                </span>
                                {room.unreadCount > 0 && (
                                  <span className="rounded-full bg-cyan-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                                    {room.unreadCount}
                                  </span>
                                )}
                              </div>
                              <div className="truncate text-xs text-slate-400">
                                {room.lastMessagePreview ||
                                  `${room.messageCount} saved message${
                                    room.messageCount === 1 ? '' : 's'
                                  }`}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <div className="text-right">
                              <div className="text-[11px] text-slate-400">
                                {formatRelativeTime(room.updatedAt)}
                              </div>
                              <div className="text-[10px] font-mono text-slate-500">
                                {room.messageCount} msgs
                              </div>
                            </div>

                            {onDeleteRecentRoom && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteRecentRoom(room.roomCode);
                                }}
                                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-500 transition hover:bg-rose-500/20 hover:text-rose-200"
                                title="Remove room from history"
                                aria-label={`Remove room ${room.roomCode}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    }}
                  />
                </div>

                {onImportBackup && (
                  <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3">
                    <span className="text-[11px] text-slate-400">
                      Stored locally in IndexedDB
                    </span>
                    <button
                      type="button"
                      onClick={() => importInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-white/10"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Restore Backup</span>
                    </button>
                    <input
                      ref={importInputRef}
                      type="file"
                      accept=".json,application/json"
                      onChange={handleImportFile}
                      className="hidden"
                    />
                  </div>
                )}
              </SpotlightCard>
            </div>
          )}
        </div>

        {/* Footer Backup Import link when no recent rooms exist yet */}
        {recentRooms.length === 0 && onImportBackup && (
          <div className="mt-5 flex items-center gap-2 text-xs text-slate-400">
            <span>Have a chat backup?</span>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="inline-flex items-center gap-1 font-medium text-cyan-300 underline decoration-cyan-400/40 underline-offset-4 hover:text-cyan-200"
            >
              <Upload className="h-3 w-3" />
              <span>Import JSON Backup</span>
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportFile}
              className="hidden"
            />
          </div>
        )}
      </main>
    </div>
  );
}

export default LobbyView;
