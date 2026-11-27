import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DATA_CHANNEL_LABELS,
  ROOM_CODE_LENGTH,
  type ChatAckEvent,
  type ChatDeleteEvent,
  type ChatEditEvent,
  type ChatEvent,
  type ChatMessage,
  type ChatReactionEvent,
  type ChatReplyTo,
  type ChatSyncBatchEvent,
  type ChatSyncHelloEvent,
  type DeviceHint,
  type PeerId,
  type PeerState,
  type RoomCode,
  type StreamSource,
  type SubtitleCue,
  type SubtitleTrackMeta,
  type TheaterPlaybackState,
  type TheaterReadyEvent,
  type TheaterSourceEvent,
  type TheaterSubtitleTrackEvent,
  type TheaterSyncEvent,
  type TransferPurpose,
} from '../types/protocol';
import type {
  LocalProfile,
  RemuxResult,
  RoomSummary,
  ServerConnectionStatus,
  TheaterPartyState,
  TheaterPolicyControlEvent,
  TransferProgress,
  TransportMode,
  UseVesperRoomReturn,
  VcControllerState,
  VesperToast,
  VideoBridgeResult,
  VoiceRecordingResult,
  WireDataChannelMessage,
} from '../types/vesper';
import {
  applyChatAck,
  applyChatDelete,
  applyChatEdit,
  applyChatReaction,
  clearOutboxItem,
  deleteRoomData,
  exportRoomJson,
  getMediaBlob,
  getMediaBlobUrl,
  getMaxRoomSyncLamport,
  getMessageSyncLamport,
  getOutbox,
  getRecentRooms,
  getRoomMessages,
  importRoomJson,
  loadLocalProfile,
  queueOutbox,
  recordMessageSyncLamport,
  saveLocalProfile,
  saveMediaBlob,
  saveMessage,
  saveMessagesBatch,
  sortChatMessages,
  upsertRoomSummary,
} from '../lib/chatStorage';
import { SignalingClient } from '../lib/signalingClient';
import {
  buildProxyUrl,
  canScreenShare,
  CaptureError,
  classifyVideoUrl,
  createVideoElementBridge,
  findActiveSubtitleCue,
  parseSubtitleFile,
  remuxVideoToMp4,
  startScreenShare,
  unlockSafariAudioContext,
} from '../lib/streamCapture';
import { createVoiceRecorder, VoiceRecorder } from '../lib/voiceRecorder';
import { CompletedTransfer, WebRTCManager } from '../lib/webrtcManager';

function makeId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function detectDeviceHint(): DeviceHint {
  if (typeof navigator === 'undefined') return 'unknown';
  const ua = navigator.userAgent || '';
  if (/iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    return 'ipad';
  }
  if (/Mobi|Android|iPhone/i.test(ua)) {
    return 'mobile';
  }
  return 'desktop';
}

function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function formatMessagePreview(msg: ChatMessage): string {
  if (msg.deletedAt) return 'Message deleted';
  if (msg.kind === 'voice') return 'Voice message';
  if (msg.kind === 'image') return msg.media?.name ? `Photo: ${msg.media.name}` : 'Photo';
  if (msg.kind === 'file') return msg.media?.name ? `File: ${msg.media.name}` : 'File';
  return (msg.text || '').slice(0, 80);
}

function readRoomFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const code = new URLSearchParams(window.location.search).get('room');
  if (!code) return null;
  const normalized = normalizeRoomCode(code);
  return normalized.length >= 4 ? normalized : null;
}

function syncRoomQueryParam(roomCode: string | null): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const url = new URL(window.location.href);
  if (roomCode) {
    url.searchParams.set('room', roomCode);
  } else {
    url.searchParams.delete('room');
  }
  window.history.replaceState(null, '', url.toString());
}

const ACTIVE_ROOM_SESSION_KEY = 'vesper:active-room';

const INITIAL_VC_STATE: VcControllerState = {
  joined: false,
  micMuted: false,
  deafened: false,
  pushToTalk: false,
  pushToTalkActive: false,
  speaking: false,
  localLevel: 0,
  friendVolume: 1,
  peerSpeaking: {},
};

const INITIAL_THEATER_STATE: TheaterPartyState = {
  active: false,
  source: null,
  localPreviewUrl: null,
  localStream: null,
  remoteStream: null,
  playbackState: 'idle',
  currentTimeSec: 0,
  playbackRate: 1,
  hostOnlyControl: false,
  movieVolume: 1,
  subtitles: [],
  activeSubtitleTrack: null,
  activeCueText: '',
  isHostStreaming: false,
  captureModeLabel: null,
  peerReadyMap: {},
};

export function useVesperRoom(): UseVesperRoomReturn {
  const [profile, setProfile] = useState<LocalProfile>(() => loadLocalProfile());
  const [recentRooms, setRecentRooms] = useState<RoomSummary[]>([]);
  const [roomCode, setRoomCode] = useState<RoomCode | null>(null);
  const [roomLocked, setRoomLockedState] = useState(false);
  const [hostPeerId, setHostPeerId] = useState<PeerId | null>(null);
  const [peers, setPeers] = useState<PeerState[]>([]);
  const [serverStatus, setServerStatus] = useState<ServerConnectionStatus>('idle');
  const [transportMode, setTransportMode] = useState<TransportMode>('connecting');
  const [latencyMs, setLatencyMs] = useState<number | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [typingPeers, setTypingPeers] = useState<Record<PeerId, boolean>>({});
  const [transfers, setTransfers] = useState<Record<string, TransferProgress>>({});
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});

  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [recordingDurationMs, setRecordingDurationMs] = useState(0);
  const [recordingWaveform, setRecordingWaveform] = useState<number[]>([]);

  const [vc, setVc] = useState<VcControllerState>(INITIAL_VC_STATE);
  const [peerAudioStreams, setPeerAudioStreams] = useState<Record<PeerId, MediaStream>>({});
  const [theater, setTheater] = useState<TheaterPartyState>(INITIAL_THEATER_STATE);

  const [toasts, setToasts] = useState<VesperToast[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);

  // Refs to avoid stale closures across WebRTC/Signaling callbacks
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const roomCodeRef = useRef(roomCode);
  roomCodeRef.current = roomCode;

  const hostPeerIdRef = useRef(hostPeerId);
  hostPeerIdRef.current = hostPeerId;

  const peersRef = useRef(peers);
  peersRef.current = peers;

  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const vcRef = useRef(vc);
  vcRef.current = vc;

  const theaterRef = useRef(theater);
  theaterRef.current = theater;

  const lamportRef = useRef(0);
  const theaterSeqRef = useRef(0);
  const desiredRoomRef = useRef<{
    mode: 'create' | 'join';
    roomCode?: string;
    label?: string;
    wasConnected?: boolean;
  } | null>(null);
  const syncedPeersRef = useRef<Set<PeerId>>(new Set());
  const typingTimersRef = useRef<Map<PeerId, number>>(new Map());
  const toastTimersRef = useRef<Map<string, number>>(new Map());
  const voiceRecorderRef = useRef<VoiceRecorder | null>(null);
  const screenStopRef = useRef<(() => void) | null>(null);
  const localPreviewUrlRef = useRef<string | null>(null);
  const localVideoElRef = useRef<HTMLVideoElement | null>(null);
  const videoBridgeRef = useRef<VideoBridgeResult | null>(null);
  const bridgedSourceIdRef = useRef<string | null>(null);
  const bridgeReadyCleanupRef = useRef<(() => void) | null>(null);
  const audioElementsRef = useRef<Map<PeerId, HTMLAudioElement>>(new Map());
  const lastExplicitTimeReportRef = useRef(0);
  const pendingRoomActionRef = useRef<{
    resolve: (code: string) => void;
    reject: (err: Error) => void;
    timerId: number;
  } | null>(null);

  const signalingRef = useRef<SignalingClient | null>(null);
  const webrtcRef = useRef<WebRTCManager | null>(null);

  if (!signalingRef.current) {
    signalingRef.current = new SignalingClient();
  }
  if (!webrtcRef.current) {
    webrtcRef.current = new WebRTCManager(signalingRef.current);
  }

  const signaling = signalingRef.current;
  const webrtc = webrtcRef.current;

  const screenShareSupported = useMemo(() => canScreenShare(), []);

  // -------------------------------------------------------------------------
  // Toasts & Helpers
  // -------------------------------------------------------------------------

  const dismissToast = useCallback((id: string) => {
    const t = toastTimersRef.current.get(id);
    if (t !== undefined) {
      window.clearTimeout(t);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<VesperToast, 'id'>): string => {
      const id = makeId('toast');
      setToasts((prev) => [...prev.slice(-4), { ...toast, id }]);
      const timer = window.setTimeout(() => {
        dismissToast(id);
      }, 4500);
      toastTimersRef.current.set(id, timer);
      return id;
    },
    [dismissToast],
  );

  const clearError = useCallback(() => {
    setLastError(null);
  }, []);

  const nextLamport = useCallback((): number => {
    lamportRef.current += 1;
    return lamportRef.current;
  }, []);

  const bumpLamport = useCallback((remoteLamport: number) => {
    if (Number.isFinite(remoteLamport) && remoteLamport > lamportRef.current) {
      lamportRef.current = remoteLamport;
    }
  }, []);

  const refreshRecentRooms = useCallback(async () => {
    const list = await getRecentRooms();
    setRecentRooms(list);
  }, []);

  const resolveMediaUrl = useCallback(
    async (id: string): Promise<string | null> => {
      if (!id) return null;
      const url = await getMediaBlobUrl(id);
      if (url) {
        setMediaUrls((prev) => (prev[id] === url ? prev : { ...prev, [id]: url }));
      }
      return url;
    },
    [],
  );

  const hydrateMessageMediaUrls = useCallback(
    async (msgs: ChatMessage[]) => {
      const updates: Record<string, string> = {};
      for (const m of msgs) {
        if (!m.media) continue;
        const keys = [m.media.transferId, m.id].filter((x): x is string => Boolean(x));
        for (const k of keys) {
          const url = await getMediaBlobUrl(k);
          if (url) {
            updates[k] = url;
          }
        }
      }
      if (Object.keys(updates).length > 0) {
        setMediaUrls((prev) => ({ ...prev, ...updates }));
      }
    },
    [],
  );

  const updateRoomSummaryFromMessages = useCallback(
    async (targetRoomCode: string, msgs: ChatMessage[], unreadDelta = 0) => {
      if (!profileRef.current.saveHistoryLocally) return;
      const last = msgs[msgs.length - 1];
      const existingRooms = await getRecentRooms();
      const existing = existingRooms.find((r) => r.roomCode === targetRoomCode);
      const firstPeerName = peersRef.current[0]?.displayName;
      await upsertRoomSummary({
        roomCode: targetRoomCode,
        label: existing?.label ?? `Room ${targetRoomCode}`,
        lastPeerName: firstPeerName ?? existing?.lastPeerName,
        messageCount: msgs.length,
        lastMessagePreview: last ? formatMessagePreview(last) : existing?.lastMessagePreview,
        unreadCount:
          document.visibilityState === 'visible'
            ? 0
            : (existing?.unreadCount ?? 0) + unreadDelta,
        updatedAt: Date.now(),
      });
      await refreshRecentRooms();
    },
    [refreshRecentRooms],
  );

  // -------------------------------------------------------------------------
  // Chat Sync & Outbox Flushing
  // -------------------------------------------------------------------------

  const sendChatSyncHello = useCallback(
    (targetPeerId?: PeerId) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom) return;
      const knownIds = messagesRef.current.slice(-500).map((m) => m.id);
      const knownLatestLamport = Math.max(
        lamportRef.current,
        getMaxRoomSyncLamport(activeRoom, messagesRef.current),
      );
      const hello: ChatSyncHelloEvent = {
        type: 'chat-sync-hello',
        roomId: activeRoom,
        peerId: profileRef.current.peerId,
        knownLatestLamport,
        knownIds,
      };
      if (targetPeerId) {
        webrtc.sendToPeer(targetPeerId, DATA_CHANNEL_LABELS.CHAT, hello);
      } else {
        webrtc.broadcast(DATA_CHANNEL_LABELS.CHAT, hello);
      }
    },
    [webrtc],
  );

  const flushOutbox = useCallback(
    async (activeRoom: string) => {
      if (!webrtc.hasConnectedPeer()) return;
      const queued = await getOutbox(activeRoom);
      const flushedMsgIds = new Set<string>();

      for (const item of queued) {
        const eventToSend: ChatEvent =
          item.event.type === 'chat-message' && item.event.message.status === 'sending'
            ? {
                ...item.event,
                message: { ...item.event.message, status: 'sent' },
              }
            : item.event;
        const sent = webrtc.broadcast(DATA_CHANNEL_LABELS.CHAT, eventToSend);
        if (!sent) break;

        if (eventToSend.type === 'chat-message') {
          const sentMsg: ChatMessage = {
            ...eventToSend.message,
            status: 'sent',
          };
          flushedMsgIds.add(sentMsg.id);
          if (profileRef.current.saveHistoryLocally) {
            await saveMessage(sentMsg);
          }
          setMessages((prev) =>
            sortChatMessages(
              prev.map((m) =>
                m.id === sentMsg.id && m.status === 'sending' ? sentMsg : m,
              ),
            ),
          );

          // Also transfer binary blob if attached
          const transferId = sentMsg.media?.transferId;
          if (transferId && sentMsg.media) {
            const blob = await getMediaBlob(transferId);
            if (blob) {
              const purpose: TransferPurpose =
                sentMsg.kind === 'voice'
                  ? 'voice-note'
                  : sentMsg.kind === 'image'
                    ? 'chat-image'
                    : 'chat-file';
              webrtc
                .sendFile(blob, {
                  transferId,
                  purpose,
                  fileName: sentMsg.media.name,
                  mimeType: sentMsg.media.mimeType,
                  messageId: sentMsg.id,
                })
                .catch(() => {});
            }
          }
        }

        await clearOutboxItem(item.id);
      }

      // Also flush any in-memory self-authored messages still marked 'sending'
      // (e.g. when local history persistence is disabled or outbox was skipped)
      const selfId = profileRef.current.peerId;
      const pendingInMemory = messagesRef.current.filter(
        (m) =>
          m.roomId === activeRoom &&
          m.senderId === selfId &&
          m.status === 'sending' &&
          !flushedMsgIds.has(m.id),
      );
      for (const pending of pendingInMemory) {
        const sentMsg: ChatMessage = { ...pending, status: 'sent' };
        const sent = webrtc.broadcast(DATA_CHANNEL_LABELS.CHAT, {
          type: 'chat-message',
          message: sentMsg,
        });
        if (!sent) break;

        if (profileRef.current.saveHistoryLocally) {
          await saveMessage(sentMsg);
        }
        setMessages((prev) =>
          sortChatMessages(
            prev.map((m) =>
              m.id === sentMsg.id && m.status === 'sending' ? sentMsg : m,
            ),
          ),
        );

        const transferId = sentMsg.media?.transferId;
        if (transferId && sentMsg.media) {
          const blob = await getMediaBlob(transferId);
          if (blob) {
            const purpose: TransferPurpose =
              sentMsg.kind === 'voice'
                ? 'voice-note'
                : sentMsg.kind === 'image'
                  ? 'chat-image'
                  : 'chat-file';
            webrtc
              .sendFile(blob, {
                transferId,
                purpose,
                fileName: sentMsg.media.name,
                mimeType: sentMsg.media.mimeType,
                messageId: sentMsg.id,
              })
              .catch(() => {});
          }
        }
      }
    },
    [webrtc],
  );

  const dispatchChatEvent = useCallback(
    async (event: ChatEvent, outboxRoomId?: string): Promise<boolean> => {
      const activeRoom = outboxRoomId ?? roomCodeRef.current;
      if (!activeRoom) return false;

      if (webrtc.hasConnectedPeer()) {
        const ok = webrtc.broadcast(DATA_CHANNEL_LABELS.CHAT, event);
        if (ok) return true;
      }

      if (profileRef.current.saveHistoryLocally) {
        await queueOutbox(activeRoom, event);
      }
      return false;
    },
    [webrtc],
  );

  const markRoomAsRead = useCallback(() => {
    const activeRoom = roomCodeRef.current;
    if (!activeRoom) return;
    const selfId = profileRef.current.peerId;
    const unread = messagesRef.current.filter(
      (m) => m.senderId !== selfId && m.status !== 'read',
    );
    if (unread.length === 0) return;

    const unreadIds = new Set(unread.map((m) => m.id));
    setMessages((prev) =>
      prev.map((m) => (unreadIds.has(m.id) ? { ...m, status: 'read' } : m)),
    );

    for (const msg of unread) {
      const ack: ChatAckEvent = {
        type: 'chat-ack',
        messageId: msg.id,
        peerId: selfId,
        status: 'read',
        timestamp: Date.now(),
      };
      if (profileRef.current.saveHistoryLocally) {
        applyChatAck(ack).catch(() => {});
      }
      webrtc.broadcast(DATA_CHANNEL_LABELS.CHAT, ack);
    }

    if (profileRef.current.saveHistoryLocally) {
      upsertRoomSummary({
        roomCode: activeRoom,
        unreadCount: 0,
      })
        .then(() => refreshRecentRooms())
        .catch(() => {});
    }
  }, [refreshRecentRooms, webrtc]);

  // -------------------------------------------------------------------------
  // Incoming P2P DataChannel / Relay Message Handler
  // -------------------------------------------------------------------------

  const handleIncomingPeerMessage = useCallback(
    async (fromPeerId: PeerId, _channel: string, msg: WireDataChannelMessage) => {
      const activeRoom = roomCodeRef.current;
      const selfId = profileRef.current.peerId;

      switch (msg.type) {
        case 'chat-message': {
          const incoming = msg.message;
          if (activeRoom && incoming.roomId !== activeRoom) return;
          bumpLamport(incoming.lamport);
          const ackStatus: 'delivered' | 'read' =
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible' &&
            document.hasFocus()
              ? 'read'
              : 'delivered';
          const storedInput: ChatMessage = {
            ...incoming,
            status: ackStatus,
          };
          const merged = profileRef.current.saveHistoryLocally
            ? await saveMessage(storedInput)
            : storedInput;

          setMessages((prev) => {
            const exists = prev.some((m) => m.id === merged.id);
            const next = exists
              ? prev.map((m) => (m.id === merged.id ? merged : m))
              : [...prev, merged];
            return sortChatMessages(next);
          });

          if (merged.media?.transferId && merged.media.dataUrl) {
            setMediaUrls((prev) => ({
              ...prev,
              [merged.media!.transferId!]: merged.media!.dataUrl!,
            }));
          }

          if (incoming.senderId !== selfId) {
            const ack: ChatAckEvent = {
              type: 'chat-ack',
              messageId: incoming.id,
              peerId: selfId,
              status: ackStatus,
              timestamp: Date.now(),
            };
            webrtc.sendToPeer(fromPeerId, DATA_CHANNEL_LABELS.CHAT, ack);
          }

          if (activeRoom) {
            await updateRoomSummaryFromMessages(
              activeRoom,
              sortChatMessages([
                ...messagesRef.current.filter((m) => m.id !== merged.id),
                merged,
              ]),
              ackStatus === 'read' ? 0 : 1,
            );
          }
          break;
        }

        case 'chat-typing': {
          if (activeRoom && msg.roomId !== activeRoom) return;
          const prevTimer = typingTimersRef.current.get(msg.peerId);
          if (prevTimer !== undefined) {
            window.clearTimeout(prevTimer);
            typingTimersRef.current.delete(msg.peerId);
          }
          setTypingPeers((prev) => ({ ...prev, [msg.peerId]: msg.isTyping }));
          if (msg.isTyping) {
            const timer = window.setTimeout(() => {
              typingTimersRef.current.delete(msg.peerId);
              setTypingPeers((prev) => ({ ...prev, [msg.peerId]: false }));
            }, 3500);
            typingTimersRef.current.set(msg.peerId, timer);
          }
          break;
        }

        case 'chat-ack': {
          const updated = profileRef.current.saveHistoryLocally
            ? await applyChatAck(msg)
            : null;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== msg.messageId) return m;
              if (updated) return updated;
              const rank = { sending: 0, sent: 1, delivered: 2, read: 3 };
              return rank[msg.status] > rank[m.status]
                ? { ...m, status: msg.status }
                : m;
            }),
          );
          break;
        }

        case 'chat-reaction': {
          bumpLamport(msg.lamport);
          if (activeRoom) {
            recordMessageSyncLamport(activeRoom, msg.messageId, msg.lamport);
          }
          if (profileRef.current.saveHistoryLocally) {
            const updated = await applyChatReaction(msg);
            if (updated) {
              setMessages((prev) =>
                prev.map((m) => (m.id === updated.id ? updated : m)),
              );
              break;
            }
          }
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== msg.messageId || m.deletedAt) return m;
              const nextReactions = { ...(m.reactions ?? {}) };
              const list = new Set(nextReactions[msg.emoji] ?? []);
              if (msg.action === 'add') list.add(msg.peerId);
              else list.delete(msg.peerId);
              if (list.size > 0) nextReactions[msg.emoji] = Array.from(list).sort();
              else delete nextReactions[msg.emoji];
              return {
                ...m,
                reactions:
                  Object.keys(nextReactions).length > 0 ? nextReactions : undefined,
              };
            }),
          );
          break;
        }

        case 'chat-edit': {
          bumpLamport(msg.lamport);
          if (activeRoom) {
            recordMessageSyncLamport(activeRoom, msg.messageId, msg.lamport);
          }
          if (profileRef.current.saveHistoryLocally) {
            const updated = await applyChatEdit(msg);
            if (updated) {
              setMessages((prev) =>
                prev.map((m) => (m.id === updated.id ? updated : m)),
              );
              break;
            }
          }
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.messageId && !m.deletedAt
                ? {
                    ...m,
                    text: msg.text,
                    editedAt: Math.max(m.editedAt ?? 0, msg.editedAt),
                  }
                : m,
            ),
          );
          break;
        }

        case 'chat-delete': {
          bumpLamport(msg.lamport);
          if (activeRoom) {
            recordMessageSyncLamport(activeRoom, msg.messageId, msg.lamport);
          }
          if (profileRef.current.saveHistoryLocally) {
            const updated = await applyChatDelete(msg);
            if (updated) {
              setMessages((prev) =>
                prev.map((m) => (m.id === updated.id ? updated : m)),
              );
              break;
            }
          }
          setMessages((prev) =>
            prev.map((m) =>
              m.id === msg.messageId
                ? {
                    ...m,
                    text: undefined,
                    media: undefined,
                    reactions: undefined,
                    deletedAt: Math.max(m.deletedAt ?? 0, msg.deletedAt),
                  }
                : m,
            ),
          );
          break;
        }

        case 'chat-sync-hello': {
          if (!activeRoom || msg.roomId !== activeRoom) return;
          bumpLamport(msg.knownLatestLamport);
          const knownSet = new Set(msg.knownIds);
          const sourceMsgs = profileRef.current.saveHistoryLocally
            ? await getRoomMessages(activeRoom)
            : messagesRef.current;

          const diff = sourceMsgs.filter(
            (m) =>
              !knownSet.has(m.id) ||
              getMessageSyncLamport(m) > msg.knownLatestLamport,
          );

          const promotedIds = new Set<string>();
          const normalizedDiff = diff.map((m) => {
            if (m.senderId === selfId && m.status === 'sending') {
              promotedIds.add(m.id);
              return { ...m, status: 'sent' as const };
            }
            return m;
          });

          let sentAllBatches = true;
          for (let i = 0; i < normalizedDiff.length; i += 40) {
            const slice = normalizedDiff.slice(i, i + 40);
            const batch: ChatSyncBatchEvent = {
              type: 'chat-sync-batch',
              roomId: activeRoom,
              peerId: selfId,
              messages: slice,
            };
            const ok = webrtc.sendToPeer(fromPeerId, DATA_CHANNEL_LABELS.CHAT, batch);
            if (!ok) sentAllBatches = false;
          }

          if (sentAllBatches && promotedIds.size > 0) {
            if (profileRef.current.saveHistoryLocally) {
              await saveMessagesBatch(
                normalizedDiff.filter((m) => promotedIds.has(m.id)),
              );
            }
            setMessages((prev) =>
              prev.map((m) =>
                promotedIds.has(m.id) && m.status === 'sending'
                  ? { ...m, status: 'sent' }
                  : m,
              ),
            );
          }

          // Re-send missing media blobs for newly synced messages
          for (const m of normalizedDiff) {
            const transferId = m.media?.transferId;
            if (!transferId || !m.media || m.deletedAt) continue;
            if (!knownSet.has(m.id)) {
              const blob = await getMediaBlob(transferId);
              if (blob && blob.size <= 10 * 1024 * 1024) {
                const purpose: TransferPurpose =
                  m.kind === 'voice'
                    ? 'voice-note'
                    : m.kind === 'image'
                      ? 'chat-image'
                      : 'chat-file';
                webrtc
                  .sendFile(blob, {
                    transferId,
                    purpose,
                    fileName: m.media.name,
                    mimeType: m.media.mimeType,
                    messageId: m.id,
                    targetPeerId: fromPeerId,
                  })
                  .catch(() => {});
              }
            }
          }
          break;
        }

        case 'chat-sync-batch': {
          if (!activeRoom || msg.roomId !== activeRoom) return;
          for (const m of msg.messages) {
            bumpLamport(m.lamport);
          }
          let finalList: ChatMessage[];
          if (profileRef.current.saveHistoryLocally) {
            await saveMessagesBatch(msg.messages);
            finalList = await getRoomMessages(activeRoom);
          } else {
            const byId = new Map<string, ChatMessage>();
            for (const m of messagesRef.current) byId.set(m.id, m);
            for (const m of msg.messages) byId.set(m.id, m);
            finalList = sortChatMessages(Array.from(byId.values()));
          }
          setMessages(finalList);
          await hydrateMessageMediaUrls(finalList);
          await updateRoomSummaryFromMessages(activeRoom, finalList, 0);

          const ackStatus: 'delivered' | 'read' =
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible' &&
            document.hasFocus()
              ? 'read'
              : 'delivered';
          for (const m of msg.messages) {
            if (m.senderId !== selfId && m.status !== 'read') {
              const ack: ChatAckEvent = {
                type: 'chat-ack',
                messageId: m.id,
                peerId: selfId,
                status: ackStatus,
                timestamp: Date.now(),
              };
              if (profileRef.current.saveHistoryLocally) {
                applyChatAck(ack).catch(() => {});
              }
              webrtc.sendToPeer(fromPeerId, DATA_CHANNEL_LABELS.CHAT, ack);
            }
          }
          break;
        }

        case 'vc:speaking': {
          setVc((prev) => ({
            ...prev,
            peerSpeaking: {
              ...prev.peerSpeaking,
              [msg.peerId]: {
                speaking: msg.speaking,
                level: msg.audioLevel,
              },
            },
          }));
          break;
        }

        case 'vc:state': {
          webrtc.updatePeerMetadata(msg.peerId, { media: msg.media });
          if (msg.callMode === 'none') {
            setVc((prev) => {
              const nextSpeaking = { ...prev.peerSpeaking };
              delete nextSpeaking[msg.peerId];
              return { ...prev, peerSpeaking: nextSpeaking };
            });
          }
          break;
        }

        case 'theater:source': {
          if (msg.seq < theaterSeqRef.current && msg.source !== null) break;
          theaterSeqRef.current = Math.max(theaterSeqRef.current, msg.seq);

          if (!msg.source) {
            if (localPreviewUrlRef.current) {
              URL.revokeObjectURL(localPreviewUrlRef.current);
              localPreviewUrlRef.current = null;
            }
            setTheater((prev) => ({
              ...INITIAL_THEATER_STATE,
              movieVolume: prev.movieVolume,
              hostOnlyControl: prev.hostOnlyControl,
            }));
          } else {
            const src = msg.source;
            const isPeerPreviewableUrl =
              src.type === 'youtube' || src.type === 'hls' || src.type === 'url';
            const modeLabel =
              src.type === 'youtube'
                ? 'YouTube Sync'
                : src.type === 'hls'
                  ? 'HLS Sync'
                  : src.type === 'dual-sync'
                    ? 'Dual-File Sync'
                    : src.type === 'screen'
                      ? 'Screen Share Live'
                      : src.type === 'url'
                        ? 'URL Watch Party'
                        : 'Live P2P Cinema';
            setTheater((prev) => ({
              ...prev,
              active: true,
              source: src,
              localPreviewUrl:
                isPeerPreviewableUrl && src.url ? src.url : null,
              playbackState: 'paused',
              currentTimeSec: 0,
              isHostStreaming: src.hostPeerId === selfId,
              captureModeLabel: modeLabel,
              peerReadyMap: {},
            }));
          }
          break;
        }

        case 'theater:sync': {
          if (msg.seq < theaterSeqRef.current && msg.action === 'heartbeat') break;
          theaterSeqRef.current = Math.max(theaterSeqRef.current, msg.seq);
          const oneWayOffsetSec =
            msg.playbackState === 'playing'
              ? Math.max(0, (Date.now() - msg.sentAt) / 1000) * 0.5
              : 0;
          const syncedTime = Math.max(
            0,
            msg.currentTimeSec + Math.min(oneWayOffsetSec, 1.5),
          );
          setTheater((prev) => {
            const cue = findActiveSubtitleCue(prev.subtitles, syncedTime);
            return {
              ...prev,
              playbackState: msg.playbackState,
              currentTimeSec: syncedTime,
              playbackRate: msg.playbackRate,
              activeCueText: cue?.text ?? '',
            };
          });
          break;
        }

        case 'theater:ready': {
          setTheater((prev) => ({
            ...prev,
            peerReadyMap: {
              ...prev.peerReadyMap,
              [msg.peerId]: msg.ready,
            },
          }));
          break;
        }

        case 'theater:subtitle-track': {
          const cues = msg.cues ?? [];
          setTheater((prev) => {
            const activeCue = findActiveSubtitleCue(cues, prev.currentTimeSec);
            return {
              ...prev,
              activeSubtitleTrack: msg.track,
              subtitles: cues,
              activeCueText: activeCue?.text ?? '',
            };
          });
          break;
        }

        case 'theater:subtitle-cue': {
          setTheater((prev) => ({
            ...prev,
            activeCueText: msg.cue.text,
          }));
          break;
        }

        case 'vesper:theater-policy': {
          setTheater((prev) => ({
            ...prev,
            hostOnlyControl: msg.hostOnlyControl,
          }));
          break;
        }
      }
    },
    [
      bumpLamport,
      hydrateMessageMediaUrls,
      updateRoomSummaryFromMessages,
      webrtc,
    ],
  );

  // -------------------------------------------------------------------------
  // Wire WebRTC & Signaling Callbacks
  // -------------------------------------------------------------------------

  useEffect(() => {
    refreshRecentRooms().catch(() => {});
  }, [refreshRecentRooms]);

  useEffect(() => {
    webrtc.setCallbacks({
      onPeersChange: (nextPeers) => {
        setPeers(nextPeers);

        const activeRoom = roomCodeRef.current;
        if (!activeRoom) return;

        const connectedIds = new Set<string>();
        for (const p of nextPeers) {
          if (webrtc.isPeerReadyForMessaging(p.peerId)) {
            connectedIds.add(p.peerId);
            if (!syncedPeersRef.current.has(p.peerId)) {
              syncedPeersRef.current.add(p.peerId);
              sendChatSyncHello(p.peerId);
              flushOutbox(activeRoom).catch(() => {});

              // Send active theater state to newly arrived peer
              const curTheater = theaterRef.current;
              if (curTheater.active && curTheater.source) {
                const srcEvt: TheaterSourceEvent = {
                  type: 'theater:source',
                  source: curTheater.source,
                  updatedAt: Date.now(),
                  seq: theaterSeqRef.current,
                };
                webrtc.sendToPeer(p.peerId, DATA_CHANNEL_LABELS.CONTROL, srcEvt);
                const syncEvt: TheaterSyncEvent = {
                  type: 'theater:sync',
                  action: 'state',
                  playbackState: curTheater.playbackState,
                  currentTimeSec: curTheater.currentTimeSec,
                  playbackRate: curTheater.playbackRate,
                  sentAt: Date.now(),
                  seq: theaterSeqRef.current,
                  controllerPeerId: profileRef.current.peerId,
                };
                webrtc.sendToPeer(p.peerId, DATA_CHANNEL_LABELS.CONTROL, syncEvt);
                if (curTheater.activeSubtitleTrack) {
                  const subEvt: TheaterSubtitleTrackEvent = {
                    type: 'theater:subtitle-track',
                    track: curTheater.activeSubtitleTrack,
                    cues: curTheater.subtitles,
                  };
                  webrtc.sendToPeer(p.peerId, DATA_CHANNEL_LABELS.SUBTITLES, subEvt);
                }
              }
            }
          }
        }

        for (const oldId of Array.from(syncedPeersRef.current)) {
          if (!connectedIds.has(oldId)) {
            syncedPeersRef.current.delete(oldId);
          }
        }
      },
      onTransportChange: (mode, rtt) => {
        setTransportMode(mode);
        setLatencyMs(rtt);
      },
      onMessage: (fromPeerId, channel, message) => {
        handleIncomingPeerMessage(fromPeerId, channel, message).catch(() => {});
      },
      onTransferProgress: (progress) => {
        setTransfers((prev) => {
          if (progress.progress >= 1) {
            const copy = { ...prev };
            delete copy[progress.transferId];
            return copy;
          }
          return { ...prev, [progress.transferId]: progress };
        });
      },
      onTransferComplete: (completed: CompletedTransfer) => {
        setTransfers((prev) => {
          const copy = { ...prev };
          delete copy[completed.transferId];
          return copy;
        });
        saveMediaBlob(completed.transferId, completed.blob)
          .then((url) => {
            setMediaUrls((prev) => ({
              ...prev,
              [completed.transferId]: url,
            }));
          })
          .catch(() => {});
      },
      onPeerVcStream: (peerId, stream) => {
        setPeerAudioStreams((prev) => {
          const copy = { ...prev };
          if (stream) copy[peerId] = stream;
          else delete copy[peerId];
          return copy;
        });
      },
      onRemoteTheaterStream: (stream) => {
        setTheater((prev) => ({
          ...prev,
          remoteStream: stream,
          active: stream ? true : prev.active,
        }));
      },
      onLocalSpeakingChange: (speaking, level) => {
        setVc((prev) => ({
          ...prev,
          speaking,
          localLevel: level,
        }));
      },
    });
  }, [flushOutbox, handleIncomingPeerMessage, sendChatSyncHello, webrtc]);

  useEffect(() => {
    webrtc.ensureAttached();
    const unsubs = [
      signaling.onStatusChange((status) => {
        setServerStatus(status);
      }),
      signaling.onOpen(() => {
        // Automatic room rejoin on WebSocket reconnect (or recreate if server restarted)
        const desired = desiredRoomRef.current;
        if (desired && desired.roomCode) {
          const curProfile = profileRef.current;
          signaling.sendSignal({
            type: desired.wasConnected ? 'room:create' : 'room:join',
            roomCode: desired.roomCode,
            displayName: curProfile.displayName,
            peerId: curProfile.peerId,
            deviceHint: detectDeviceHint(),
          });
        }
      }),
      signaling.onMessage('room:welcome', (welcome) => {
        const selfId = welcome.selfPeerId;
        if (selfId && selfId !== profileRef.current.peerId) {
          const updatedProfile = { ...profileRef.current, peerId: selfId };
          saveLocalProfile(updatedProfile);
          setProfile(updatedProfile);
        }

        setRoomCode(welcome.roomCode);
        setHostPeerId(welcome.hostPeerId);
        setRoomLockedState(welcome.locked);
        desiredRoomRef.current = {
          mode: 'join',
          roomCode: welcome.roomCode,
          label: desiredRoomRef.current?.label,
          wasConnected: true,
        };
        try {
          window.sessionStorage?.setItem(ACTIVE_ROOM_SESSION_KEY, welcome.roomCode);
        } catch {
          // Ignore private browsing restrictions
        }
        syncRoomQueryParam(welcome.roomCode);

        webrtc.configureSession(selfId, welcome.iceServers);
        const filteredPeers = welcome.peers.filter((p) => p.peerId !== selfId);
        webrtc.syncPeers(filteredPeers);

        if (pendingRoomActionRef.current) {
          window.clearTimeout(pendingRoomActionRef.current.timerId);
          pendingRoomActionRef.current.resolve(welcome.roomCode);
          pendingRoomActionRef.current = null;
        }

        // Load saved IndexedDB messages for this room
        (async () => {
          const savedMsgs = await getRoomMessages(welcome.roomCode);
          lamportRef.current = Math.max(
            lamportRef.current,
            getMaxRoomSyncLamport(welcome.roomCode, savedMsgs),
          );
          setMessages(savedMsgs);
          await hydrateMessageMediaUrls(savedMsgs);

          if (profileRef.current.saveHistoryLocally) {
            await upsertRoomSummary({
              roomCode: welcome.roomCode,
              label:
                desiredRoomRef.current?.label ?? `Room ${welcome.roomCode}`,
              lastPeerName: filteredPeers[0]?.displayName,
              messageCount: savedMsgs.length,
              lastMessagePreview: savedMsgs.length
                ? formatMessagePreview(savedMsgs[savedMsgs.length - 1]!)
                : undefined,
              unreadCount: 0,
              updatedAt: Date.now(),
            });
            await refreshRecentRooms();
          }
        })().catch(() => {});
      }),
      signaling.onMessage('room:peer-joined', (ev) => {
        if (ev.peer.peerId === profileRef.current.peerId) return;
        webrtc.addOrUpdatePeer(ev.peer);
        pushToast({
          title: `${ev.peer.displayName} joined`,
          variant: 'info',
        });
        if (roomCodeRef.current && profileRef.current.saveHistoryLocally) {
          upsertRoomSummary({
            roomCode: roomCodeRef.current,
            lastPeerName: ev.peer.displayName,
          })
            .then(() => refreshRecentRooms())
            .catch(() => {});
        }
      }),
      signaling.onMessage('room:peer-left', (ev) => {
        const leaving = peersRef.current.find((p) => p.peerId === ev.peerId);
        syncedPeersRef.current.delete(ev.peerId);
        webrtc.removePeer(ev.peerId);
        if (ev.newHostPeerId) {
          setHostPeerId(ev.newHostPeerId);
        }
        setTypingPeers((prev) => {
          const copy = { ...prev };
          delete copy[ev.peerId];
          return copy;
        });
        setVc((prev) => {
          const copy = { ...prev.peerSpeaking };
          delete copy[ev.peerId];
          return { ...prev, peerSpeaking: copy };
        });
        if (leaving) {
          pushToast({
            title: `${leaving.displayName} left`,
            variant: 'info',
          });
        }
      }),
      signaling.onMessage('room:peer-updated', (ev) => {
        webrtc.updatePeerMetadata(ev.peerId, {
          displayName: ev.displayName,
          media: ev.media,
        });
      }),
      signaling.onMessage('room:locked', (ev) => {
        setRoomLockedState(ev.locked);
        pushToast({
          title: ev.locked ? 'Room locked' : 'Room unlocked',
          variant: 'info',
        });
      }),
      signaling.onClose(() => {
        if (pendingRoomActionRef.current) {
          window.clearTimeout(pendingRoomActionRef.current.timerId);
          pendingRoomActionRef.current.reject(
            new Error('Connection closed while joining room. Please try again.'),
          );
          pendingRoomActionRef.current = null;
          desiredRoomRef.current = null;
        }
      }),
      signaling.onMessage('room:error', (ev) => {
        const errMsg = ev.message || ev.code;
        setLastError(errMsg);
        if (pendingRoomActionRef.current) {
          window.clearTimeout(pendingRoomActionRef.current.timerId);
          pendingRoomActionRef.current.reject(new Error(errMsg));
          pendingRoomActionRef.current = null;
          desiredRoomRef.current = null;
        }
        pushToast({
          title: 'Room notice',
          description: errMsg,
          variant: 'error',
        });
      }),
    ];

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [
    hydrateMessageMediaUrls,
    pushToast,
    refreshRecentRooms,
    signaling,
    webrtc,
  ]);

  // -------------------------------------------------------------------------
  // Manage Remote VC <audio> Elements Independently from Movie Audio
  // -------------------------------------------------------------------------

  useEffect(() => {
    const map = audioElementsRef.current;
    const currentIds = new Set(Object.keys(peerAudioStreams));

    for (const [peerId, audioEl] of map.entries()) {
      if (!currentIds.has(peerId)) {
        audioEl.pause();
        audioEl.srcObject = null;
        audioEl.remove();
        map.delete(peerId);
      }
    }

    for (const [peerId, stream] of Object.entries(peerAudioStreams)) {
      let audioEl = map.get(peerId);
      if (!audioEl) {
        audioEl = document.createElement('audio');
        audioEl.autoplay = true;
        audioEl.setAttribute('playsinline', 'true');
        audioEl.style.display = 'none';
        document.body.appendChild(audioEl);
        map.set(peerId, audioEl);
      }
      if (audioEl.srcObject !== stream) {
        audioEl.srcObject = stream;
      }
      audioEl.muted = vc.deafened;
      audioEl.volume = vc.deafened ? 0 : Math.max(0, Math.min(1, vc.friendVolume));
      audioEl.play().catch(() => {});
    }
  }, [peerAudioStreams, vc.deafened, vc.friendVolume]);

  // -------------------------------------------------------------------------
  // Document Visibility -> Read Receipts + URL ?room= Auto-Join
  // -------------------------------------------------------------------------

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        markRoomAsRead();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [markRoomAsRead]);

  // -------------------------------------------------------------------------
  // Theater Playback Clock Ticker (Subtitle Cue Sync & Host Heartbeat)
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (!theater.active || theater.playbackState !== 'playing') return;

    const ticker = window.setInterval(() => {
      const cur = theaterRef.current;
      if (!cur.active || cur.playbackState !== 'playing') return;
      const now = performance.now();
      // If host <video> recently called reportTheaterTime, skip synthetic advance
      if (now - lastExplicitTimeReportRef.current < 320) return;

      const nextTime = cur.currentTimeSec + 0.25 * cur.playbackRate;
      const cue = findActiveSubtitleCue(cur.subtitles, nextTime);
      setTheater((prev) => ({
        ...prev,
        currentTimeSec: nextTime,
        activeCueText: cue?.text ?? '',
      }));
    }, 250);

    let heartbeat: number | null = null;
    const isController =
      theater.isHostStreaming ||
      theater.source?.type === 'youtube' ||
      theater.source?.type === 'dual-sync' ||
      theater.source?.type === 'hls' ||
      theater.source?.type === 'url';

    const isHeartbeatAuthority =
      theater.isHostStreaming ||
      hostPeerIdRef.current === profileRef.current.peerId;

    if (isController && isHeartbeatAuthority) {
      heartbeat = window.setInterval(() => {
        const cur = theaterRef.current;
        if (!cur.active || cur.playbackState !== 'playing') return;
        const syncEvt: TheaterSyncEvent = {
          type: 'theater:sync',
          action: 'heartbeat',
          playbackState: cur.playbackState,
          currentTimeSec: cur.currentTimeSec,
          playbackRate: cur.playbackRate,
          sentAt: Date.now(),
          seq: theaterSeqRef.current,
          controllerPeerId: profileRef.current.peerId,
        };
        webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, syncEvt);
      }, 1500);
    }

    return () => {
      window.clearInterval(ticker);
      if (heartbeat !== null) window.clearInterval(heartbeat);
    };
  }, [
    theater.active,
    theater.hostOnlyControl,
    theater.isHostStreaming,
    theater.playbackState,
    theater.source?.type,
    webrtc,
  ]);

  // -------------------------------------------------------------------------
  // Profile & Room Actions
  // -------------------------------------------------------------------------

  const updateProfile = useCallback(
    (patch: Partial<LocalProfile>) => {
      setProfile((prev) => {
        const next = { ...prev, ...patch };
        saveLocalProfile(next);
        if (roomCodeRef.current && patch.displayName && patch.displayName !== prev.displayName) {
          signaling.sendSignal({
            type: 'peer:update',
            displayName: next.displayName,
          });
        }
        return next;
      });
    },
    [signaling],
  );

  const toggleSaveHistoryLocally = useCallback(
    (enabled: boolean) => {
      updateProfile({ saveHistoryLocally: enabled });
    },
    [updateProfile],
  );

  const deleteRecentRoom = useCallback(
    async (targetCode: string) => {
      await deleteRoomData(targetCode);
      await refreshRecentRooms();
    },
    [refreshRecentRooms],
  );

  const createRoom = useCallback(
    async (options?: { roomCode?: string; label?: string }): Promise<RoomCode> => {
      setLastError(null);
      const explicitCode = options?.roomCode
        ? normalizeRoomCode(options.roomCode)
        : undefined;

      await signaling.connect();
      const curProfile = profileRef.current;

      desiredRoomRef.current = {
        mode: 'create',
        roomCode: explicitCode,
        label: options?.label,
      };

      return new Promise<RoomCode>((resolve, reject) => {
        if (pendingRoomActionRef.current) {
          window.clearTimeout(pendingRoomActionRef.current.timerId);
          pendingRoomActionRef.current.reject(new Error('Superseded by new room request.'));
        }
        const timerId = window.setTimeout(() => {
          if (pendingRoomActionRef.current?.timerId === timerId) {
            pendingRoomActionRef.current = null;
            desiredRoomRef.current = null;
            reject(new Error('Timed out waiting for signaling server. Please retry.'));
          }
        }, 20_000);
        pendingRoomActionRef.current = { resolve, reject, timerId };
        const sent = signaling.sendSignal({
          type: 'room:create',
          displayName: curProfile.displayName,
          peerId: curProfile.peerId,
          roomCode: explicitCode,
          deviceHint: detectDeviceHint(),
        });
        if (!sent) {
          window.clearTimeout(timerId);
          pendingRoomActionRef.current = null;
          desiredRoomRef.current = null;
          reject(new Error('Unable to reach signaling server.'));
        }
      });
    },
    [signaling],
  );

  const joinRoom = useCallback(
    async (rawCode: string): Promise<void> => {
      setLastError(null);
      const normalized = normalizeRoomCode(rawCode);
      if (normalized.length < 4 || normalized.length > 12) {
        const msg = `Please enter a valid ${ROOM_CODE_LENGTH}-character room code.`;
        setLastError(msg);
        throw new Error(msg);
      }

      await signaling.connect();
      const curProfile = profileRef.current;

      desiredRoomRef.current = {
        mode: 'join',
        roomCode: normalized,
      };

      await new Promise<RoomCode>((resolve, reject) => {
        if (pendingRoomActionRef.current) {
          window.clearTimeout(pendingRoomActionRef.current.timerId);
          pendingRoomActionRef.current.reject(new Error('Superseded by new room request.'));
        }
        const timerId = window.setTimeout(() => {
          if (pendingRoomActionRef.current?.timerId === timerId) {
            pendingRoomActionRef.current = null;
            desiredRoomRef.current = null;
            reject(new Error('Timed out waiting for signaling server. Please retry.'));
          }
        }, 20_000);
        pendingRoomActionRef.current = { resolve, reject, timerId };
        const sent = signaling.sendSignal({
          type: 'room:join',
          roomCode: normalized,
          displayName: curProfile.displayName,
          peerId: curProfile.peerId,
          deviceHint: detectDeviceHint(),
        });
        if (!sent) {
          window.clearTimeout(timerId);
          pendingRoomActionRef.current = null;
          desiredRoomRef.current = null;
          reject(new Error('Unable to reach signaling server.'));
        }
      });
    },
    [signaling],
  );

  const cleanupLocalTheaterCapture = useCallback(
    (clearWebrtcStream: boolean) => {
      if (bridgeReadyCleanupRef.current) {
        bridgeReadyCleanupRef.current();
        bridgeReadyCleanupRef.current = null;
      }
      if (videoBridgeRef.current) {
        videoBridgeRef.current.dispose();
        videoBridgeRef.current = null;
      }
      bridgedSourceIdRef.current = null;
      if (screenStopRef.current) {
        screenStopRef.current();
        screenStopRef.current = null;
      }
      if (localPreviewUrlRef.current) {
        URL.revokeObjectURL(localPreviewUrlRef.current);
        localPreviewUrlRef.current = null;
      }
      if (clearWebrtcStream) {
        webrtc.setTheaterStream(null);
      }
    },
    [webrtc],
  );

  const stopTheater = useCallback(() => {
    cleanupLocalTheaterCapture(true);
    theaterSeqRef.current += 1;
    if (webrtc.hasConnectedPeer()) {
      const evt: TheaterSourceEvent = {
        type: 'theater:source',
        source: null,
        updatedAt: Date.now(),
        seq: theaterSeqRef.current,
      };
      webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, evt);
    }
    setTheater((prev) => ({
      ...INITIAL_THEATER_STATE,
      movieVolume: prev.movieVolume,
    }));
  }, [cleanupLocalTheaterCapture, webrtc]);

  const leaveVc = useCallback(() => {
    webrtc.leaveVc();
    setVc((prev) => ({
      ...INITIAL_VC_STATE,
      friendVolume: prev.friendVolume,
    }));
    const media = {
      audioEnabled: false,
      videoEnabled: false,
      screenSharing: theaterRef.current.isHostStreaming,
      speaking: false,
      deafened: false,
    };
    signaling.sendSignal({ type: 'peer:update', media });
    webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, {
      type: 'vc:state',
      peerId: profileRef.current.peerId,
      media,
      callMode: 'none',
      timestamp: Date.now(),
    });
  }, [signaling, webrtc]);

  const leaveRoom = useCallback(() => {
    const active = roomCodeRef.current;
    desiredRoomRef.current = null;
    syncedPeersRef.current.clear();

    if (voiceRecorderRef.current?.isRecording()) {
      voiceRecorderRef.current.cancel();
      setIsRecordingVoice(false);
      setRecordingDurationMs(0);
      setRecordingWaveform([]);
    }

    stopTheater();
    leaveVc();

    if (active) {
      signaling.sendSignal({ type: 'room:leave', roomCode: active });
    }
    webrtc.resetAllPeers();
    signaling.disconnect();
    try {
      window.sessionStorage?.removeItem(ACTIVE_ROOM_SESSION_KEY);
    } catch {
      // Ignore
    }
    syncRoomQueryParam(null);

    setRoomCode(null);
    setHostPeerId(null);
    setRoomLockedState(false);
    setPeers([]);
    setMessages([]);
    setTypingPeers({});
    setTransfers({});
  }, [leaveVc, signaling, stopTheater, webrtc]);

  const setRoomLocked = useCallback(
    (locked: boolean) => {
      signaling.sendSignal({ type: 'room:lock', locked });
    },
    [signaling],
  );

  // Auto-join from ?room=XXXXXX on initial mount (StrictMode-safe with tab-reload recovery)
  useEffect(() => {
    const initialRoom = readRoomFromUrl();
    if (!initialRoom) return;

    let cancelled = false;
    let wasActiveInTab = false;
    try {
      wasActiveInTab =
        window.sessionStorage?.getItem(ACTIVE_ROOM_SESSION_KEY) === initialRoom;
    } catch {
      wasActiveInTab = false;
    }

    const start = async () => {
      try {
        if (wasActiveInTab) {
          await createRoom({ roomCode: initialRoom });
        } else {
          await joinRoom(initialRoom);
        }
      } catch {
        if (cancelled) return;
        try {
          window.sessionStorage?.removeItem(ACTIVE_ROOM_SESSION_KEY);
        } catch {
          // Ignore storage restrictions
        }
        syncRoomQueryParam(null);
      }
    };

    void start();
    return () => {
      cancelled = true;
    };
  }, [createRoom, joinRoom]);

  // -------------------------------------------------------------------------
  // Chat Actions
  // -------------------------------------------------------------------------

  const sendTextMessage = useCallback(
    async (rawText: string, replyTo?: ChatReplyTo) => {
      const text = rawText.trim();
      const activeRoom = roomCodeRef.current;
      if (!text || !activeRoom) return;

      const curProfile = profileRef.current;
      const connected = webrtc.hasConnectedPeer();
      const msg: ChatMessage = {
        id: makeId('msg'),
        roomId: activeRoom,
        senderId: curProfile.peerId,
        senderName: curProfile.displayName,
        createdAt: Date.now(),
        lamport: nextLamport(),
        kind: 'text',
        status: connected ? 'sent' : 'sending',
        text,
        replyTo,
      };

      const persisted = curProfile.saveHistoryLocally ? await saveMessage(msg) : msg;
      const nextList = sortChatMessages([...messagesRef.current, persisted]);
      setMessages(nextList);

      const dispatched = await dispatchChatEvent(
        { type: 'chat-message', message: { ...persisted, status: 'sent' } },
        activeRoom,
      );
      let finalList = nextList;
      if (dispatched && persisted.status !== 'sent') {
        const sentMsg: ChatMessage = { ...persisted, status: 'sent' };
        if (curProfile.saveHistoryLocally) await saveMessage(sentMsg);
        finalList = nextList.map((m) => (m.id === sentMsg.id ? sentMsg : m));
        setMessages((prev) =>
          prev.map((m) =>
            m.id === sentMsg.id && m.status === 'sending' ? sentMsg : m,
          ),
        );
      } else if (!dispatched && persisted.status === 'sent') {
        const queuedMsg: ChatMessage = { ...persisted, status: 'sending' };
        if (curProfile.saveHistoryLocally) await saveMessage(queuedMsg);
        finalList = nextList.map((m) => (m.id === queuedMsg.id ? queuedMsg : m));
        setMessages((prev) =>
          prev.map((m) => (m.id === queuedMsg.id ? queuedMsg : m)),
        );
      }
      await updateRoomSummaryFromMessages(activeRoom, finalList, 0);
    },
    [dispatchChatEvent, nextLamport, updateRoomSummaryFromMessages, webrtc],
  );

  const sendVoiceMessage = useCallback(
    async (recording: VoiceRecordingResult, replyTo?: ChatReplyTo) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom) return;

      const curProfile = profileRef.current;
      const transferId = makeId('voice');
      const ext = recording.mimeType.includes('mp4')
        ? 'm4a'
        : recording.mimeType.includes('wav')
          ? 'wav'
          : 'webm';
      const fileName = `voice-${Date.now()}.${ext}`;

      const blobUrl = await saveMediaBlob(transferId, recording.blob);
      setMediaUrls((prev) => ({ ...prev, [transferId]: blobUrl }));

      const connected = webrtc.hasConnectedPeer();
      const msg: ChatMessage = {
        id: makeId('msg'),
        roomId: activeRoom,
        senderId: curProfile.peerId,
        senderName: curProfile.displayName,
        createdAt: Date.now(),
        lamport: nextLamport(),
        kind: 'voice',
        status: connected ? 'sent' : 'sending',
        replyTo,
        media: {
          name: fileName,
          mimeType: recording.mimeType,
          size: recording.blob.size,
          durationMs: recording.durationMs,
          waveform: recording.waveform,
          dataUrl: recording.blob.size <= 65_536 ? recording.dataUrl : undefined,
          transferId,
        },
      };

      const persisted = curProfile.saveHistoryLocally ? await saveMessage(msg) : msg;
      const nextList = sortChatMessages([...messagesRef.current, persisted]);
      setMessages(nextList);

      const dispatched = await dispatchChatEvent(
        { type: 'chat-message', message: { ...persisted, status: 'sent' } },
        activeRoom,
      );
      let finalList = nextList;
      if (dispatched && persisted.status !== 'sent') {
        const sentMsg: ChatMessage = { ...persisted, status: 'sent' };
        if (curProfile.saveHistoryLocally) await saveMessage(sentMsg);
        finalList = nextList.map((m) => (m.id === sentMsg.id ? sentMsg : m));
        setMessages((prev) =>
          prev.map((m) =>
            m.id === sentMsg.id && m.status === 'sending' ? sentMsg : m,
          ),
        );
      } else if (!dispatched && persisted.status === 'sent') {
        const queuedMsg: ChatMessage = { ...persisted, status: 'sending' };
        if (curProfile.saveHistoryLocally) await saveMessage(queuedMsg);
        finalList = nextList.map((m) => (m.id === queuedMsg.id ? queuedMsg : m));
        setMessages((prev) =>
          prev.map((m) => (m.id === queuedMsg.id ? queuedMsg : m)),
        );
      }

      if (dispatched) {
        await webrtc
          .sendFile(recording.blob, {
            transferId,
            purpose: 'voice-note',
            fileName,
            mimeType: recording.mimeType,
            messageId: persisted.id,
          })
          .catch(() => {});
      }

      await updateRoomSummaryFromMessages(activeRoom, finalList, 0);
    },
    [dispatchChatEvent, nextLamport, updateRoomSummaryFromMessages, webrtc],
  );

  const sendFileMessage = useCallback(
    async (file: File, replyTo?: ChatReplyTo) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom) return;

      const curProfile = profileRef.current;
      const transferId = makeId('file');
      const isImage = file.type.startsWith('image/');
      const kind = isImage ? 'image' : 'file';
      const purpose: TransferPurpose = isImage ? 'chat-image' : 'chat-file';

      const blobUrl = await saveMediaBlob(transferId, file);
      setMediaUrls((prev) => ({ ...prev, [transferId]: blobUrl }));

      const connected = webrtc.hasConnectedPeer();
      const msg: ChatMessage = {
        id: makeId('msg'),
        roomId: activeRoom,
        senderId: curProfile.peerId,
        senderName: curProfile.displayName,
        createdAt: Date.now(),
        lamport: nextLamport(),
        kind,
        status: connected ? 'sent' : 'sending',
        replyTo,
        media: {
          name: file.name,
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
          transferId,
        },
      };

      const persisted = curProfile.saveHistoryLocally ? await saveMessage(msg) : msg;
      const nextList = sortChatMessages([...messagesRef.current, persisted]);
      setMessages(nextList);

      const dispatched = await dispatchChatEvent(
        { type: 'chat-message', message: { ...persisted, status: 'sent' } },
        activeRoom,
      );
      let finalList = nextList;
      if (dispatched && persisted.status !== 'sent') {
        const sentMsg: ChatMessage = { ...persisted, status: 'sent' };
        if (curProfile.saveHistoryLocally) await saveMessage(sentMsg);
        finalList = nextList.map((m) => (m.id === sentMsg.id ? sentMsg : m));
        setMessages((prev) =>
          prev.map((m) =>
            m.id === sentMsg.id && m.status === 'sending' ? sentMsg : m,
          ),
        );
      } else if (!dispatched && persisted.status === 'sent') {
        const queuedMsg: ChatMessage = { ...persisted, status: 'sending' };
        if (curProfile.saveHistoryLocally) await saveMessage(queuedMsg);
        finalList = nextList.map((m) => (m.id === queuedMsg.id ? queuedMsg : m));
        setMessages((prev) =>
          prev.map((m) => (m.id === queuedMsg.id ? queuedMsg : m)),
        );
      }

      if (dispatched) {
        await webrtc
          .sendFile(file, {
            transferId,
            purpose,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            messageId: persisted.id,
          })
          .catch(() => {});
      }

      await updateRoomSummaryFromMessages(activeRoom, finalList, 0);
    },
    [dispatchChatEvent, nextLamport, updateRoomSummaryFromMessages, webrtc],
  );

  const editMessage = useCallback(
    async (messageId: string, newText: string) => {
      const activeRoom = roomCodeRef.current;
      const trimmed = newText.trim();
      if (!activeRoom || !trimmed) return;

      const event: ChatEditEvent = {
        type: 'chat-edit',
        messageId,
        peerId: profileRef.current.peerId,
        text: trimmed,
        editedAt: Date.now(),
        lamport: nextLamport(),
      };
      recordMessageSyncLamport(activeRoom, messageId, event.lamport);

      if (profileRef.current.saveHistoryLocally) {
        const updated = await applyChatEdit(event);
        if (updated) {
          setMessages((prev) =>
            prev.map((m) => (m.id === updated.id ? updated : m)),
          );
        }
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? {
                  ...m,
                  text: trimmed,
                  editedAt: event.editedAt,
                }
              : m,
          ),
        );
      }

      await dispatchChatEvent(event, activeRoom);
    },
    [dispatchChatEvent, nextLamport],
  );

  const deleteMessage = useCallback(
    async (messageId: string, deleteForEveryone = true) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom) return;

      const event: ChatDeleteEvent = {
        type: 'chat-delete',
        messageId,
        peerId: profileRef.current.peerId,
        deletedAt: Date.now(),
        lamport: nextLamport(),
        deleteForEveryone,
      };
      recordMessageSyncLamport(activeRoom, messageId, event.lamport);

      if (profileRef.current.saveHistoryLocally) {
        const updated = await applyChatDelete(event);
        if (updated) {
          setMessages((prev) =>
            prev.map((m) => (m.id === updated.id ? updated : m)),
          );
        }
      } else {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? {
                  ...m,
                  text: undefined,
                  media: undefined,
                  reactions: undefined,
                  deletedAt: event.deletedAt,
                }
              : m,
          ),
        );
      }

      if (deleteForEveryone) {
        await dispatchChatEvent(event, activeRoom);
      }
    },
    [dispatchChatEvent, nextLamport],
  );

  const toggleReaction = useCallback(
    async (messageId: string, emoji: string) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom) return;

      const selfId = profileRef.current.peerId;
      const target = messagesRef.current.find((m) => m.id === messageId);
      if (!target || target.deletedAt) return;

      const existingPeers = target.reactions?.[emoji] ?? [];
      const hasReacted = existingPeers.includes(selfId);

      const event: ChatReactionEvent = {
        type: 'chat-reaction',
        messageId,
        peerId: selfId,
        emoji,
        action: hasReacted ? 'remove' : 'add',
        lamport: nextLamport(),
        timestamp: Date.now(),
      };
      recordMessageSyncLamport(activeRoom, messageId, event.lamport);

      if (profileRef.current.saveHistoryLocally) {
        const updated = await applyChatReaction(event);
        if (updated) {
          setMessages((prev) =>
            prev.map((m) => (m.id === updated.id ? updated : m)),
          );
        }
      } else {
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== messageId) return m;
            const nextReactions = { ...(m.reactions ?? {}) };
            const set = new Set(nextReactions[emoji] ?? []);
            if (event.action === 'add') set.add(selfId);
            else set.delete(selfId);
            if (set.size > 0) nextReactions[emoji] = Array.from(set).sort();
            else delete nextReactions[emoji];
            return {
              ...m,
              reactions:
                Object.keys(nextReactions).length > 0 ? nextReactions : undefined,
            };
          }),
        );
      }

      await dispatchChatEvent(event, activeRoom);
    },
    [dispatchChatEvent, nextLamport],
  );

  const sendTyping = useCallback(
    (isTyping: boolean) => {
      const activeRoom = roomCodeRef.current;
      if (!activeRoom || !webrtc.hasConnectedPeer()) return;
      webrtc.broadcast(DATA_CHANNEL_LABELS.CHAT, {
        type: 'chat-typing',
        roomId: activeRoom,
        peerId: profileRef.current.peerId,
        isTyping,
        timestamp: Date.now(),
      });
    },
    [webrtc],
  );

  const exportChatBackup = useCallback(async (): Promise<string> => {
    const activeRoom = roomCodeRef.current;
    if (!activeRoom) {
      throw new Error('Join a room before exporting chat history.');
    }
    return exportRoomJson(activeRoom);
  }, []);

  const importChatBackup = useCallback(
    async (
      rawJson: string,
    ): Promise<{ roomCode: string; importedMessages: number }> => {
      const res = await importRoomJson(rawJson);
      await refreshRecentRooms();

      if (roomCodeRef.current === res.roomCode) {
        const merged = await getRoomMessages(res.roomCode);
        setMessages(merged);
        await hydrateMessageMediaUrls(merged);
      }
      pushToast({
        title: 'Backup restored',
        description: `Imported ${res.importedMessages} messages into room ${res.roomCode}.`,
        variant: 'success',
      });
      return {
        roomCode: res.roomCode,
        importedMessages: res.importedMessages,
      };
    },
    [hydrateMessageMediaUrls, pushToast, refreshRecentRooms],
  );

  const clearRoomHistory = useCallback(async () => {
    const activeRoom = roomCodeRef.current;
    if (!activeRoom) return;
    await deleteRoomData(activeRoom, { keepRoomSummary: true });
    await upsertRoomSummary({
      roomCode: activeRoom,
      messageCount: 0,
      lastMessagePreview: undefined,
      unreadCount: 0,
    });
    setMessages([]);
    setMediaUrls({});
    await refreshRecentRooms();
  }, [refreshRecentRooms]);

  // -------------------------------------------------------------------------
  // Voice Recording Actions
  // -------------------------------------------------------------------------

  const startVoiceRecording = useCallback(async () => {
    await unlockSafariAudioContext();
    if (!voiceRecorderRef.current) {
      voiceRecorderRef.current = createVoiceRecorder();
    }
    if (voiceRecorderRef.current.isRecording()) return;

    setRecordingDurationMs(0);
    setRecordingWaveform([]);
    await voiceRecorderRef.current.start((prog) => {
      setRecordingDurationMs(prog.durationMs);
      setRecordingWaveform(prog.waveform);
    });
    setIsRecordingVoice(true);
  }, []);

  const stopVoiceRecording = useCallback(
    async (
      sendImmediately = false,
      replyTo?: ChatReplyTo,
    ): Promise<VoiceRecordingResult | null> => {
      const rec = voiceRecorderRef.current;
      if (!rec || !rec.isRecording()) {
        setIsRecordingVoice(false);
        return null;
      }
      const res = await rec.stop();
      setIsRecordingVoice(false);
      setRecordingDurationMs(0);
      setRecordingWaveform([]);

      if (sendImmediately) {
        await sendVoiceMessage(res, replyTo);
      }
      return res;
    },
    [sendVoiceMessage],
  );

  const cancelVoiceRecording = useCallback(() => {
    const rec = voiceRecorderRef.current;
    if (rec && rec.isRecording()) {
      rec.cancel();
    }
    setIsRecordingVoice(false);
    setRecordingDurationMs(0);
    setRecordingWaveform([]);
  }, []);

  // -------------------------------------------------------------------------
  // Audio-Only VC Actions
  // -------------------------------------------------------------------------

  const broadcastVcState = useCallback(
    (nextVc: VcControllerState) => {
      const media = {
        audioEnabled: nextVc.joined && !nextVc.micMuted,
        videoEnabled: false,
        screenSharing: theaterRef.current.isHostStreaming,
        speaking: nextVc.speaking,
        deafened: nextVc.deafened,
      };
      signaling.sendSignal({ type: 'peer:update', media });
      webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, {
        type: 'vc:state',
        peerId: profileRef.current.peerId,
        media,
        callMode: nextVc.joined ? 'audio' : 'none',
        timestamp: Date.now(),
      });
    },
    [signaling, webrtc],
  );

  const joinVc = useCallback(async () => {
    await unlockSafariAudioContext();
    const initialMuted = vcRef.current.pushToTalk;
    await webrtc.joinVc(initialMuted);
    const nextState: VcControllerState = {
      ...vcRef.current,
      joined: true,
      micMuted: initialMuted,
    };
    setVc(nextState);
    broadcastVcState(nextState);
  }, [broadcastVcState, webrtc]);

  const toggleMicMute = useCallback(() => {
    setVc((prev) => {
      const nextMuted = !prev.micMuted;
      webrtc.setMicMuted(nextMuted);
      const next = { ...prev, micMuted: nextMuted };
      broadcastVcState(next);
      return next;
    });
  }, [broadcastVcState, webrtc]);

  const toggleDeafen = useCallback(() => {
    setVc((prev) => {
      const nextDeafened = !prev.deafened;
      const nextMuted = nextDeafened ? true : prev.micMuted;
      webrtc.setMicMuted(nextMuted);
      const next = { ...prev, deafened: nextDeafened, micMuted: nextMuted };
      broadcastVcState(next);
      return next;
    });
  }, [broadcastVcState, webrtc]);

  const setPushToTalk = useCallback(
    (enabled: boolean) => {
      setVc((prev) => {
        const nextMuted = enabled ? true : prev.micMuted;
        if (prev.joined) {
          webrtc.setMicMuted(nextMuted);
        }
        const next = { ...prev, pushToTalk: enabled, micMuted: nextMuted };
        if (prev.joined) broadcastVcState(next);
        return next;
      });
    },
    [broadcastVcState, webrtc],
  );

  const setPushToTalkActive = useCallback(
    (pressed: boolean) => {
      setVc((prev) => {
        if (!prev.pushToTalk || !prev.joined) return prev;
        const nextMuted = !pressed;
        webrtc.setMicMuted(nextMuted);
        const next = { ...prev, micMuted: nextMuted, pushToTalkActive: pressed };
        broadcastVcState(next);
        return next;
      });
    },
    [broadcastVcState, webrtc],
  );

  const setFriendVolume = useCallback((volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    setVc((prev) => ({ ...prev, friendVolume: clamped }));
  }, []);

  // -------------------------------------------------------------------------
  // Theater WatchParty & iPad/VLC Capture Actions
  // -------------------------------------------------------------------------

  const ensureLocalTheaterBridge = useCallback(
    (videoEl: HTMLVideoElement | null) => {
      if (bridgeReadyCleanupRef.current) {
        bridgeReadyCleanupRef.current();
        bridgeReadyCleanupRef.current = null;
      }

      const cur = theaterRef.current;
      if (
        !videoEl ||
        !cur.active ||
        !cur.isHostStreaming ||
        cur.source?.type !== 'local-file'
      ) {
        if (videoBridgeRef.current) {
          videoBridgeRef.current.dispose();
          videoBridgeRef.current = null;
          bridgedSourceIdRef.current = null;
        }
        return;
      }

      const targetSourceId = cur.source.id;
      if (videoBridgeRef.current && bridgedSourceIdRef.current === targetSourceId) {
        return;
      }

      if (videoBridgeRef.current) {
        videoBridgeRef.current.dispose();
        videoBridgeRef.current = null;
        bridgedSourceIdRef.current = null;
      }

      const setupBridge = () => {
        if (localVideoElRef.current !== videoEl) return;
        const latest = theaterRef.current;
        if (
          !latest.active ||
          !latest.isHostStreaming ||
          latest.source?.type !== 'local-file'
        ) {
          return;
        }
        if (
          videoBridgeRef.current &&
          bridgedSourceIdRef.current === latest.source.id
        ) {
          return;
        }
        if (
          latest.localPreviewUrl &&
          videoEl.src !== latest.localPreviewUrl &&
          videoEl.currentSrc !== latest.localPreviewUrl
        ) {
          return;
        }

        try {
          const bridge = createVideoElementBridge(videoEl);
          videoBridgeRef.current = bridge;
          bridgedSourceIdRef.current = latest.source.id;
          bridge.setMonitorVolume(latest.movieVolume);
          webrtc.setTheaterStream(bridge.stream);
          setTheater((prev) => ({
            ...prev,
            captureModeLabel:
              bridge.mode === 'ipad-canvas-audio-bridge'
                ? 'iPad Canvas+Audio Bridge'
                : 'Desktop Native Capture',
          }));
        } catch (err) {
          if (err instanceof CaptureError && err.code === 'CORS_BLOCKED') {
            const origUrl = latest.source.url;
            if (origUrl && !origUrl.startsWith('/api/proxy-stream')) {
              const proxied = buildProxyUrl(origUrl);
              pushToast({
                title: 'Routing stream via CORS proxy',
                description: 'Source blocked direct canvas capture; proxying cleanly.',
                variant: 'info',
              });
              setTheater((prev) => ({
                ...prev,
                localPreviewUrl: proxied,
                source: prev.source ? { ...prev.source, url: proxied } : prev.source,
              }));
            }
          }
        }
      };

      const expectedUrl = cur.localPreviewUrl;
      const srcMatches =
        !expectedUrl ||
        videoEl.src === expectedUrl ||
        videoEl.currentSrc === expectedUrl;

      if (videoEl.readyState >= 1 && srcMatches) {
        setupBridge();
        return;
      }

      const onReady = () => {
        const latestUrl = theaterRef.current.localPreviewUrl;
        if (
          latestUrl &&
          videoEl.src !== latestUrl &&
          videoEl.currentSrc !== latestUrl
        ) {
          return;
        }
        cleanupListeners();
        setupBridge();
      };
      const cleanupListeners = () => {
        videoEl.removeEventListener('loadedmetadata', onReady);
        videoEl.removeEventListener('canplay', onReady);
      };
      videoEl.addEventListener('loadedmetadata', onReady);
      videoEl.addEventListener('canplay', onReady);
      bridgeReadyCleanupRef.current = cleanupListeners;
    },
    [pushToast, webrtc],
  );

  const attachLocalTheaterVideo = useCallback(
    (videoEl: HTMLVideoElement | null) => {
      if (localVideoElRef.current === videoEl) {
        if (videoEl) {
          ensureLocalTheaterBridge(videoEl);
        }
        return;
      }
      localVideoElRef.current = videoEl;
      if (!videoEl) {
        if (bridgeReadyCleanupRef.current) {
          bridgeReadyCleanupRef.current();
          bridgeReadyCleanupRef.current = null;
        }
        if (videoBridgeRef.current) {
          videoBridgeRef.current.dispose();
          videoBridgeRef.current = null;
          bridgedSourceIdRef.current = null;
        }
        return;
      }
      ensureLocalTheaterBridge(videoEl);
    },
    [ensureLocalTheaterBridge],
  );

  // Re-attach local capture bridge when switching local video files without unmounting <video>
  useEffect(() => {
    if (localVideoElRef.current) {
      ensureLocalTheaterBridge(localVideoElRef.current);
    }
  }, [
    ensureLocalTheaterBridge,
    theater.active,
    theater.isHostStreaming,
    theater.localPreviewUrl,
    theater.source?.id,
    theater.source?.type,
  ]);

  const publishTheaterSource = useCallback(
    (
      source: StreamSource,
      localPreviewUrl: string | null,
      captureModeLabel: string,
      playbackState: TheaterPlaybackState,
      subtitleTrack?: SubtitleTrackMeta | null,
      subtitles?: SubtitleCue[],
      localStream: MediaStream | null = null,
    ) => {
      theaterSeqRef.current += 1;
      const nextSubtitles = subtitles ?? theaterRef.current.subtitles;
      const nextTrack =
        subtitleTrack !== undefined
          ? subtitleTrack
          : theaterRef.current.activeSubtitleTrack;

      setTheater((prev) => ({
        ...prev,
        active: true,
        source,
        localPreviewUrl,
        localStream,
        remoteStream: null,
        playbackState,
        currentTimeSec: 0,
        playbackRate: 1,
        isHostStreaming: source.hostPeerId === profileRef.current.peerId,
        captureModeLabel,
        peerReadyMap: {},
        subtitles: nextSubtitles,
        activeSubtitleTrack: nextTrack,
        activeCueText: '',
      }));

      const srcEvt: TheaterSourceEvent = {
        type: 'theater:source',
        source,
        updatedAt: Date.now(),
        seq: theaterSeqRef.current,
      };
      webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, srcEvt);

      const syncEvt: TheaterSyncEvent = {
        type: 'theater:sync',
        action: 'state',
        playbackState,
        currentTimeSec: 0,
        playbackRate: 1,
        sentAt: Date.now(),
        seq: theaterSeqRef.current,
        controllerPeerId: profileRef.current.peerId,
      };
      webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, syncEvt);

      if (nextTrack && nextSubtitles.length > 0) {
        const subEvt: TheaterSubtitleTrackEvent = {
          type: 'theater:subtitle-track',
          track: nextTrack,
          cues: nextSubtitles,
        };
        webrtc.broadcast(DATA_CHANNEL_LABELS.SUBTITLES, subEvt);
      }
    },
    [webrtc],
  );

  const startScreenShareStream = useCallback(
    async (title = 'Screen Share') => {
      await unlockSafariAudioContext();
      cleanupLocalTheaterCapture(false);
      const captured = await startScreenShare();
      screenStopRef.current = captured.stop;

      const vTrack = captured.stream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.onended = () => {
          stopTheater();
        };
      }

      webrtc.setTheaterStream(captured.stream);
      const source: StreamSource = {
        id: makeId('src'),
        type: 'screen',
        title,
        hasAudio: captured.hasAudio,
        hostPeerId: profileRef.current.peerId,
        createdAt: Date.now(),
      };

      publishTheaterSource(
        source,
        null,
        'Screen Share Live',
        'playing',
        undefined,
        undefined,
        captured.stream,
      );
    },
    [cleanupLocalTheaterCapture, publishTheaterSource, stopTheater, webrtc],
  );

  const startLocalFileStream = useCallback(
    async (
      file: File,
      options?: {
        dualSync?: boolean;
        subtitleFile?: File;
        subtitleCues?: SubtitleCue[];
        subtitleTrack?: SubtitleTrackMeta;
      },
    ) => {
      await unlockSafariAudioContext();
      const isDualSync = Boolean(options?.dualSync);
      cleanupLocalTheaterCapture(isDualSync);

      let parsedSub: { track: SubtitleTrackMeta; cues: SubtitleCue[] } | null = null;
      if (options?.subtitleFile) {
        parsedSub = await parseSubtitleFile(options.subtitleFile);
      } else if (options?.subtitleCues && options?.subtitleTrack) {
        parsedSub = {
          track: options.subtitleTrack,
          cues: options.subtitleCues,
        };
      }

      const objectUrl = URL.createObjectURL(file);
      localPreviewUrlRef.current = objectUrl;

      const source: StreamSource = {
        id: makeId('src'),
        type: isDualSync ? 'dual-sync' : 'local-file',
        title: file.name.replace(/\.[^.]+$/, '') || 'Local Movie',
        fileName: file.name,
        fileSizeBytes: file.size,
        mimeType: file.type || 'video/mp4',
        hasAudio: true,
        hostPeerId: profileRef.current.peerId,
        createdAt: Date.now(),
      };

      publishTheaterSource(
        source,
        objectUrl,
        isDualSync ? 'Dual-File Sync' : 'Local VLC / File Stream',
        'paused',
        parsedSub?.track ?? null,
        parsedSub?.cues ?? [],
      );
    },
    [cleanupLocalTheaterCapture, publishTheaterSource],
  );

  const startUrlStream = useCallback(
    async (
      rawUrl: string,
      options?: {
        title?: string;
        useProxy?: boolean;
        subtitleCues?: SubtitleCue[];
        subtitleTrack?: SubtitleTrackMeta;
      },
    ) => {
      await unlockSafariAudioContext();
      const classified = classifyVideoUrl(rawUrl);
      if (classified.kind === 'invalid') {
        const errMsg = 'Please enter a valid HTTP/HTTPS, YouTube, or HLS (.m3u8) URL.';
        setLastError(errMsg);
        throw new Error(errMsg);
      }

      cleanupLocalTheaterCapture(true);

      const useProxy = Boolean(options?.useProxy);
      const playbackUrl =
        useProxy && classified.proxyUrl
          ? classified.proxyUrl
          : classified.normalizedUrl;

      const sourceType =
        classified.kind === 'youtube'
          ? 'youtube'
          : classified.kind === 'hls'
            ? 'hls'
            : 'url';

      const source: StreamSource = {
        id: makeId('src'),
        type: sourceType,
        title:
          options?.title ||
          (sourceType === 'youtube'
            ? 'YouTube Watch Party'
            : sourceType === 'hls'
              ? 'HLS Cinema Stream'
              : 'Web Video Watch Party'),
        url: playbackUrl,
        youtubeVideoId: classified.youtubeVideoId,
        hasAudio: true,
        hostPeerId: profileRef.current.peerId,
        createdAt: Date.now(),
      };

      const label =
        sourceType === 'youtube'
          ? 'YouTube Sync'
          : sourceType === 'hls'
            ? 'HLS Sync'
            : 'URL Watch Party';

      publishTheaterSource(
        source,
        playbackUrl,
        label,
        'paused',
        options?.subtitleTrack ?? null,
        options?.subtitleCues ?? [],
      );
    },
    [cleanupLocalTheaterCapture, publishTheaterSource],
  );

  const remuxVideoFile = useCallback(
    async (file: File, onProgress?: (progress: number) => void): Promise<RemuxResult> => {
      return remuxVideoToMp4(file, onProgress);
    },
    [],
  );

  const sendTheaterFileToFriend = useCallback(
    async (file: File) => {
      await sendFileMessage(file);
    },
    [sendFileMessage],
  );

  const loadSubtitleFile = useCallback(
    async (file: File) => {
      const parsed = await parseSubtitleFile(file);
      setTheater((prev) => {
        const cue = findActiveSubtitleCue(parsed.cues, prev.currentTimeSec);
        return {
          ...prev,
          activeSubtitleTrack: parsed.track,
          subtitles: parsed.cues,
          activeCueText: cue?.text ?? '',
        };
      });

      if (webrtc.hasConnectedPeer()) {
        const subEvt: TheaterSubtitleTrackEvent = {
          type: 'theater:subtitle-track',
          track: parsed.track,
          cues: parsed.cues,
        };
        webrtc.broadcast(DATA_CHANNEL_LABELS.SUBTITLES, subEvt);
      }

      return parsed;
    },
    [webrtc],
  );

  const clearSubtitles = useCallback(() => {
    setTheater((prev) => ({
      ...prev,
      activeSubtitleTrack: null,
      subtitles: [],
      activeCueText: '',
    }));
    if (webrtc.hasConnectedPeer()) {
      webrtc.broadcast(DATA_CHANNEL_LABELS.SUBTITLES, {
        type: 'theater:subtitle-track',
        track: null,
        cues: [],
      });
    }
  }, [webrtc]);

  const canControlTheater = useCallback((): boolean => {
    const cur = theaterRef.current;
    if (!cur.hostOnlyControl) return true;
    const isCurrentHost =
      cur.isHostStreaming || hostPeerIdRef.current === profileRef.current.peerId;
    if (!isCurrentHost) {
      pushToast({
        title: 'Host-only control is active',
        description: 'Only the host can control playback right now.',
        variant: 'warning',
      });
      return false;
    }
    return true;
  }, [pushToast]);

  const sendTheaterSync = useCallback(
    (
      action: TheaterSyncEvent['action'],
      playbackState: TheaterPlaybackState,
      currentTimeSec: number,
      playbackRate: number,
    ) => {
      theaterSeqRef.current += 1;
      const evt: TheaterSyncEvent = {
        type: 'theater:sync',
        action,
        playbackState,
        currentTimeSec,
        playbackRate,
        sentAt: Date.now(),
        seq: theaterSeqRef.current,
        controllerPeerId: profileRef.current.peerId,
      };
      webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, evt);
    },
    [webrtc],
  );

  const theaterPlay = useCallback(
    (timeSec?: number) => {
      if (!canControlTheater()) return;
      const cur = theaterRef.current;
      const nextTime =
        typeof timeSec === 'number' && Number.isFinite(timeSec)
          ? Math.max(0, timeSec)
          : cur.currentTimeSec;
      const cue = findActiveSubtitleCue(cur.subtitles, nextTime);
      setTheater((prev) => ({
        ...prev,
        playbackState: 'playing',
        currentTimeSec: nextTime,
        activeCueText: cue?.text ?? '',
      }));
      sendTheaterSync('play', 'playing', nextTime, cur.playbackRate);
    },
    [canControlTheater, sendTheaterSync],
  );

  const theaterPause = useCallback(
    (timeSec?: number) => {
      if (!canControlTheater()) return;
      const cur = theaterRef.current;
      const nextTime =
        typeof timeSec === 'number' && Number.isFinite(timeSec)
          ? Math.max(0, timeSec)
          : cur.currentTimeSec;
      const cue = findActiveSubtitleCue(cur.subtitles, nextTime);
      setTheater((prev) => ({
        ...prev,
        playbackState: 'paused',
        currentTimeSec: nextTime,
        activeCueText: cue?.text ?? '',
      }));
      sendTheaterSync('pause', 'paused', nextTime, cur.playbackRate);
    },
    [canControlTheater, sendTheaterSync],
  );

  const theaterSeek = useCallback(
    (timeSec: number) => {
      if (!canControlTheater()) return;
      const clamped = Math.max(0, timeSec);
      const cur = theaterRef.current;
      const cue = findActiveSubtitleCue(cur.subtitles, clamped);
      setTheater((prev) => ({
        ...prev,
        currentTimeSec: clamped,
        activeCueText: cue?.text ?? '',
      }));
      sendTheaterSync('seek', cur.playbackState, clamped, cur.playbackRate);
    },
    [canControlTheater, sendTheaterSync],
  );

  const theaterSetRate = useCallback(
    (rate: number) => {
      if (!canControlTheater()) return;
      const clamped = Math.max(0.25, Math.min(4, rate));
      const cur = theaterRef.current;
      setTheater((prev) => ({ ...prev, playbackRate: clamped }));
      sendTheaterSync('rate', cur.playbackState, cur.currentTimeSec, clamped);
    },
    [canControlTheater, sendTheaterSync],
  );

  const theaterSetHostOnlyControl = useCallback(
    (hostOnly: boolean) => {
      setTheater((prev) => ({ ...prev, hostOnlyControl: hostOnly }));
      const evt: TheaterPolicyControlEvent = {
        type: 'vesper:theater-policy',
        hostOnlyControl: hostOnly,
        controllerPeerId: profileRef.current.peerId,
      };
      webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, evt);
    },
    [webrtc],
  );

  const theaterSetMovieVolume = useCallback((volume: number) => {
    const clamped = Math.max(0, Math.min(1, volume));
    setTheater((prev) => ({ ...prev, movieVolume: clamped }));
    if (videoBridgeRef.current) {
      videoBridgeRef.current.setMonitorVolume(clamped);
    }
  }, []);

  const reportTheaterTime = useCallback(
    (timeSec: number, durationSec?: number) => {
      lastExplicitTimeReportRef.current = performance.now();
      const clamped = Math.max(0, timeSec);
      setTheater((prev) => {
        const cue = findActiveSubtitleCue(prev.subtitles, clamped);
        const nextSource =
          durationSec && prev.source && prev.source.durationSec !== durationSec
            ? { ...prev.source, durationSec }
            : prev.source;
        return {
          ...prev,
          source: nextSource,
          currentTimeSec: clamped,
          activeCueText: cue?.text ?? '',
        };
      });
    },
    [],
  );

  const reportDualSyncReady = useCallback(
    (
      ready: boolean,
      fileInfo?: { fileName: string; fileSizeBytes: number; durationSec?: number },
    ) => {
      const src = theaterRef.current.source;
      if (!src) return;
      const selfId = profileRef.current.peerId;
      setTheater((prev) => ({
        ...prev,
        peerReadyMap: {
          ...prev.peerReadyMap,
          [selfId]: ready,
        },
      }));
      const evt: TheaterReadyEvent = {
        type: 'theater:ready',
        peerId: selfId,
        sourceId: src.id,
        ready,
        fileMatched: fileInfo ? fileInfo.fileName === src.fileName : undefined,
        fileName: fileInfo?.fileName,
        fileSizeBytes: fileInfo?.fileSizeBytes,
        durationSec: fileInfo?.durationSec,
      };
      webrtc.broadcast(DATA_CHANNEL_LABELS.CONTROL, evt);
    },
    [webrtc],
  );

  const unlockSafariAudio = useCallback(async () => {
    await unlockSafariAudioContext();
    for (const audioEl of audioElementsRef.current.values()) {
      audioEl.play().catch(() => {});
    }
  }, []);

  // Cleanup everything on unmount
  useEffect(() => {
    const audioMap = audioElementsRef.current;
    const toastTimers = toastTimersRef.current;
    const typingTimers = typingTimersRef.current;

    return () => {
      if (voiceRecorderRef.current?.isRecording()) {
        voiceRecorderRef.current.cancel();
      }
      if (bridgeReadyCleanupRef.current) {
        bridgeReadyCleanupRef.current();
        bridgeReadyCleanupRef.current = null;
      }
      if (videoBridgeRef.current) {
        videoBridgeRef.current.dispose();
        videoBridgeRef.current = null;
      }
      bridgedSourceIdRef.current = null;
      if (screenStopRef.current) {
        screenStopRef.current();
        screenStopRef.current = null;
      }
      if (localPreviewUrlRef.current) {
        URL.revokeObjectURL(localPreviewUrlRef.current);
        localPreviewUrlRef.current = null;
      }
      for (const el of audioMap.values()) {
        el.pause();
        el.srcObject = null;
        el.remove();
      }
      audioMap.clear();
      for (const id of toastTimers.values()) window.clearTimeout(id);
      toastTimers.clear();
      for (const id of typingTimers.values()) window.clearTimeout(id);
      typingTimers.clear();
      if (pendingRoomActionRef.current) {
        window.clearTimeout(pendingRoomActionRef.current.timerId);
        pendingRoomActionRef.current = null;
      }

      webrtc.destroy();
      signaling.disconnect();
    };
  }, [signaling, webrtc]);

  const activeTransfers = useMemo(() => Object.values(transfers), [transfers]);

  const typingPeerNames = useMemo(() => {
    const names: string[] = [];
    for (const [peerId, active] of Object.entries(typingPeers)) {
      if (!active) continue;
      const found = peers.find((p) => p.peerId === peerId);
      names.push(found?.displayName || 'Friend');
    }
    return names;
  }, [peers, typingPeers]);

  const inviteUrl = useMemo(() => {
    if (!roomCode || typeof window === 'undefined') return null;
    const url = new URL(window.location.href);
    url.searchParams.set('room', roomCode);
    return url.toString();
  }, [roomCode]);

  const isHost = useMemo(
    () => Boolean(hostPeerId && hostPeerId === profile.peerId),
    [hostPeerId, profile.peerId],
  );

  return {
    profile,
    updateProfile,
    recentRooms,
    deleteRecentRoom,

    inRoom: Boolean(roomCode),
    roomCode,
    inviteUrl,
    roomLocked,
    hostPeerId,
    isHost,
    peers,
    serverStatus,
    transportMode,
    latencyMs,
    createRoom,
    joinRoom,
    leaveRoom,
    setRoomLocked,

    messages,
    typingPeers,
    typingPeerNames,
    transfers,
    activeTransfers,
    mediaUrls,
    resolveMediaUrl,
    sendTextMessage,
    sendVoiceMessage,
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

    isRecordingVoice,
    recordingDurationMs,
    recordingWaveform,
    startVoiceRecording,
    stopVoiceRecording,
    cancelVoiceRecording,

    vc,
    peerAudioStreams,
    joinVc,
    leaveVc,
    toggleMicMute,
    toggleDeafen,
    setPushToTalk,
    setPushToTalkActive,
    setFriendVolume,

    theater,
    canScreenShare: screenShareSupported,
    attachLocalTheaterVideo,
    startScreenShareStream,
    startLocalFileStream,
    startUrlStream,
    remuxVideoFile,
    sendTheaterFileToFriend,
    loadSubtitleFile,
    clearSubtitles,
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

    toasts,
    pushToast,
    dismissToast,
    lastError,
    clearError,
  };
}
