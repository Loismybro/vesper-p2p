import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  Captions,
  CaptionsOff,
  Expand,
  Headphones,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Tv,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  PeerInfo,
  StreamSource,
  SubtitleCue,
  SubtitleTrackMeta,
  TheaterPlaybackState,
} from '../../types/protocol';
import { ElasticSlider, ShinyText, SpecularButton } from '../reactbits';
import {
  SubtitleOverlay,
  parseSubtitleFileText,
  type SubtitleSize,
} from './SubtitleOverlay';

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          width?: string | number;
          height?: string | number;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YouTubePlayerInstance }) => void;
            onStateChange?: (event: {
              data: number;
              target: YouTubePlayerInstance;
            }) => void;
            onError?: (event: { data: number }) => void;
          };
        }
      ) => YouTubePlayerInstance;
      PlayerState?: {
        UNSTARTED: number;
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
        CUED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface YouTubePlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setPlaybackRate: (suggestedRate: number) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

interface WebKitVideoElement extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
}

export interface TheaterPlayerProps {
  /** Active stream source metadata; null renders an empty Launch Studio prompt */
  source: StreamSource | null;
  /** Whether the local peer is the room/stream host */
  isHost: boolean;
  /** Whether the local peer is actively broadcasting a local video or screen stream */
  isHostStreaming?: boolean;
  /** Local objectURL or media URL preview for host/dual-sync/direct playback */
  localPreviewUrl?: string | null;
  /** Optional local MediaStream (e.g. host screen share preview) */
  localStream?: MediaStream | null;
  /** Incoming remote WebRTC MediaStream for guests watching local-file/screen shares */
  remoteStream?: MediaStream | null;
  /** Authoritative watch-party playback state */
  playbackState: TheaterPlaybackState;
  /** Authoritative watch-party time in seconds */
  currentTimeSec: number;
  /** Playback speed multiplier (1, 1.25, 1.5, 2) */
  playbackRate: number;
  /** When true, only the host may play/pause/seek/change playback speed */
  hostOnlyControl: boolean;
  /** Movie audio volume (0..1) */
  movieVolume: number;
  /** Whether audio-only VC is active in the room (shows quick Friend VC Volume slider) */
  vcActive?: boolean;
  /** Friend VC audio volume (0..1); if provided, shows quick Friend VC mixer slider */
  friendVcVolume?: number;
  /** Capture mode badge label (e.g. "Streaming via iPad Canvas+Audio Bridge") */
  captureModeLabel?: string | null;
  /** Loaded subtitle cues */
  subtitles?: SubtitleCue[];
  /** Loaded subtitle track metadata */
  activeSubtitleTrack?: SubtitleTrackMeta | null;
  /** Optional single-cue broadcast text */
  activeCueText?: string | null;
  /** Connected peers (used for Dual Sync readiness badge) */
  peers?: PeerInfo[];
  /** Peer readiness map for Dual Sync */
  peerReadyMap?: Record<string, boolean>;
  /** Controlled mini-player collapsed state */
  minimized?: boolean;
  /** Optional external ref to the active HTMLVideoElement for WebRTC capture bridge */
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  /** Callback invoked when the HTMLVideoElement mounts or swaps */
  onVideoElementReady?: (videoEl: HTMLVideoElement | null) => void;
  /** Playback & control callbacks */
  onPlay?: (currentTimeSec: number) => void;
  onPause?: (currentTimeSec: number) => void;
  onSeek?: (timeSec: number) => void;
  onRateChange?: (rate: number) => void;
  onToggleHostOnlyControl?: (hostOnly: boolean) => void;
  onMovieVolumeChange?: (volume: number) => void;
  onFriendVcVolumeChange?: (volume: number) => void;
  onToggleMinimize?: (minimized: boolean) => void;
  onOpenStudio?: () => void;
  onStopStream?: () => void;
  /** Periodic playback progress callback from active media element */
  onTimeUpdate?: (currentTimeSec: number, durationSec: number) => void;
  onEnded?: () => void;
  /** Optional subtitle upload/parse callbacks from inside Theater */
  onLoadSubtitleFile?: (file: File) => void;
  onSubtitleCuesLoaded?: (track: SubtitleTrackMeta, cues: SubtitleCue[]) => void;
  /** Fires on user tap/click so iPad Safari AudioContext can resume cleanly */
  onUserGesture?: () => void;
  className?: string;
}

const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('No window environment'));
  }
  if (window.YT?.Player) {
    return Promise.resolve();
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<void>((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      resolve();
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (!existingScript) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => {
        ytApiPromise = null;
        reject(new Error('Could not load YouTube IFrame API'));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

function extractYouTubeIdFallback(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      return parsed.pathname.split('/').filter(Boolean)[0];
    }
    if (host.includes('youtube')) {
      const v = parsed.searchParams.get('v');
      if (v) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length >= 2) return parts[1];
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function formatTimeCode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function isExternalHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) && !url.includes('/api/proxy-stream');
}

export const TheaterPlayer: React.FC<TheaterPlayerProps> = ({
  source,
  isHost,
  isHostStreaming = false,
  localPreviewUrl,
  localStream,
  remoteStream,
  playbackState,
  currentTimeSec,
  playbackRate,
  hostOnlyControl,
  movieVolume,
  vcActive = false,
  friendVcVolume,
  captureModeLabel,
  subtitles = [],
  activeSubtitleTrack = null,
  activeCueText = null,
  peers = [],
  peerReadyMap = {},
  minimized,
  videoRef,
  onVideoElementReady,
  onPlay,
  onPause,
  onSeek,
  onRateChange,
  onToggleHostOnlyControl,
  onMovieVolumeChange,
  onFriendVcVolumeChange,
  onToggleMinimize,
  onOpenStudio,
  onStopStream,
  onTimeUpdate,
  onEnded,
  onLoadSubtitleFile,
  onSubtitleCuesLoaded,
  onUserGesture,
  className = '',
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mediaVideoRef = useRef<HTMLVideoElement | null>(null);
  const ytHostRef = useRef<HTMLDivElement>(null);
  const ytPlayerRef = useRef<YouTubePlayerInstance | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const subtitleFileInputRef = useRef<HTMLInputElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);

  const [internalMinimized, setInternalMinimized] = useState(false);
  const isMinimized = minimized ?? internalMinimized;

  const [localSubEnabled, setLocalSubEnabled] = useState(true);
  const [localSubSize, setLocalSubSize] = useState<SubtitleSize>('md');
  const [localParsedSub, setLocalParsedSub] = useState<{
    track: SubtitleTrackMeta;
    cues: SubtitleCue[];
  } | null>(null);

  const [usingProxy, setUsingProxy] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [needsTapToUnmute, setNeedsTapToUnmute] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);

  const [mediaCurrentTime, setMediaCurrentTime] = useState(currentTimeSec || 0);
  const [mediaDuration, setMediaDuration] = useState(source?.durationSec || 0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubTargetTime, setScrubTargetTime] = useState<number | null>(null);
  const [hoverScrubInfo, setHoverScrubInfo] = useState<{
    pct: number;
    timeSec: number;
  } | null>(null);

  const [internalMovieVolume, setInternalMovieVolume] = useState(movieVolume);
  const prevNonZeroVolRef = useRef(movieVolume > 0 ? movieVolume : 0.85);
  const [showMobileMixer, setShowMobileMixer] = useState(false);

  const suppressYtEventsUntilRef = useRef(0);
  const suppressVideoEventsUntilRef = useRef(0);
  const mediaRecoveredRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const lastReportedVolumeRef = useRef(movieVolume);

  // Sync controlled movieVolume into internal state
  useEffect(() => {
    setInternalMovieVolume(movieVolume);
    lastReportedVolumeRef.current = movieVolume;
    if (movieVolume > 0.01) {
      prevNonZeroVolRef.current = movieVolume;
    }
  }, [movieVolume]);

  const effectiveMovieVolume = onMovieVolumeChange
    ? movieVolume
    : internalMovieVolume;

  const setMovieVolumeSafe = useCallback(
    (vol: number) => {
      const clamped = Math.max(0, Math.min(1, vol));
      setInternalMovieVolume(clamped);
      if (clamped > 0.01) prevNonZeroVolRef.current = clamped;
      onMovieVolumeChange?.(clamped);
    },
    [onMovieVolumeChange]
  );

  // Classify rendering strategy from source + streams
  const isYouTube = source?.type === 'youtube';
  const youtubeVideoId = useMemo(
    () =>
      isYouTube
        ? source?.youtubeVideoId || extractYouTubeIdFallback(source?.url)
        : undefined,
    [isYouTube, source?.youtubeVideoId, source?.url]
  );

  const isUrlOrHls = source?.type === 'url' || source?.type === 'hls';
  const useRemoteStream =
    Boolean(remoteStream) &&
    !isHostStreaming &&
    !isYouTube &&
    !isUrlOrHls &&
    !(source?.type === 'dual-sync' && Boolean(localPreviewUrl));

  const useLocalStreamPreview =
    Boolean(localStream) && !useRemoteStream && source?.type === 'screen';

  const rawVideoUrl = useMemo(() => {
    if (isYouTube || useRemoteStream || useLocalStreamPreview) return null;
    if (localPreviewUrl) return localPreviewUrl;
    if (isUrlOrHls && source?.url) return source.url;
    return null;
  }, [
    isYouTube,
    useRemoteStream,
    useLocalStreamPreview,
    localPreviewUrl,
    isUrlOrHls,
    source?.url,
  ]);

  const isHlsStream = Boolean(
    rawVideoUrl &&
      (source?.type === 'hls' || /\.m3u8(\?|$)/i.test(rawVideoUrl))
  );

  const resolvedVideoUrl = useMemo(() => {
    if (!rawVideoUrl) return null;
    if (usingProxy && isExternalHttpUrl(rawVideoUrl)) {
      return `/api/proxy-stream?url=${encodeURIComponent(rawVideoUrl)}`;
    }
    return rawVideoUrl;
  }, [rawVideoUrl, usingProxy]);

  const isDualSyncAwaitingGuestFile =
    source?.type === 'dual-sync' && !localPreviewUrl && !remoteStream;

  const isLiveWebRtcFeed = useRemoteStream || useLocalStreamPreview;
  const bridgeOwnsMonitorVolume = Boolean(
    isHostStreaming && captureModeLabel === 'iPad Canvas+Audio Bridge'
  );
  const canControl = !hostOnlyControl || isHost;

  const activeCues = subtitles.length > 0 ? subtitles : localParsedSub?.cues ?? [];
  const activeTrackMeta = activeSubtitleTrack ?? localParsedSub?.track ?? null;

  // Reset per-source transient flags when source changes
  useEffect(() => {
    setUsingProxy(false);
    setPlayerError(null);
    setNeedsTapToUnmute(false);
    setIsBuffering(false);
    mediaRecoveredRef.current = false;
    setMediaCurrentTime(currentTimeSec || 0);
    setMediaDuration(source?.durationSec || 0);
    setBufferedPercent(0);
  }, [source?.id, source?.url]);

  // Ref setter so parent & WebRTC bridge always receive the exact <video> element
  const attachVideoElementRef = useCallback(
    (el: HTMLVideoElement | null) => {
      mediaVideoRef.current = el;
      if (videoRef) {
        (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current =
          el;
      }
      onVideoElementReady?.(el);
    },
    [videoRef, onVideoElementReady]
  );

  // Wake auto-hide control bar timer
  const wakeControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (playbackState === 'playing' && !isMinimized && !isScrubbing) {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 3200);
    }
  }, [playbackState, isMinimized, isScrubbing]);

  useEffect(() => {
    wakeControls();
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, [wakeControls]);

  // Sync document fullscreen status
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Safe play helper with iPad Safari Tap-to-Unmute fallback
  const safePlayVideoElement = useCallback(
    async (videoEl: HTMLVideoElement, shouldMutePreview: boolean) => {
      suppressVideoEventsUntilRef.current = performance.now() + 450;
      try {
        videoEl.muted =
          shouldMutePreview || (!bridgeOwnsMonitorVolume && effectiveMovieVolume === 0);
        if (!videoEl.muted) {
          try {
            videoEl.volume = bridgeOwnsMonitorVolume ? 1 : effectiveMovieVolume;
          } catch {
            // iOS Safari volume is read-only
          }
        }
        await videoEl.play();
        if (!shouldMutePreview && !videoEl.muted) {
          setNeedsTapToUnmute(false);
        }
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'AbortError' || !shouldMutePreview) {
          try {
            suppressVideoEventsUntilRef.current = performance.now() + 450;
            videoEl.muted = true;
            await videoEl.play();
            if (!shouldMutePreview) {
              setNeedsTapToUnmute(true);
            }
          } catch {
            if (!shouldMutePreview) {
              setNeedsTapToUnmute(true);
            }
          }
        }
      }
    },
    [bridgeOwnsMonitorVolume, effectiveMovieVolume]
  );

  // Mount & attach <video> source (WebRTC MediaStream OR HLS.js OR Direct/Blob URL)
  useEffect(() => {
    const videoEl = mediaVideoRef.current;
    if (!videoEl || isYouTube || isDualSyncAwaitingGuestFile) return;

    // Tear down any previous HLS instance
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    // Case A: Remote WebRTC stream or Host local screen stream
    if (useRemoteStream || useLocalStreamPreview) {
      const targetStream = useRemoteStream ? remoteStream : localStream;
      if (videoEl.src) {
        videoEl.removeAttribute('src');
      }
      videoEl.removeAttribute('crossorigin');
      if (videoEl.srcObject !== (targetStream ?? null)) {
        videoEl.srcObject = targetStream ?? null;
      }
      if (targetStream) {
        void safePlayVideoElement(videoEl, useLocalStreamPreview);
      }
      return;
    }

    // Clear srcObject when switching back to URL/file playback
    if (videoEl.srcObject) {
      videoEl.srcObject = null;
    }

    if (!resolvedVideoUrl) {
      videoEl.removeAttribute('src');
      videoEl.load();
      return;
    }

    // Set crossOrigin="anonymous" for external http(s) media so canvas/audio capture stays untainted
    if (rawVideoUrl && isExternalHttpUrl(rawVideoUrl)) {
      videoEl.crossOrigin = 'anonymous';
    } else {
      videoEl.removeAttribute('crossorigin');
    }

    // Case B: HLS (.m3u8)
    if (isHlsStream) {
      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 30,
        });
        hlsRef.current = hls;
        hls.loadSource(resolvedVideoUrl);
        hls.attachMedia(videoEl);

        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          setPlayerError(null);
          if (currentTimeSec > 0.5) {
            videoEl.currentTime = currentTimeSec;
          }
          if (playbackState === 'playing') {
            void safePlayVideoElement(videoEl, false);
          }
        });

        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!data.fatal) return;
          if (
            data.type === Hls.ErrorTypes.NETWORK_ERROR &&
            !usingProxy &&
            rawVideoUrl &&
            isExternalHttpUrl(rawVideoUrl)
          ) {
            hls.destroy();
            hlsRef.current = null;
            setUsingProxy(true);
            return;
          }
          if (
            data.type === Hls.ErrorTypes.MEDIA_ERROR &&
            !mediaRecoveredRef.current
          ) {
            mediaRecoveredRef.current = true;
            hls.recoverMediaError();
            return;
          }
          setPlayerError(
            'Unable to play this HLS stream. The origin may be offline or blocked.'
          );
        });

        return () => {
          hls.destroy();
          if (hlsRef.current === hls) hlsRef.current = null;
        };
      }

      // Native Safari / iPadOS HLS fallback
      if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        videoEl.src = resolvedVideoUrl;
        videoEl.load();
        return;
      }

      setPlayerError('HLS streaming is not supported in this browser.');
      return;
    }

    // Case C: Direct MP4/WebM/MOV/Blob URL
    videoEl.src = resolvedVideoUrl;
    videoEl.load();
  }, [
    isYouTube,
    isDualSyncAwaitingGuestFile,
    useRemoteStream,
    useLocalStreamPreview,
    remoteStream,
    localStream,
    resolvedVideoUrl,
    rawVideoUrl,
    isHlsStream,
    usingProxy,
  ]);

  // Synchronize HTML <video> play/pause/seek/rate/volume with authoritative props
  useEffect(() => {
    const videoEl = mediaVideoRef.current;
    if (!videoEl || isYouTube || isDualSyncAwaitingGuestFile) return;

    // Volume & mute (when iPad Canvas+Audio Bridge is active, keep <video> unmuted at 1 so peer streamDest receives full audio while localGain scales host speakers)
    if (useLocalStreamPreview) {
      videoEl.muted = true;
    } else if (bridgeOwnsMonitorVolume) {
      if (!needsTapToUnmute) {
        videoEl.muted = false;
        try {
          videoEl.volume = 1;
        } catch {
          // iPadOS read-only volume
        }
      }
    } else if (!needsTapToUnmute) {
      videoEl.muted = effectiveMovieVolume === 0;
      try {
        videoEl.volume = effectiveMovieVolume;
      } catch {
        // iPadOS read-only volume
      }
    }

    if (isLiveWebRtcFeed) {
      if (videoEl.paused && (remoteStream || localStream)) {
        void safePlayVideoElement(videoEl, useLocalStreamPreview);
      }
      return;
    }

    // Seekable playback rate & drift sync
    if (Number.isFinite(playbackRate) && playbackRate > 0) {
      if (Math.abs(videoEl.playbackRate - playbackRate) > 0.01) {
        videoEl.playbackRate = playbackRate;
      }
    }

    if (
      !isScrubbing &&
      Number.isFinite(currentTimeSec) &&
      videoEl.readyState >= 1
    ) {
      const drift = Math.abs(videoEl.currentTime - currentTimeSec);
      if (drift > 1.25) {
        try {
          suppressVideoEventsUntilRef.current = performance.now() + 450;
          videoEl.currentTime = currentTimeSec;
          setMediaCurrentTime(currentTimeSec);
        } catch {
          // Ignore seek before buffer metadata stabilizes
        }
      }
    }

    if (playbackState === 'playing' && videoEl.paused) {
      void safePlayVideoElement(videoEl, false);
    } else if (playbackState === 'paused' && !videoEl.paused) {
      suppressVideoEventsUntilRef.current = performance.now() + 450;
      videoEl.pause();
    }
  }, [
    isYouTube,
    isDualSyncAwaitingGuestFile,
    isLiveWebRtcFeed,
    bridgeOwnsMonitorVolume,
    useLocalStreamPreview,
    remoteStream,
    localStream,
    needsTapToUnmute,
    effectiveMovieVolume,
    playbackRate,
    playbackState,
    currentTimeSec,
    isScrubbing,
    safePlayVideoElement,
  ]);

  const ytLatestRef = useRef({
    playbackState,
    canControl,
    isScrubbing,
    effectiveMovieVolume,
    playbackRate,
    currentTimeSec,
    onPlay,
    onPause,
    onEnded,
    onTimeUpdate,
  });
  ytLatestRef.current = {
    playbackState,
    canControl,
    isScrubbing,
    effectiveMovieVolume,
    playbackRate,
    currentTimeSec,
    onPlay,
    onPause,
    onEnded,
    onTimeUpdate,
  };

  // Mount & sync YouTube IFrame Player
  useEffect(() => {
    if (!isYouTube || !youtubeVideoId) return;
    const hostNode = ytHostRef.current;
    if (!hostNode) return;

    let cancelled = false;
    let pollTimer: number | null = null;
    hostNode.innerHTML = '';

    const mountTarget = document.createElement('div');
    mountTarget.className = 'h-full w-full';
    hostNode.appendChild(mountTarget);

    loadYouTubeIframeApi()
      .then(() => {
        if (cancelled || !window.YT?.Player) return;

        const player = new window.YT.Player(mountTarget, {
          videoId: youtubeVideoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: ytLatestRef.current.playbackState === 'playing' ? 1 : 0,
            controls: 0,
            disablekb: 1,
            modestbranding: 1,
            rel: 0,
            playsinline: 1,
            enablejsapi: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              const yt = event.target;
              const live = ytLatestRef.current;
              ytPlayerRef.current = yt;
              suppressYtEventsUntilRef.current = performance.now() + 500;

              try {
                yt.setVolume(Math.round(live.effectiveMovieVolume * 100));
                if (live.effectiveMovieVolume === 0) yt.mute();
                else yt.unMute();
                if (live.playbackRate !== 1) yt.setPlaybackRate(live.playbackRate);
                if (live.currentTimeSec > 0.5) yt.seekTo(live.currentTimeSec, true);
                if (live.playbackState === 'playing') {
                  yt.playVideo();
                  window.setTimeout(() => {
                    if (cancelled || !ytPlayerRef.current) return;
                    const st = ytPlayerRef.current.getPlayerState?.();
                    if (st === -1 || st === 5) {
                      setNeedsTapToUnmute(true);
                    }
                  }, 700);
                }
              } catch {
                // Ignore transient YT API startup states
              }

              const dur = yt.getDuration?.() ?? 0;
              if (dur > 0) setMediaDuration(dur);
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const YTState = window.YT?.PlayerState;
              if (!YTState) return;
              const live = ytLatestRef.current;

              if (event.data === YTState.BUFFERING) {
                setIsBuffering(true);
                return;
              }
              setIsBuffering(false);

              if (event.data === YTState.PLAYING) {
                setNeedsTapToUnmute(false);
              }

              if (event.data === YTState.ENDED) {
                live.onEnded?.();
                return;
              }

              if (performance.now() < suppressYtEventsUntilRef.current) {
                return;
              }

              if (!live.canControl) return;
              const pos = event.target.getCurrentTime?.() ?? 0;
              if (event.data === YTState.PLAYING && live.playbackState !== 'playing') {
                live.onPlay?.(pos);
              } else if (
                event.data === YTState.PAUSED &&
                live.playbackState === 'playing'
              ) {
                live.onPause?.(pos);
              }
            },
            onError: () => {
              if (!cancelled) {
                setPlayerError(
                  'YouTube blocked embedded playback for this video ID, or the link is unavailable.'
                );
              }
            },
          },
        });

        ytPlayerRef.current = player;

        pollTimer = window.setInterval(() => {
          const yt = ytPlayerRef.current;
          if (!yt) return;
          const live = ytLatestRef.current;
          try {
            const cur = yt.getCurrentTime?.() ?? 0;
            const dur = yt.getDuration?.() ?? 0;
            if (!live.isScrubbing && Number.isFinite(cur)) {
              setMediaCurrentTime(cur);
            }
            if (Number.isFinite(dur) && dur > 0) {
              setMediaDuration(dur);
            }
            if (yt.getPlayerState?.() === window.YT?.PlayerState?.PLAYING) {
              live.onTimeUpdate?.(cur, dur);
            }
          } catch {
            // YT player not ready yet
          }
        }, 250);
      })
      .catch(() => {
        if (!cancelled) {
          setPlayerError('Could not load YouTube Player API.');
        }
      });

    return () => {
      cancelled = true;
      if (pollTimer !== null) window.clearInterval(pollTimer);
      try {
        ytPlayerRef.current?.destroy();
      } catch {
        // Ignore teardown errors
      }
      ytPlayerRef.current = null;
    };
  }, [isYouTube, youtubeVideoId]);

  // Apply external sync updates to active YouTube player
  useEffect(() => {
    const yt = ytPlayerRef.current;
    if (!isYouTube || !yt) return;

    suppressYtEventsUntilRef.current = performance.now() + 500;
    try {
      yt.setVolume(Math.round(effectiveMovieVolume * 100));
      if (effectiveMovieVolume === 0 || needsTapToUnmute) yt.mute();
      else yt.unMute();

      if (playbackRate > 0) {
        yt.setPlaybackRate(playbackRate);
      }

      if (!isScrubbing && Number.isFinite(currentTimeSec)) {
        const ytCur = yt.getCurrentTime?.() ?? 0;
        if (Math.abs(ytCur - currentTimeSec) > 1.35) {
          yt.seekTo(currentTimeSec, true);
          setMediaCurrentTime(currentTimeSec);
        }
      }

      const ytState = yt.getPlayerState?.();
      const YTState = window.YT?.PlayerState;
      if (YTState) {
        if (playbackState === 'playing' && ytState !== YTState.PLAYING) {
          yt.playVideo();
        } else if (playbackState === 'paused' && ytState === YTState.PLAYING) {
          yt.pauseVideo();
        }
      }
    } catch {
      // Ignore YT API calls before onReady completes
    }
  }, [
    isYouTube,
    effectiveMovieVolume,
    needsTapToUnmute,
    playbackRate,
    currentTimeSec,
    playbackState,
    isScrubbing,
  ]);

  // Handle HTML <video> element error -> Automatic /api/proxy-stream CORS fallback
  const handleVideoError = () => {
    if (
      !usingProxy &&
      rawVideoUrl &&
      isExternalHttpUrl(rawVideoUrl) &&
      !isHlsStream
    ) {
      setUsingProxy(true);
      setPlayerError(null);
      return;
    }

    if (source?.type === 'local-file' || source?.type === 'dual-sync') {
      setPlayerError(
        'This file codec could not be decoded natively in this browser. Open Stream Studio to lossless-remux to MP4.'
      );
      return;
    }

    setPlayerError(
      'Unable to load this video stream. Verify the URL or switch to another stream source.'
    );
  };

  // User actions
  const handleTapToUnmute = async () => {
    onUserGesture?.();
    setNeedsTapToUnmute(false);

    if (isYouTube && ytPlayerRef.current) {
      try {
        ytPlayerRef.current.unMute();
        ytPlayerRef.current.setVolume(
          Math.round((effectiveMovieVolume > 0 ? effectiveMovieVolume : 0.85) * 100)
        );
        ytPlayerRef.current.playVideo();
      } catch {
        // Ignore
      }
      return;
    }

    const videoEl = mediaVideoRef.current;
    if (videoEl) {
      videoEl.muted = !bridgeOwnsMonitorVolume && effectiveMovieVolume === 0;
      try {
        videoEl.volume = bridgeOwnsMonitorVolume
          ? 1
          : effectiveMovieVolume > 0
            ? effectiveMovieVolume
            : 0.85;
      } catch {
        // iPadOS read-only volume
      }
      try {
        await videoEl.play();
      } catch {
        // Ignore
      }
    }
  };

  const handleTogglePlayPause = () => {
    if (!canControl) return;
    onUserGesture?.();
    wakeControls();

    const pos = isYouTube
      ? ytPlayerRef.current?.getCurrentTime?.() ?? mediaCurrentTime
      : mediaVideoRef.current?.currentTime ?? mediaCurrentTime;

    if (playbackState === 'playing') {
      if (isYouTube) {
        suppressYtEventsUntilRef.current = performance.now() + 450;
        ytPlayerRef.current?.pauseVideo();
      } else if (!isLiveWebRtcFeed) {
        suppressVideoEventsUntilRef.current = performance.now() + 450;
        mediaVideoRef.current?.pause();
      }
      onPause?.(pos);
    } else {
      if (isYouTube) {
        suppressYtEventsUntilRef.current = performance.now() + 450;
        ytPlayerRef.current?.playVideo();
      } else if (mediaVideoRef.current && !isLiveWebRtcFeed) {
        void safePlayVideoElement(mediaVideoRef.current, false);
      }
      onPlay?.(pos);
    }
  };

  const commitSeek = (targetSec: number) => {
    if (!canControl || isLiveWebRtcFeed || mediaDuration <= 0) return;
    onUserGesture?.();
    const clamped = Math.max(0, Math.min(mediaDuration, targetSec));
    setMediaCurrentTime(clamped);

    if (isYouTube && ytPlayerRef.current) {
      suppressYtEventsUntilRef.current = performance.now() + 500;
      ytPlayerRef.current.seekTo(clamped, true);
    } else if (mediaVideoRef.current) {
      suppressVideoEventsUntilRef.current = performance.now() + 500;
      mediaVideoRef.current.currentTime = clamped;
    }
    onSeek?.(clamped);
  };

  const handleToggleMute = () => {
    onUserGesture?.();
    if (effectiveMovieVolume > 0.01 && !needsTapToUnmute) {
      setMovieVolumeSafe(0);
    } else {
      setNeedsTapToUnmute(false);
      setMovieVolumeSafe(prevNonZeroVolRef.current || 0.85);
    }
  };

  const handleToggleMinimize = () => {
    const next = !isMinimized;
    if (minimized === undefined) setInternalMinimized(next);
    onToggleMinimize?.(next);
  };

  const handleToggleFullscreen = async () => {
    onUserGesture?.();
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        // Ignore
      }
      return;
    }

    const container = containerRef.current;
    if (container?.requestFullscreen) {
      try {
        await container.requestFullscreen();
        return;
      } catch {
        // Fall through to iOS Safari webkitEnterFullscreen
      }
    }

    const wkVideo = mediaVideoRef.current as WebKitVideoElement | null;
    if (wkVideo?.webkitEnterFullscreen) {
      try {
        wkVideo.webkitEnterFullscreen();
      } catch {
        // Ignore
      }
    }
  };

  const handleInlineSubtitleFile = async (file: File | undefined | null) => {
    if (!file) return;
    if (onLoadSubtitleFile) {
      onLoadSubtitleFile(file);
    }
    try {
      const text = await file.text();
      const parsed = parseSubtitleFileText(text, file.name);
      if (parsed.cues.length > 0) {
        setLocalParsedSub(parsed);
        setLocalSubEnabled(true);
        onSubtitleCuesLoaded?.(parsed.track, parsed.cues);
      }
    } catch {
      // Ignore invalid file
    }
  };

  // Pointer scrubbing calculations
  const computeTimeFromPointer = (clientX: number): { pct: number; timeSec: number } => {
    const el = scrubberRef.current;
    if (!el || mediaDuration <= 0) return { pct: 0, timeSec: 0 };
    const rect = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    return { pct, timeSec: pct * mediaDuration };
  };

  const resolvedModeBadge = useMemo(() => {
    if (captureModeLabel) return captureModeLabel;
    if (!source) return null;
    if (usingProxy) return 'Auto CORS Proxy';
    switch (source.type) {
      case 'youtube':
        return 'YouTube Sync';
      case 'hls':
        return 'HLS Sync';
      case 'dual-sync':
        return 'Dual 4K Local Sync';
      case 'screen':
        return 'Screen Share Live';
      case 'url':
        return 'Direct Web Stream Sync';
      case 'local-file':
        return isHostStreaming ? 'Streaming Local Movie' : 'Live P2P Cinema Stream';
      default:
        return 'Watch Party Live';
    }
  }, [captureModeLabel, source, usingProxy, isHostStreaming]);

  const displayedTime =
    isScrubbing && scrubTargetTime !== null ? scrubTargetTime : mediaCurrentTime;
  const progressPct =
    mediaDuration > 0
      ? Math.max(0, Math.min(100, (displayedTime / mediaDuration) * 100))
      : 0;

  // Empty Theater State
  if (!source) {
    return (
      <div
        className={`relative flex aspect-video w-full flex-col items-center justify-center gap-4 overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-[#0c0e18] via-[#090b13] to-[#111226] p-6 text-center shadow-2xl ${className}`}
      >
        <div className="grid h-14 w-14 place-items-center rounded-2xl border border-violet-400/30 bg-violet-500/15 text-violet-200 shadow-inner">
          <Tv className="h-7 w-7" />
        </div>
        <div className="space-y-1 max-w-sm">
          <h3 className="font-display text-base sm:text-lg font-semibold text-white">
            Watch-Together Theater
          </h3>
          <p className="text-xs text-slate-400">
            Pick a movie from your iPad VLC folder, share your desktop screen, or paste a YouTube / HLS link.
          </p>
        </div>
        {onOpenStudio && (
          <SpecularButton
            size="md"
            radius={14}
            tint="#8b5cf6"
            tintOpacity={0.28}
            lineColor="#22d3ee"
            onClick={onOpenStudio}
          >
            <Play className="h-4 w-4 fill-current" />
            Open Stream Studio
          </SpecularButton>
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onMouseMove={wakeControls}
      onTouchStart={wakeControls}
      className={`group relative overflow-hidden border border-white/12 bg-[#07080d] shadow-[0_24px_64px_rgba(0,0,0,0.75)] transition-all duration-300 ${
        isMinimized
          ? 'flex items-center gap-3 rounded-2xl p-2 sm:p-2.5 vesper-glass-strong'
          : isFullscreen
            ? 'flex h-full w-full flex-col justify-center rounded-none bg-black'
            : 'flex flex-col rounded-2xl sm:rounded-3xl'
      } ${className}`}
    >
      {/* Hidden inline subtitle picker */}
      <input
        ref={subtitleFileInputRef}
        type="file"
        accept=".srt,.vtt,text/vtt,application/x-subrip"
        className="sr-only"
        onChange={(e) => handleInlineSubtitleFile(e.target.files?.[0])}
      />

      {/* Top HUD Bar (Expanded Cinema only) */}
      {!isMinimized && (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-b from-black/85 via-black/45 to-transparent px-3.5 py-3 sm:px-5 sm:py-4 transition-opacity duration-250 ${
            controlsVisible || playbackState !== 'playing'
              ? 'opacity-100'
              : 'opacity-0'
          }`}
        >
          <div className="pointer-events-auto flex min-w-0 flex-wrap items-center gap-2">
            {resolvedModeBadge && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/35 bg-[#0b0d16]/80 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 backdrop-blur-md">
                <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-pulse" />
                {resolvedModeBadge}
              </span>
            )}
            <span className="truncate max-w-[200px] sm:max-w-xs text-xs sm:text-sm font-semibold text-white drop-shadow">
              {source.title}
            </span>

            {source.type === 'dual-sync' && peers.length > 0 && (
              <span className="hidden sm:inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/50 px-2 py-0.5 text-[10px] text-slate-200">
                <ShieldCheck className="h-3 w-3 text-emerald-400" />
                {peers.filter((p) => peerReadyMap[p.peerId]).length}/{peers.length} Ready
              </span>
            )}
          </div>

          <div className="pointer-events-auto flex items-center gap-1.5">
            {onOpenStudio && (
              <button
                type="button"
                onClick={onOpenStudio}
                className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-[#0b0d16]/75 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 backdrop-blur-md transition hover:border-violet-400/50 hover:bg-violet-500/25 hover:text-white cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                <span className="hidden sm:inline">Switch</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleMinimize}
              title="Minimize to Mini-Player"
              aria-label="Minimize to Mini-Player"
              className="grid h-8 w-8 place-items-center rounded-full border border-white/15 bg-[#0b0d16]/75 text-slate-200 backdrop-blur-md transition hover:bg-white/15 hover:text-white cursor-pointer"
            >
              <Minimize2 className="h-3.5 w-3.5" />
            </button>
            {onStopStream && (
              <button
                type="button"
                onClick={onStopStream}
                title="Stop Watch Party"
                className="inline-flex items-center gap-1 rounded-full border border-rose-400/35 bg-rose-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200 backdrop-blur-md transition hover:bg-rose-500/35 cursor-pointer"
              >
                <Square className="h-3 w-3 fill-current" />
                <span className="hidden sm:inline">Stop</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Persistent Media Viewport (Never unmounted across Minimize <-> Expand!) */}
      <div
        className={`relative overflow-hidden bg-black ${
          isMinimized
            ? 'h-14 w-24 sm:h-16 sm:w-28 shrink-0 rounded-xl border border-white/10'
            : isFullscreen
              ? 'h-full w-full flex-1'
              : 'aspect-video w-full max-h-[68dvh]'
        }`}
      >
        {/* HTML5 Video Surface (Local File, Screen Share, WebRTC Remote Stream, HLS, Direct URL) */}
        {!isYouTube && !isDualSyncAwaitingGuestFile && (
          <video
            ref={attachVideoElementRef}
            playsInline
            autoPlay={useRemoteStream || useLocalStreamPreview}
            muted={
              useLocalStreamPreview ||
              needsTapToUnmute ||
              (!bridgeOwnsMonitorVolume && effectiveMovieVolume === 0)
            }
            controls={false}
            onClick={() => {
              if (!isMinimized) {
                if (canControl) handleTogglePlayPause();
                else wakeControls();
              }
            }}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              if (Number.isFinite(v.duration) && v.duration > 0) {
                setMediaDuration(v.duration);
              }
              if (
                !isLiveWebRtcFeed &&
                currentTimeSec > 0.5 &&
                Math.abs(v.currentTime - currentTimeSec) > 1.25
              ) {
                try {
                  v.currentTime = currentTimeSec;
                } catch {
                  // Ignore
                }
              }
              if (playbackState === 'playing' && v.paused) {
                void safePlayVideoElement(v, useLocalStreamPreview);
              }
            }}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              if (!isScrubbing) {
                setMediaCurrentTime(v.currentTime);
              }
              const dur = Number.isFinite(v.duration) ? v.duration : mediaDuration;
              if (dur > 0 && dur !== mediaDuration) {
                setMediaDuration(dur);
              }
              if (v.buffered.length > 0 && dur > 0) {
                const end = v.buffered.end(v.buffered.length - 1);
                setBufferedPercent(Math.min(100, (end / dur) * 100));
              }
              onTimeUpdate?.(v.currentTime, dur || 0);
            }}
            onWaiting={() => setIsBuffering(true)}
            onPlaying={() => {
              setIsBuffering(false);
              setPlayerError(null);
            }}
            onPlay={(e) => {
              if (
                performance.now() >= suppressVideoEventsUntilRef.current &&
                canControl &&
                !isLiveWebRtcFeed &&
                playbackState !== 'playing'
              ) {
                onPlay?.(e.currentTarget.currentTime);
              }
            }}
            onPause={(e) => {
              const v = e.currentTarget;
              if (
                performance.now() >= suppressVideoEventsUntilRef.current &&
                canControl &&
                !isLiveWebRtcFeed &&
                playbackState === 'playing' &&
                !v.ended
              ) {
                onPause?.(v.currentTime);
              }
            }}
            onSeeked={(e) => {
              const v = e.currentTarget;
              if (
                performance.now() >= suppressVideoEventsUntilRef.current &&
                canControl &&
                !isLiveWebRtcFeed &&
                !isScrubbing &&
                Math.abs(v.currentTime - currentTimeSec) > 1.25
              ) {
                onSeek?.(v.currentTime);
              }
            }}
            onCanPlay={() => setIsBuffering(false)}
            onEnded={() => {
              if (!isLiveWebRtcFeed) onEnded?.();
            }}
            onError={handleVideoError}
            className={`h-full w-full ${
              isMinimized ? 'object-cover' : 'object-contain'
            }`}
          />
        )}

        {/* Synchronized YouTube IFrame Player */}
        {isYouTube && (
          <div className="relative h-full w-full">
            <div ref={ytHostRef} className="h-full w-full" />
            {/* Transparent pointer guard ensures hover wakes controls & guest lock prevents accidental click-desync */}
            {!isMinimized && (
              <div
                onClick={() => {
                  if (canControl) handleTogglePlayPause();
                  else wakeControls();
                }}
                onMouseMove={wakeControls}
                className="absolute inset-0 z-10 cursor-pointer"
                aria-hidden="true"
              />
            )}
          </div>
        )}

        {/* Dual-File Sync Guest Prompt (when guest hasn't selected their local copy yet) */}
        {isDualSyncAwaitingGuestFile && (
          <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-4 text-center bg-gradient-to-br from-[#0e1120] to-[#080910]">
            <Upload className="h-8 w-8 text-cyan-300" />
            {!isMinimized && (
              <>
                <div className="space-y-1 max-w-md">
                  <p className="text-sm font-semibold text-white">
                    Pick Your Local Copy for Dual-File 4K Sync
                  </p>
                  <p className="text-xs text-slate-300">
                    Your friend started Dual Sync for{' '}
                    <strong className="text-cyan-200">
                      {source.fileName || source.title}
                    </strong>
                    . Select your matching local video to watch together in native quality!
                  </p>
                </div>
                {onOpenStudio && (
                  <button
                    type="button"
                    onClick={onOpenStudio}
                    className="inline-flex items-center gap-2 rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30 cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Choose Local Movie File
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {/* Connecting / Buffering Pill */}
        {isBuffering && !playerError && !isDualSyncAwaitingGuestFile && !isMinimized && (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-black/70 px-3.5 py-1.5 text-xs font-medium text-slate-200 backdrop-blur-md">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-300" />
              <span>Buffering stream...</span>
            </div>
          </div>
        )}

        {/* iPad Safari Tap-to-Unmute / Autoplay Safety Overlay */}
        {needsTapToUnmute && !playerError && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 backdrop-blur-[2px]">
            <button
              type="button"
              onClick={handleTapToUnmute}
              className={`inline-flex items-center gap-2 rounded-full border border-cyan-400/50 bg-[#0b0d16]/90 font-semibold text-white shadow-[0_0_32px_rgba(34,211,238,0.35)] backdrop-blur-xl transition hover:scale-105 hover:border-cyan-300 cursor-pointer ${
                isMinimized ? 'px-2 py-1 text-[10px]' : 'px-5 py-3 text-sm'
              }`}
            >
              <Volume2 className="h-4 w-4 text-cyan-300 animate-pulse" />
              <span>{isMinimized ? 'Unmute' : 'Tap to Unmute Audio'}</span>
            </button>
          </div>
        )}

        {/* Friendly Non-Crashing Error Overlay */}
        {playerError && !isMinimized && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-black/85 p-5 text-center backdrop-blur-sm">
            <AlertCircle className="h-8 w-8 text-amber-400" />
            <p className="max-w-md text-xs sm:text-sm text-slate-200">{playerError}</p>
            <div className="flex flex-wrap justify-center gap-2">
              {rawVideoUrl && isExternalHttpUrl(rawVideoUrl) && !usingProxy && (
                <button
                  type="button"
                  onClick={() => {
                    setPlayerError(null);
                    setUsingProxy(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-3.5 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/30 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry via CORS Proxy
                </button>
              )}
              {onOpenStudio && (
                <button
                  type="button"
                  onClick={onOpenStudio}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/25 px-3.5 py-2 text-xs font-semibold text-white hover:bg-violet-500/35 cursor-pointer"
                >
                  Switch Stream Source
                </button>
              )}
            </div>
          </div>
        )}

        {/* Synced Subtitle Overlay */}
        <SubtitleOverlay
          cues={activeCues}
          currentTimeSec={mediaCurrentTime}
          activeCueText={activeCueText}
          trackMeta={activeTrackMeta}
          enabled={localSubEnabled}
          onToggleEnabled={setLocalSubEnabled}
          size={localSubSize}
          onChangeSize={setLocalSubSize}
          showControls={!isMinimized && (controlsVisible || playbackState !== 'playing')}
          raised={!isMinimized && (controlsVisible || playbackState !== 'playing')}
          compact={isMinimized}
        />
      </div>

      {/* Mini-Player Compact Bar Controls */}
      {isMinimized && (
        <>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-xs sm:text-sm font-semibold text-white">
                {source.title}
              </span>
              {resolvedModeBadge && (
                <span className="hidden md:inline-flex shrink-0 rounded-full border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                  {resolvedModeBadge}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
              <span>
                {isLiveWebRtcFeed
                  ? 'LIVE'
                  : `${formatTimeCode(displayedTime)} / ${formatTimeCode(mediaDuration)}`}
              </span>
              {!isLiveWebRtcFeed && mediaDuration > 0 && (
                <div className="h-1 flex-1 max-w-44 overflow-hidden rounded-full bg-white/10">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-violet-500 to-cyan-400"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={!canControl}
              onClick={handleTogglePlayPause}
              aria-label={playbackState === 'playing' ? 'Pause' : 'Play'}
              className="grid h-8 w-8 place-items-center rounded-full border border-white/15 bg-white/10 text-white transition hover:bg-violet-500/35 disabled:opacity-40 cursor-pointer"
            >
              {playbackState === 'playing' ? (
                <Pause className="h-3.5 w-3.5 fill-current" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
            </button>

            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={effectiveMovieVolume === 0 ? 'Unmute movie' : 'Mute movie'}
              className="grid h-8 w-8 place-items-center rounded-full border border-white/12 bg-white/5 text-slate-200 transition hover:bg-white/15 cursor-pointer"
            >
              {effectiveMovieVolume === 0 || needsTapToUnmute ? (
                <VolumeX className="h-3.5 w-3.5 text-rose-300" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-cyan-300" />
              )}
            </button>

            <button
              type="button"
              onClick={handleToggleMinimize}
              title="Expand to Theater"
              aria-label="Expand to Theater"
              className="grid h-8 w-8 place-items-center rounded-full border border-cyan-400/30 bg-cyan-500/15 text-cyan-200 transition hover:bg-cyan-500/25 cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>

            {onStopStream && (
              <button
                type="button"
                onClick={onStopStream}
                title="Stop Stream"
                aria-label="Stop Stream"
                className="grid h-8 w-8 place-items-center rounded-full border border-rose-400/30 bg-rose-500/15 text-rose-200 transition hover:bg-rose-500/30 cursor-pointer"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            )}
          </div>
        </>
      )}

      {/* Cinema Control Bar (Expanded Mode) */}
      {!isMinimized && (
        <div
          className={`relative z-30 border-t border-white/10 bg-[#0a0c15]/92 px-3 py-2.5 sm:px-4 sm:py-3 backdrop-blur-xl transition-opacity duration-200 ${
            controlsVisible || playbackState !== 'playing'
              ? 'opacity-100'
              : 'opacity-85 hover:opacity-100'
          }`}
        >
          {/* Precision Seek Scrubber with Hover Timestamp */}
          {!isLiveWebRtcFeed ? (
            <div className="mb-2.5 flex items-center gap-2.5">
              <span className="w-11 shrink-0 text-right font-mono text-[11px] tabular-nums text-slate-300">
                {formatTimeCode(displayedTime)}
              </span>

              <div
                ref={scrubberRef}
                role="slider"
                tabIndex={canControl && mediaDuration > 0 ? 0 : -1}
                aria-label="Movie seek timeline"
                aria-valuemin={0}
                aria-valuemax={Math.round(mediaDuration)}
                aria-valuenow={Math.round(displayedTime)}
                aria-disabled={!canControl || mediaDuration <= 0}
                onPointerMove={(e) => {
                  if (mediaDuration <= 0) return;
                  const info = computeTimeFromPointer(e.clientX);
                  setHoverScrubInfo(info);
                  if (isScrubbing && canControl) {
                    setScrubTargetTime(info.timeSec);
                  }
                }}
                onPointerLeave={() => {
                  if (!isScrubbing) setHoverScrubInfo(null);
                }}
                onPointerDown={(e) => {
                  if (!canControl || mediaDuration <= 0) return;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const info = computeTimeFromPointer(e.clientX);
                  setIsScrubbing(true);
                  setScrubTargetTime(info.timeSec);
                }}
                onPointerUp={(e) => {
                  if (!isScrubbing) return;
                  e.currentTarget.releasePointerCapture(e.pointerId);
                  const info = computeTimeFromPointer(e.clientX);
                  setIsScrubbing(false);
                  setScrubTargetTime(null);
                  commitSeek(info.timeSec);
                }}
                onPointerCancel={() => {
                  setIsScrubbing(false);
                  setScrubTargetTime(null);
                }}
                onKeyDown={(e) => {
                  if (!canControl || mediaDuration <= 0) return;
                  if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    commitSeek(displayedTime + 5);
                  } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    commitSeek(displayedTime - 5);
                  }
                }}
                className={`group/scrub relative flex h-5 flex-1 items-center touch-none select-none ${
                  canControl && mediaDuration > 0
                    ? 'cursor-pointer'
                    : 'cursor-not-allowed opacity-60'
                }`}
              >
                {/* Hover Timestamp Tooltip */}
                {hoverScrubInfo && mediaDuration > 0 && (
                  <div
                    className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md border border-white/15 bg-[#07080d]/95 px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums text-cyan-200 shadow-lg"
                    style={{ left: `${hoverScrubInfo.pct * 100}%` }}
                  >
                    {formatTimeCode(hoverScrubInfo.timeSec)}
                  </div>
                )}

                <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/15 transition-all group-hover/scrub:h-2">
                  {/* Buffered Bar */}
                  <div
                    className="absolute inset-y-0 left-0 bg-white/20 transition-all duration-300"
                    style={{ width: `${bufferedPercent}%` }}
                  />
                  {/* Active Progress */}
                  <div
                    className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-violet-500 via-fuchsia-400 to-cyan-400"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>

                {/* Scrubber Thumb */}
                {mediaDuration > 0 && (
                  <span
                    className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full border border-white/60 bg-white shadow-[0_0_12px_rgba(34,211,238,0.65)] transition-transform group-hover/scrub:scale-125"
                    style={{ left: `${progressPct}%` }}
                  />
                )}
              </div>

              <span className="w-11 shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                {mediaDuration > 0 ? formatTimeCode(mediaDuration) : '--:--'}
              </span>
            </div>
          ) : (
            <div className="mb-2 flex items-center justify-between text-[11px] text-slate-300">
              <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-cyan-300">
                <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
                LIVE P2P STREAM
              </span>
              <ShinyText
                text={isHostStreaming ? 'Broadcasting to room' : 'Synced live from host'}
                color="#94a3b8"
                shineColor="#e2e8f0"
                speed={3.5}
                className="text-[11px]"
              />
            </div>
          )}

          {/* Control Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Left Group: Play/Pause, Speed, Party Lock */}
            <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <button
                type="button"
                disabled={!canControl}
                onClick={handleTogglePlayPause}
                title={
                  canControl
                    ? playbackState === 'playing'
                      ? 'Pause'
                      : 'Play'
                    : 'Host Only control is enabled'
                }
                aria-label={playbackState === 'playing' ? 'Pause' : 'Play'}
                className="grid h-9 w-9 place-items-center rounded-xl border border-violet-400/35 bg-violet-500/25 text-white transition hover:bg-violet-500/40 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
              >
                {playbackState === 'playing' ? (
                  <Pause className="h-4 w-4 fill-current" />
                ) : (
                  <Play className="h-4 w-4 fill-current" />
                )}
              </button>

              {/* Playback Speed Pills */}
              {!isLiveWebRtcFeed && (
                <div
                  className="inline-flex items-center rounded-xl border border-white/10 bg-white/[0.04] p-0.5"
                  role="group"
                  aria-label="Playback speed"
                >
                  {PLAYBACK_RATES.map((rate) => {
                    const active = Math.abs(playbackRate - rate) < 0.01;
                    return (
                      <button
                        key={rate}
                        type="button"
                        disabled={!canControl}
                        onClick={() => {
                          onUserGesture?.();
                          onRateChange?.(rate);
                        }}
                        className={`rounded-lg px-2 py-1 text-[11px] font-semibold tabular-nums transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 ${
                          active
                            ? 'bg-violet-500/35 text-white border border-violet-400/40'
                            : 'text-slate-400 hover:text-slate-100'
                        }`}
                      >
                        {rate}x
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Party Control Lock */}
              <button
                type="button"
                disabled={!isHost}
                onClick={() => onToggleHostOnlyControl?.(!hostOnlyControl)}
                title={
                  isHost
                    ? 'Toggle whether guests can pause or seek'
                    : hostOnlyControl
                      ? 'Only host can control playback'
                      : 'Anyone in room can control playback'
                }
                className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                  hostOnlyControl
                    ? 'border-amber-400/30 bg-amber-500/12 text-amber-200'
                    : 'border-emerald-400/30 bg-emerald-500/12 text-emerald-200'
                } ${isHost ? 'cursor-pointer hover:brightness-110' : 'cursor-default opacity-85'}`}
              >
                {hostOnlyControl ? (
                  <>
                    <Lock className="h-3.5 w-3.5" />
                    <span>Host Only</span>
                  </>
                ) : (
                  <>
                    <Unlock className="h-3.5 w-3.5" />
                    <span>Anyone Controls</span>
                  </>
                )}
              </button>
            </div>

            {/* Right Group: Movie Volume, Friend VC Volume, Subtitles, Minimize, Fullscreen */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Movie Volume ElasticSlider */}
              <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1">
                <button
                  type="button"
                  onClick={handleToggleMute}
                  title={effectiveMovieVolume === 0 ? 'Unmute Movie' : 'Mute Movie'}
                  aria-label="Toggle movie mute"
                  className="text-slate-200 hover:text-cyan-300 cursor-pointer"
                >
                  {effectiveMovieVolume === 0 || needsTapToUnmute ? (
                    <VolumeX className="h-4 w-4 text-rose-300" />
                  ) : (
                    <Volume2 className="h-4 w-4 text-violet-300" />
                  )}
                </button>
                <span className="hidden xl:inline text-[10px] font-medium text-slate-400">
                  Movie
                </span>
                <ElasticSlider
                  value={Math.round(effectiveMovieVolume * 100)}
                  startingValue={0}
                  maxValue={100}
                  stepSize={1}
                  isStepped
                  valuePosition="none"
                  leftIcon={null}
                  rightIcon={null}
                  thumb
                  thickness={4}
                  activeThickness={7}
                  trackColor="rgba(255,255,255,0.2)"
                  rangeColor="#8b5cf6"
                  thumbColor="#f4f5fb"
                  ariaLabel="Movie volume"
                  className="!w-16 sm:!w-20"
                  onChange={(val) => {
                    onUserGesture?.();
                    setNeedsTapToUnmute(false);
                    setMovieVolumeSafe(val / 100);
                  }}
                />
              </div>

              {/* Friend VC Volume Quick Slider (shown only if VC active or friendVcVolume passed) */}
              {(vcActive || friendVcVolume !== undefined) && (
                <div className="hidden sm:flex items-center gap-1.5 rounded-xl border border-cyan-400/25 bg-cyan-500/[0.08] px-2.5 py-1">
                  <Headphones className="h-3.5 w-3.5 text-cyan-300 shrink-0" />
                  <span className="hidden lg:inline text-[10px] font-medium text-cyan-200">
                    Friend VC
                  </span>
                  <ElasticSlider
                    value={Math.round((friendVcVolume ?? 1) * 100)}
                    startingValue={0}
                    maxValue={100}
                    stepSize={1}
                    isStepped
                    valuePosition="none"
                    leftIcon={null}
                    rightIcon={null}
                    thumb
                    thickness={4}
                    activeThickness={7}
                    trackColor="rgba(255,255,255,0.2)"
                    rangeColor="#22d3ee"
                    thumbColor="#f4f5fb"
                    ariaLabel="Friend voice chat volume"
                    className="!w-16 sm:!w-20"
                    onChange={(val) => onFriendVcVolumeChange?.(val / 100)}
                  />
                </div>
              )}

              {/* Compact Mobile Audio Mixer Trigger when VC is active */}
              {(vcActive || friendVcVolume !== undefined) && (
                <button
                  type="button"
                  onClick={() => setShowMobileMixer((v) => !v)}
                  className="sm:hidden grid h-8 w-8 place-items-center rounded-xl border border-cyan-400/30 bg-cyan-500/15 text-cyan-200 cursor-pointer"
                  title="Friend VC Audio Mixer"
                  aria-label="Friend VC Audio Mixer"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                </button>
              )}

              {/* Subtitle Quick Button (toggles CC or opens .srt/.vtt picker) */}
              {!isYouTube && (
                <button
                  type="button"
                  onClick={() => {
                    if (activeCues.length > 0 || activeCueText) {
                      setLocalSubEnabled((prev) => !prev);
                    } else {
                      subtitleFileInputRef.current?.click();
                    }
                  }}
                  title={
                    activeCues.length > 0
                      ? localSubEnabled
                        ? 'Hide subtitles'
                        : 'Show subtitles'
                      : 'Load .srt / .vtt subtitles'
                  }
                  className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition cursor-pointer ${
                    activeCues.length > 0 && localSubEnabled
                      ? 'border-cyan-400/35 bg-cyan-500/18 text-cyan-200'
                      : 'border-white/12 bg-white/5 text-slate-300 hover:bg-white/10'
                  }`}
                >
                  {activeCues.length > 0 && !localSubEnabled ? (
                    <CaptionsOff className="h-3.5 w-3.5" />
                  ) : (
                    <Captions className="h-3.5 w-3.5" />
                  )}
                  <span className="hidden md:inline">
                    {activeCues.length > 0 ? 'CC' : '+ Sub'}
                  </span>
                </button>
              )}

              {/* Minimize to Mini-Player */}
              <button
                type="button"
                onClick={handleToggleMinimize}
                title="Minimize to Mini-Player"
                aria-label="Minimize to Mini-Player"
                className="grid h-8 w-8 place-items-center rounded-xl border border-white/12 bg-white/5 text-slate-200 transition hover:bg-white/12 hover:text-white cursor-pointer"
              >
                <Minimize2 className="h-3.5 w-3.5" />
              </button>

              {/* Fullscreen (includes iOS Safari webkitEnterFullscreen fallback) */}
              <button
                type="button"
                onClick={handleToggleFullscreen}
                title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                className="grid h-8 w-8 place-items-center rounded-xl border border-white/12 bg-white/5 text-slate-200 transition hover:bg-white/12 hover:text-white cursor-pointer"
              >
                <Expand className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Mobile Friend VC Volume Pop-down */}
          {showMobileMixer && (vcActive || friendVcVolume !== undefined) && (
            <div className="mt-2.5 flex sm:hidden items-center justify-between gap-3 rounded-xl border border-cyan-400/25 bg-cyan-500/10 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-200">
                <Headphones className="h-3.5 w-3.5" />
                Friend VC Volume
              </span>
              <ElasticSlider
                value={Math.round((friendVcVolume ?? 1) * 100)}
                startingValue={0}
                maxValue={100}
                stepSize={1}
                isStepped
                valuePosition="none"
                leftIcon={null}
                rightIcon={null}
                thumb
                thickness={4}
                activeThickness={7}
                trackColor="rgba(255,255,255,0.2)"
                rangeColor="#22d3ee"
                thumbColor="#f4f5fb"
                ariaLabel="Friend voice chat volume"
                className="!w-32"
                onChange={(val) => onFriendVcVolumeChange?.(val / 100)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default TheaterPlayer;
