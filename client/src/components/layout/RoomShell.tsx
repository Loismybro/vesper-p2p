import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Clapperboard,
  Film,
  Lock,
  Maximize2,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  Sparkles,
  Tv,
  Unlock,
  Upload,
} from 'lucide-react';
import type { UseVesperRoomReturn } from '../../types/vesper';
import { ChatPanel } from '../chat/ChatPanel';
import { VcBar } from '../chat/VcBar';
import { Particles, SoftAurora } from '../reactbits';
import {
  StreamStudioModal,
  type StudioDualSyncLaunchPayload,
  type StudioLocalFileLaunchPayload,
  type StudioScreenShareLaunchPayload,
  type StudioTabMode,
  type StudioUrlLaunchPayload,
} from '../theater/StreamStudioModal';
import { TheaterPlayer } from '../theater/TheaterPlayer';

export interface RoomShellProps {
  vesper: UseVesperRoomReturn;
}

const LG_MEDIA_QUERY = '(min-width: 1024px)';

/**
 * Play a gentle, non-intrusive two-note WebAudio chime when a peer message arrives
 * while the tab is hidden and notification sounds are enabled.
 */
function playGentleMessageChime(): void {
  if (typeof window === 'undefined') return;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    const notes = [1046.5, 1318.51]; // Soft C6 -> E6 chime
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.085;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.055, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.24);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.26);
    });

    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 600);
  } catch {
    // Ignore autoplay/WebAudio restrictions when browser blocks background chime
  }
}

function getIsDesktopViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia(LG_MEDIA_QUERY).matches;
}

function getIsWindowFocusedVisible(): boolean {
  if (typeof document === 'undefined') return true;
  return document.visibilityState === 'visible' && document.hasFocus();
}

export const RoomShell: React.FC<RoomShellProps> = ({ vesper }) => {
  const {
    roomCode,
    inRoom,
    isHost,
    roomLocked,
    profile,
    peers,
    messages,
    mediaUrls,
    transfers,
    typingPeerNames,
    transportMode,
    latencyMs,
    inviteUrl,
    vc,
    theater,
    canScreenShare,
    updateProfile,
    leaveRoom,
    setRoomLocked,
    sendTextMessage,
    sendFileMessage,
    editMessage,
    deleteMessage,
    toggleReaction,
    sendTyping,
    markRoomAsRead,
    exportChatBackup,
    importChatBackup,
    clearRoomHistory,
    toggleSaveHistoryLocally,
    startVoiceRecording,
    stopVoiceRecording,
    cancelVoiceRecording,
    sendVoiceMessage,
    joinVc,
    leaveVc,
    toggleMicMute,
    toggleDeafen,
    setPushToTalk,
    setPushToTalkActive,
    setFriendVolume,
    attachLocalTheaterVideo,
    startScreenShareStream,
    startLocalFileStream,
    startUrlStream,
    remuxVideoFile,
    sendTheaterFileToFriend,
    loadSubtitleFile,
    stopTheater,
    theaterPlay,
    theaterPause,
    theaterSeek,
    theaterSetRate,
    theaterSetHostOnlyControl,
    theaterSetMovieVolume,
    reportTheaterTime,
    reportDualSyncReady,
    unlockSafariAudio,
    pushToast,
  } = vesper;

  const [isDesktop, setIsDesktop] = useState<boolean>(getIsDesktopViewport);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioInitialTab, setStudioInitialTab] =
    useState<StudioTabMode>('local-file');
  const [studioStarting, setStudioStarting] = useState(false);
  const [studioError, setStudioError] = useState<string | null>(null);

  const [theaterMinimized, setTheaterMinimized] = useState(false);
  const [chatCollapsed, setChatCollapsed] = useState(false);
  const [mobileTab, setMobileTab] = useState<'theater' | 'chat'>('theater');
  const [mobileUnreadCount, setMobileUnreadCount] = useState(0);
  const [bgUnreadCount, setBgUnreadCount] = useState(0);
  const [vcError, setVcError] = useState<string | null>(null);

  // Guest-side local objectUrl for Dual-File Sync Watch (when host starts dual-sync)
  const [guestDualSync, setGuestDualSync] = useState<{
    sourceId: string;
    objectUrl: string;
  } | null>(null);
  const guestDualSyncUrlRef = useRef<string | null>(null);
  const promptedDualSyncSourceRef = useRef<string | null>(null);

  // Live incoming message tracking (background title badge, mobile tab unread, chime)
  const joinedAtRef = useRef<number>(Date.now());
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const activeRoomRef = useRef<string | null>(null);

  // Track responsive lg breakpoint (Desktop & iPad Landscape vs Mobile & iPad Portrait)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia(LG_MEDIA_QUERY);
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  // Reset per-room tracking when roomCode changes
  useEffect(() => {
    if (activeRoomRef.current !== roomCode) {
      activeRoomRef.current = roomCode;
      joinedAtRef.current = Date.now();
      seenMessageIdsRef.current = new Set();
      setBgUnreadCount(0);
      setMobileUnreadCount(0);
      setTheaterMinimized(false);
      setChatCollapsed(false);
      setMobileTab('theater');
      setVcError(null);
    }
  }, [roomCode]);

  // Revoke guest Dual-File Sync URL when source changes, stops, or unmounts
  useEffect(() => {
    const activeSourceId =
      theater.active && theater.source?.type === 'dual-sync'
        ? theater.source.id
        : null;

    if (guestDualSync && guestDualSync.sourceId !== activeSourceId) {
      URL.revokeObjectURL(guestDualSync.objectUrl);
      if (guestDualSyncUrlRef.current === guestDualSync.objectUrl) {
        guestDualSyncUrlRef.current = null;
      }
      setGuestDualSync(null);
    }
  }, [theater.active, theater.source?.id, theater.source?.type, guestDualSync]);

  useEffect(() => {
    return () => {
      if (guestDualSyncUrlRef.current) {
        URL.revokeObjectURL(guestDualSyncUrlRef.current);
        guestDualSyncUrlRef.current = null;
      }
    };
  }, []);

  // Auto-reset transient theater layout flags when theater turns off or starts fresh
  const prevTheaterActiveRef = useRef(theater.active);
  useEffect(() => {
    if (theater.active && !prevTheaterActiveRef.current) {
      setTheaterMinimized(false);
      setMobileTab('theater');
      setMobileUnreadCount(0);
    } else if (!theater.active && prevTheaterActiveRef.current) {
      setTheaterMinimized(false);
      setChatCollapsed(false);
      setMobileUnreadCount(0);
    }
    prevTheaterActiveRef.current = theater.active;
  }, [theater.active]);

  // Notify guest smoothly once when friend starts a Dual-File Sync watch party
  useEffect(() => {
    const src = theater.source;
    if (
      !theater.active ||
      !src ||
      src.type !== 'dual-sync' ||
      theater.isHostStreaming
    ) {
      return;
    }
    if (promptedDualSyncSourceRef.current === src.id) return;
    promptedDualSyncSourceRef.current = src.id;
    pushToast({
      title: 'Dual-File 4K Sync Ready',
      description: `Pick your local copy of "${src.fileName || src.title}" to sync together.`,
      variant: 'info',
    });
  }, [theater.active, theater.source, theater.isHostStreaming, pushToast]);

  // Mark room messages read while visible & update background unread / WebAudio chime
  useEffect(() => {
    if (!inRoom) return;

    const handleVisible = () => {
      if (document.visibilityState === 'visible') {
        markRoomAsRead();
      }
      if (getIsWindowFocusedVisible()) {
        setBgUnreadCount(0);
      }
    };

    handleVisible();
    document.addEventListener('visibilitychange', handleVisible);
    window.addEventListener('focus', handleVisible);
    return () => {
      document.removeEventListener('visibilitychange', handleVisible);
      window.removeEventListener('focus', handleVisible);
    };
  }, [inRoom, markRoomAsRead]);

  useEffect(() => {
    if (!inRoom) return;

    let newlyArrivedPeerCount = 0;
    for (const msg of messages) {
      if (seenMessageIdsRef.current.has(msg.id)) continue;
      seenMessageIdsRef.current.add(msg.id);

      const isLiveIncomingPeerMsg =
        msg.senderId !== profile.peerId &&
        !msg.deletedAt &&
        msg.kind !== 'system' &&
        msg.createdAt >= joinedAtRef.current - 2500;

      if (isLiveIncomingPeerMsg) {
        newlyArrivedPeerCount += 1;
      }
    }

    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      markRoomAsRead();
    }

    if (newlyArrivedPeerCount > 0) {
      const hidden =
        typeof document !== 'undefined' ? document.hidden : false;
      const unfocused =
        typeof document !== 'undefined' ? !document.hasFocus() : false;

      if (hidden || unfocused) {
        setBgUnreadCount((prev) => prev + newlyArrivedPeerCount);
      }

      if (hidden && profile.soundEnabled) {
        playGentleMessageChime();
      }

      if (
        !isDesktop &&
        theater.active &&
        mobileTab === 'theater' &&
        !theaterMinimized
      ) {
        setMobileUnreadCount((prev) => prev + newlyArrivedPeerCount);
      }
    }
  }, [
    inRoom,
    messages,
    profile.peerId,
    profile.soundEnabled,
    markRoomAsRead,
    isDesktop,
    theater.active,
    mobileTab,
    theaterMinimized,
  ]);

  // Sync document.title with active room & background unread count
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const baseTitle = roomCode
      ? `Vesper · #${roomCode}`
      : 'Vesper — P2P Chat & Watch Party';
    document.title =
      bgUnreadCount > 0 ? `(${bgUnreadCount}) ${baseTitle}` : baseTitle;
  }, [roomCode, bgUnreadCount]);

  // Open Stream Studio helper
  const openStudio = useCallback(
    (preferredTab?: StudioTabMode) => {
      setStudioError(null);
      if (preferredTab) {
        setStudioInitialTab(preferredTab);
      } else if (theater.active && theater.source) {
        const t = theater.source.type;
        if (t === 'dual-sync') setStudioInitialTab('dual-sync');
        else if (t === 'screen') setStudioInitialTab('screen');
        else if (t === 'youtube' || t === 'hls' || t === 'url') {
          setStudioInitialTab('url');
        } else {
          setStudioInitialTab('local-file');
        }
      } else {
        setStudioInitialTab('local-file');
      }
      setStudioOpen(true);
    },
    [theater.active, theater.source]
  );

  // VC Join wrapper so permission errors display cleanly inside VcBar
  const handleJoinVc = useCallback(async () => {
    setVcError(null);
    try {
      await joinVc();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Microphone access was denied by the browser.';
      setVcError(msg);
    }
  }, [joinVc]);

  // Stream Studio launch handlers (rethrow errors so StreamStudioModal displays them)
  const handleStartLocalFile = useCallback(
    async (payload: StudioLocalFileLaunchPayload) => {
      setStudioStarting(true);
      setStudioError(null);
      try {
        await startLocalFileStream(payload.file, {
          dualSync: false,
          subtitleFile: payload.subtitle?.file,
          subtitleCues: payload.subtitle?.cues,
          subtitleTrack: payload.subtitle?.track,
        });
        setTheaterMinimized(false);
        setMobileTab('theater');
        setStudioOpen(false);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Unable to start local video stream.';
        setStudioError(msg);
        throw err;
      } finally {
        setStudioStarting(false);
      }
    },
    [startLocalFileStream]
  );

  const handleStartScreenShare = useCallback(
    async (payload?: StudioScreenShareLaunchPayload) => {
      setStudioStarting(true);
      setStudioError(null);
      try {
        await startScreenShareStream();
        if (payload?.subtitle?.file) {
          await loadSubtitleFile(payload.subtitle.file);
        }
        setTheaterMinimized(false);
        setMobileTab('theater');
        setStudioOpen(false);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Screen share was cancelled or blocked.';
        setStudioError(msg);
        throw err;
      } finally {
        setStudioStarting(false);
      }
    },
    [startScreenShareStream, loadSubtitleFile]
  );

  const handleStartUrlStream = useCallback(
    async (payload: StudioUrlLaunchPayload) => {
      setStudioStarting(true);
      setStudioError(null);
      try {
        await startUrlStream(payload.rawUrl, {
          title: payload.title,
          subtitleCues: payload.subtitle?.cues,
          subtitleTrack: payload.subtitle?.track,
        });
        setTheaterMinimized(false);
        setMobileTab('theater');
        setStudioOpen(false);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to launch URL stream.';
        setStudioError(msg);
        throw err;
      } finally {
        setStudioStarting(false);
      }
    },
    [startUrlStream]
  );

  const handleStartDualSync = useCallback(
    async (payload: StudioDualSyncLaunchPayload) => {
      setStudioStarting(true);
      setStudioError(null);
      try {
        const isGuestJoiningExistingDualSync =
          theater.active &&
          theater.source?.type === 'dual-sync' &&
          !theater.isHostStreaming;

        if (isGuestJoiningExistingDualSync && theater.source) {
          if (guestDualSyncUrlRef.current) {
            URL.revokeObjectURL(guestDualSyncUrlRef.current);
          }
          const guestObjectUrl = URL.createObjectURL(payload.file);
          guestDualSyncUrlRef.current = guestObjectUrl;
          setGuestDualSync({
            sourceId: theater.source.id,
            objectUrl: guestObjectUrl,
          });
          if (payload.subtitle?.file) {
            await loadSubtitleFile(payload.subtitle.file);
          }
          reportDualSyncReady(true, {
            fileName: payload.file.name,
            fileSizeBytes: payload.file.size,
            durationSec: payload.durationSec,
          });
        } else {
          await startLocalFileStream(payload.file, {
            dualSync: true,
            subtitleFile: payload.subtitle?.file,
            subtitleCues: payload.subtitle?.cues,
            subtitleTrack: payload.subtitle?.track,
          });
          reportDualSyncReady(true, {
            fileName: payload.file.name,
            fileSizeBytes: payload.file.size,
            durationSec: payload.durationSec,
          });
        }

        setTheaterMinimized(false);
        setMobileTab('theater');
        setStudioOpen(false);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to start Dual-File Sync.';
        setStudioError(msg);
        throw err;
      } finally {
        setStudioStarting(false);
      }
    },
    [
      theater.active,
      theater.source,
      theater.isHostStreaming,
      loadSubtitleFile,
      reportDualSyncReady,
      startLocalFileStream,
    ]
  );

  const handleSendFiles = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        await sendFileMessage(file);
      }
    },
    [sendFileMessage]
  );

  const handleImportBackup = useCallback(
    async (rawJson: string) => {
      try {
        await importChatBackup(rawJson);
      } catch (err) {
        pushToast({
          title: 'Backup import failed',
          description:
            err instanceof Error
              ? err.message
              : 'Selected file is not a valid Vesper chat backup.',
          variant: 'error',
        });
      }
    },
    [importChatBackup, pushToast]
  );

  const activeGuestDualSyncUrl =
    theater.active &&
    theater.source?.type === 'dual-sync' &&
    guestDualSync?.sourceId === theater.source.id
      ? guestDualSync.objectUrl
      : null;

  const needsGuestDualSyncFile =
    theater.active &&
    theater.source?.type === 'dual-sync' &&
    !theater.isHostStreaming &&
    !theater.localPreviewUrl &&
    !activeGuestDualSyncUrl;

  const effectiveMinimized =
    theater.active && (theaterMinimized || (!isDesktop && mobileTab === 'chat'));

  // Docked audio-only VC bar inside ChatPanel's topSlot
  const vcBarSlot = useMemo(
    () => (
      <VcBar
        joined={vc.joined}
        micMuted={vc.micMuted}
        deafened={vc.deafened}
        pushToTalk={vc.pushToTalk}
        pushToTalkActive={vc.pushToTalkActive}
        speaking={vc.speaking}
        localLevel={vc.localLevel}
        friendVolume={vc.friendVolume}
        peers={peers}
        peerSpeaking={vc.peerSpeaking}
        selfName={profile.displayName}
        selfColor={profile.avatarColor}
        vcError={vcError}
        onJoinVc={handleJoinVc}
        onLeaveVc={() => {
          setVcError(null);
          leaveVc();
        }}
        onToggleMute={toggleMicMute}
        onToggleDeafen={toggleDeafen}
        onTogglePushToTalk={() => setPushToTalk(!vc.pushToTalk)}
        onPushToTalkHold={setPushToTalkActive}
        onChangeFriendVolume={setFriendVolume}
      />
    ),
    [
      vc,
      peers,
      profile.displayName,
      profile.avatarColor,
      vcError,
      handleJoinVc,
      leaveVc,
      toggleMicMute,
      toggleDeafen,
      setPushToTalk,
      setPushToTalkActive,
      setFriendVolume,
    ]
  );

  // Header action slot inside ChatPanel (Watch Together CTA + Dual Sync / Sound / Lock)
  const chatHeaderExtra = (
    <div className="flex items-center gap-1.5">
      {needsGuestDualSyncFile && (
        <button
          type="button"
          onClick={() => openStudio('dual-sync')}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-cyan-400/50 bg-cyan-500/20 px-2.5 text-xs font-semibold text-cyan-100 shadow-[0_0_20px_-4px_rgba(34,211,238,0.55)] transition hover:bg-cyan-500/30 cursor-pointer animate-pulse"
          title="Select your local copy for Dual-File 4K Sync"
        >
          <Upload className="h-3.5 w-3.5 text-cyan-300" />
          <span>Pick Local File</span>
        </button>
      )}

      {!theater.active ? (
        <button
          type="button"
          onClick={() => openStudio('local-file')}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-violet-400/45 bg-gradient-to-r from-violet-600/80 via-fuchsia-500/60 to-cyan-500/75 px-3 text-xs font-semibold text-white shadow-[0_6px_22px_-6px_rgba(139,92,246,0.75)] transition hover:brightness-115 active:scale-[0.98] cursor-pointer"
          title="Watch a local file, screen share, or URL together"
        >
          <Tv className="h-3.5 w-3.5 text-cyan-200" />
          <span>Watch Together</span>
        </button>
      ) : theaterMinimized ? (
        <button
          type="button"
          onClick={() => {
            setTheaterMinimized(false);
            setMobileTab('theater');
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-2.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30 cursor-pointer"
          title="Expand Theater Player"
        >
          <Maximize2 className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Theater</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => openStudio()}
          className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-violet-400/35 bg-violet-500/20 px-2.5 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/30 cursor-pointer"
          title="Switch Watch Together stream"
        >
          <Clapperboard className="h-3.5 w-3.5 text-cyan-300" />
          <span className="hidden sm:inline">Switch Stream</span>
        </button>
      )}

      {theater.active && isDesktop && !theaterMinimized && (
        <button
          type="button"
          onClick={() => setChatCollapsed(true)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-xl border border-white/10 bg-white/[0.05] text-slate-300 transition hover:bg-white/10 hover:text-white cursor-pointer"
          title="Collapse chat sidebar for wider cinema"
          aria-label="Collapse chat sidebar"
        >
          <PanelRightClose className="h-3.5 w-3.5" />
        </button>
      )}

      <button
        type="button"
        onClick={() => updateProfile({ soundEnabled: !profile.soundEnabled })}
        className={`inline-flex h-8 w-8 items-center justify-center rounded-xl border transition cursor-pointer ${
          profile.soundEnabled
            ? 'border-white/10 bg-white/[0.05] text-slate-200 hover:bg-white/10'
            : 'border-white/10 bg-white/[0.02] text-slate-500 hover:bg-white/10 hover:text-slate-300'
        }`}
        title={
          profile.soundEnabled
            ? 'Background message chime enabled'
            : 'Background message chime muted'
        }
        aria-label={
          profile.soundEnabled
            ? 'Mute background message chime'
            : 'Enable background message chime'
        }
      >
        {profile.soundEnabled ? (
          <Bell className="h-3.5 w-3.5 text-cyan-300" />
        ) : (
          <BellOff className="h-3.5 w-3.5" />
        )}
      </button>

      {isHost && (
        <button
          type="button"
          onClick={() => setRoomLocked(!roomLocked)}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-xl border transition cursor-pointer ${
            roomLocked
              ? 'border-amber-400/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
              : 'border-white/10 bg-white/[0.05] text-slate-300 hover:bg-white/10 hover:text-white'
          }`}
          title={
            roomLocked
              ? 'Room is locked (tap to unlock)'
              : 'Lock room to block new joins'
          }
          aria-label={roomLocked ? 'Unlock room' : 'Lock room'}
        >
          {roomLocked ? (
            <Lock className="h-3.5 w-3.5" />
          ) : (
            <Unlock className="h-3.5 w-3.5" />
          )}
        </button>
      )}
    </div>
  );

  // Layout container classes (Chat-first centered hero vs Side-by-side Cinema vs Mini-player)
  const layoutRootClass = !theater.active
    ? 'mx-auto flex h-full min-h-0 w-full max-w-4xl flex-col'
    : effectiveMinimized
      ? 'mx-auto flex h-full min-h-0 w-full max-w-5xl flex-col gap-3'
      : isDesktop
        ? 'mx-auto flex h-full min-h-0 w-full max-w-[1680px] flex-row gap-4'
        : 'flex h-full min-h-0 w-full flex-col gap-2.5';

  const theaterPaneClass = effectiveMinimized
    ? 'w-full shrink-0'
    : isDesktop
      ? chatCollapsed
        ? 'relative flex min-h-0 w-full flex-1 flex-col justify-center'
        : 'relative flex min-h-0 w-[62%] shrink-0 flex-col justify-center'
      : 'relative flex min-h-0 w-full flex-1 flex-col justify-center';

  const chatPaneClass = !theater.active
    ? 'flex min-h-0 w-full flex-1 flex-col'
    : effectiveMinimized
      ? 'flex min-h-0 w-full flex-1 flex-col'
      : isDesktop
        ? chatCollapsed
          ? 'hidden'
          : 'flex min-h-0 w-[38%] flex-1 flex-col'
        : 'hidden';

  return (
    <div className="relative flex h-[100dvh] w-full flex-col overflow-hidden bg-[#07080d] text-[#f4f5fb] vesper-safe-area">
      {/* Subtle Ambient SoftAurora + Particles Backdrop (dimmed inside room for ultra-crisp chat & cinema) */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        <SoftAurora
          color1="#8b5cf6"
          color2="#22d3ee"
          speed={0.34}
          brightness={theater.active ? 0.34 : 0.46}
          opacity={theater.active ? 0.14 : 0.28}
          bandHeight={0.38}
          bandSpread={1.1}
          enableMouseInteraction={false}
          clickPulse={false}
        />
        <Particles
          particleCount={theater.active ? 24 : 48}
          particleSpread={12}
          speed={0.07}
          particleColors={['#a78bfa', '#22d3ee', '#f4f5fb']}
          particleBaseSize={55}
          opacity={theater.active ? 0.14 : 0.3}
          moveParticlesOnHover={false}
          clickBurst={false}
          paused={
            theater.active &&
            theater.playbackState === 'playing' &&
            !effectiveMinimized
          }
        />
        <div
          className="absolute inset-0"
          style={{
            background: theater.active
              ? 'radial-gradient(circle at 50% 25%, rgba(7,8,13,0.52) 0%, rgba(7,8,13,0.92) 85%)'
              : 'radial-gradient(circle at 50% 18%, rgba(7,8,13,0.38) 0%, rgba(7,8,13,0.88) 85%)',
          }}
        />
      </div>

      {/* Main Room Stage */}
      <main className="relative z-10 flex min-h-0 flex-1 flex-col px-2.5 py-2.5 sm:px-4 sm:py-4">
        {/* Mobile / iPad Portrait (< lg) Tab Switcher when Theater is Active */}
        {theater.active && !isDesktop && (
          <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2 rounded-2xl border border-white/10 bg-[#0c0e18]/85 p-1.5 backdrop-blur-xl">
            <div className="flex flex-1 items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setTheaterMinimized(false);
                  setMobileTab('theater');
                }}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  mobileTab === 'theater' && !theaterMinimized
                    ? 'bg-gradient-to-r from-violet-600/80 to-cyan-500/70 text-white shadow-md'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <Film className="h-3.5 w-3.5" />
                <span>Theater</span>
                {theater.playbackState === 'playing' && (
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileTab('chat');
                  setMobileUnreadCount(0);
                }}
                className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
                  mobileTab === 'chat' || theaterMinimized
                    ? 'bg-gradient-to-r from-violet-600/80 to-cyan-500/70 text-white shadow-md'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Chat</span>
                {mobileUnreadCount > 0 && (
                  <span className="inline-flex min-w-[18px] items-center justify-center rounded-full bg-cyan-400 px-1.5 py-0.2 text-[10px] font-bold text-slate-950">
                    {mobileUnreadCount > 99 ? '99+' : mobileUnreadCount}
                  </span>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={() => openStudio()}
              className="inline-flex h-8 items-center gap-1 rounded-xl border border-white/10 bg-white/[0.06] px-2.5 text-[11px] font-medium text-cyan-200 transition hover:bg-white/12 cursor-pointer"
              title="Open Stream Studio"
            >
              <Sparkles className="h-3 w-3" />
              <span>Studio</span>
            </button>
          </div>
        )}

        {/* Dual-Sync Guest Prompt Strip on Mobile Chat Tab or Minimized Mode */}
        {needsGuestDualSyncFile && effectiveMinimized && (
          <div className="mx-auto mb-2.5 flex w-full max-w-5xl shrink-0 items-center justify-between gap-3 rounded-2xl border border-cyan-400/35 bg-cyan-500/12 px-3.5 py-2 text-xs text-cyan-100 backdrop-blur-xl">
            <span className="truncate">
              Friend started 4K Dual-Sync for{' '}
              <strong className="text-white">
                {theater.source?.fileName || theater.source?.title}
              </strong>
              .
            </span>
            <button
              type="button"
              onClick={() => openStudio('dual-sync')}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-cyan-300/45 bg-cyan-400/20 px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-cyan-400/30 cursor-pointer"
            >
              <Upload className="h-3 w-3" />
              <span>Choose Local Copy</span>
            </button>
          </div>
        )}

        {/* Single-Tree Adaptive Layout (Keyed panes preserve DOM across all mode/tab transitions) */}
        <div className={layoutRootClass}>
          {theater.active && (
            <div key="vesper-theater" className={theaterPaneClass}>
              <TheaterPlayer
                source={theater.source}
                isHost={isHost}
                isHostStreaming={theater.isHostStreaming}
                localPreviewUrl={theater.localPreviewUrl ?? activeGuestDualSyncUrl}
                localStream={theater.localStream}
                remoteStream={theater.remoteStream}
                playbackState={theater.playbackState}
                currentTimeSec={theater.currentTimeSec}
                playbackRate={theater.playbackRate}
                hostOnlyControl={theater.hostOnlyControl}
                movieVolume={theater.movieVolume}
                vcActive={vc.joined}
                friendVcVolume={vc.friendVolume}
                captureModeLabel={theater.captureModeLabel}
                subtitles={theater.subtitles}
                activeSubtitleTrack={theater.activeSubtitleTrack}
                activeCueText={theater.activeCueText}
                peers={peers}
                peerReadyMap={theater.peerReadyMap}
                minimized={effectiveMinimized}
                onVideoElementReady={attachLocalTheaterVideo}
                onPlay={theaterPlay}
                onPause={theaterPause}
                onSeek={theaterSeek}
                onRateChange={theaterSetRate}
                onToggleHostOnlyControl={theaterSetHostOnlyControl}
                onMovieVolumeChange={theaterSetMovieVolume}
                onFriendVcVolumeChange={setFriendVolume}
                onToggleMinimize={(nextMin) => {
                  setTheaterMinimized(nextMin);
                  if (nextMin) {
                    if (!isDesktop) {
                      setMobileTab('chat');
                      setMobileUnreadCount(0);
                    }
                  } else {
                    setMobileTab('theater');
                  }
                }}
                onOpenStudio={() => openStudio()}
                onStopStream={() => {
                  setTheaterMinimized(false);
                  stopTheater();
                }}
                onTimeUpdate={reportTheaterTime}
                onEnded={() => {
                  if (isHost || !theater.hostOnlyControl) {
                    theaterPause(theater.currentTimeSec);
                  }
                }}
                onLoadSubtitleFile={loadSubtitleFile}
                onUserGesture={unlockSafariAudio}
              />

              {/* Desktop Expand-Chat Pill when Chat Rail is Collapsed */}
              {isDesktop && chatCollapsed && !effectiveMinimized && (
                <div className="mt-3 flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => setChatCollapsed(false)}
                    className="inline-flex items-center gap-2 rounded-2xl border border-white/12 bg-[#0d101c]/90 px-3.5 py-2 text-xs font-semibold text-slate-100 shadow-xl backdrop-blur-xl transition hover:border-cyan-400/40 hover:bg-[#131729] cursor-pointer"
                  >
                    <PanelRightOpen className="h-4 w-4 text-cyan-300" />
                    <span>Show Chat & VC</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div key="vesper-chat" className={chatPaneClass}>
            <ChatPanel
              roomCode={roomCode ?? ''}
              selfPeerId={profile.peerId}
              selfName={profile.displayName}
              selfColor={profile.avatarColor}
              peers={peers}
              messages={messages}
              mediaUrls={mediaUrls}
              transfers={transfers}
              typingPeerNames={typingPeerNames}
              transportMode={transportMode}
              rttMs={latencyMs}
              saveHistoryLocally={profile.saveHistoryLocally}
              inviteUrl={inviteUrl ?? undefined}
              topSlot={vcBarSlot}
              headerExtra={chatHeaderExtra}
              onSendMessage={sendTextMessage}
              onSendFiles={handleSendFiles}
              onStartVoiceRecord={startVoiceRecording}
              onStopVoiceRecord={() => stopVoiceRecording(false)}
              onCancelVoiceRecord={cancelVoiceRecording}
              onSendVoiceDraft={(draft, replyTo) =>
                sendVoiceMessage(draft, replyTo)
              }
              onEditMessage={editMessage}
              onDeleteMessage={(messageId) => deleteMessage(messageId, true)}
              onToggleReaction={toggleReaction}
              onTypingChange={sendTyping}
              onToggleSaveHistory={toggleSaveHistoryLocally}
              onExportBackup={exportChatBackup}
              onImportBackup={handleImportBackup}
              onClearRoomHistory={clearRoomHistory}
              onLeaveRoom={leaveRoom}
            />
          </div>
        </div>
      </main>

      {/* Stream Studio Modal (Local File / iPad VLC, Screen Share, URL/YouTube/HLS, Dual-File Sync) */}
      <StreamStudioModal
        open={studioOpen}
        onClose={() => {
          setStudioOpen(false);
          setStudioError(null);
        }}
        canScreenShare={canScreenShare}
        initialTab={studioInitialTab}
        currentSource={theater.source}
        peers={peers}
        peerReadyMap={theater.peerReadyMap}
        onStartLocalFile={handleStartLocalFile}
        onStartScreenShare={handleStartScreenShare}
        onStartUrlStream={handleStartUrlStream}
        onStartDualSync={handleStartDualSync}
        onRemuxFile={remuxVideoFile}
        onSendFileToFriend={sendTheaterFileToFriend}
        isStarting={studioStarting}
        errorMessage={studioError}
      />
    </div>
  );
};

export default RoomShell;
