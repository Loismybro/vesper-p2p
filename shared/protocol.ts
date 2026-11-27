/**
 * Vesper P2P Shared Protocol & Data Contract
 *
 * Pure TypeScript definitions & protocol constants shared identically between:
 * - /shared/protocol.ts (server & reference contract)
 * - /client/src/types/protocol.ts (Vite React client)
 *
 * Design principles:
 * - Zero sign-in / zero login / zero authentication fields anywhere.
 *   Peers identify locally via ephemeral nickname + room code / invite link
 *   (and stable local peerId persisted only in browser storage for reconnects).
 * - Lamport-clocked P2P message synchronization (`chat-sync-hello` / `chat-sync-batch`)
 *   so messages persist accurately across page reloads and reconnects.
 * - Free of DOM-only globals so it compiles in both Node and Browser TS configs.
 */

export const PROTOCOL_VERSION = 1 as const;
export const ROOM_CODE_LENGTH = 6 as const;
export const DEFAULT_MAX_PEERS = 8 as const;
export const CHUNK_SIZE_BYTES = 16_384 as const;
export const CHUNK_BINARY_MAGIC = 0x56535052 as const; // "VSPR"

export const DATA_CHANNEL_LABELS = {
  CHAT: 'vesper-chat',
  CONTROL: 'vesper-control',
  TRANSFER: 'vesper-transfer',
  SUBTITLES: 'vesper-subtitles',
} as const;

export type DataChannelLabel =
  (typeof DATA_CHANNEL_LABELS)[keyof typeof DATA_CHANNEL_LABELS];

export type PeerId = string;
export type RoomCode = string;
export type MessageId = string;
export type TransferId = string;
export type TimestampMs = number;

// ---------------------------------------------------------------------------
// WebRTC & Peer State (Zero Auth — Nickname + Room Code Only)
// ---------------------------------------------------------------------------

export type PeerRole = 'host' | 'guest';

export type DeviceHint = 'desktop' | 'ipad' | 'mobile' | 'unknown';

export type PeerConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'failed';

export type RtcIceConnectionState =
  | 'new'
  | 'checking'
  | 'connected'
  | 'completed'
  | 'failed'
  | 'disconnected'
  | 'closed';

export interface SessionDescriptionPayload {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback';
  sdp?: string;
}

export interface IceCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface PeerMediaState {
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
  speaking: boolean;
  deafened?: boolean;
}

export interface PeerInfo {
  peerId: PeerId;
  displayName: string;
  avatarColor?: string;
  role: PeerRole;
  joinedAt: TimestampMs;
  media: PeerMediaState;
  isInitiator?: boolean;
  deviceHint?: DeviceHint;
}

export interface PeerState extends PeerInfo {
  connectionState: PeerConnectionState;
  iceConnectionState?: RtcIceConnectionState;
  latencyMs?: number;
  dataChannelOpen: boolean;
}

// ---------------------------------------------------------------------------
// WebSocket Room Signaling Messages
// ---------------------------------------------------------------------------

export type SignalErrorCode =
  | 'ROOM_NOT_FOUND'
  | 'ROOM_FULL'
  | 'ROOM_LOCKED'
  | 'INVALID_ROOM_CODE'
  | 'INVALID_MESSAGE'
  | 'PEER_NOT_FOUND'
  | 'HOST_ONLY'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export interface RoomCreateSignal {
  type: 'room:create';
  displayName: string;
  peerId?: PeerId;
  roomCode?: RoomCode;
  maxPeers?: number;
  deviceHint?: DeviceHint;
}

export interface RoomJoinSignal {
  type: 'room:join';
  roomCode: RoomCode;
  displayName: string;
  peerId?: PeerId;
  deviceHint?: DeviceHint;
}

export interface RoomLeaveSignal {
  type: 'room:leave';
  roomCode: RoomCode;
}

export interface RoomPingSignal {
  type: 'room:ping';
  sentAt: TimestampMs;
}

export interface RoomLockSignal {
  type: 'room:lock';
  locked: boolean;
}

export interface PeerUpdateSignal {
  type: 'peer:update';
  media?: Partial<PeerMediaState>;
  displayName?: string;
}

export interface ClientOfferSignal {
  type: 'signal:offer';
  targetPeerId: PeerId;
  sdp: SessionDescriptionPayload;
}

export interface ClientAnswerSignal {
  type: 'signal:answer';
  targetPeerId: PeerId;
  sdp: SessionDescriptionPayload;
}

export interface ClientIceSignal {
  type: 'signal:ice';
  targetPeerId: PeerId;
  candidate: IceCandidatePayload;
}

export type ClientSignalMessage =
  | RoomCreateSignal
  | RoomJoinSignal
  | RoomLeaveSignal
  | RoomPingSignal
  | RoomLockSignal
  | PeerUpdateSignal
  | ClientOfferSignal
  | ClientAnswerSignal
  | ClientIceSignal;

export interface RoomWelcomeSignal {
  type: 'room:welcome';
  protocolVersion: typeof PROTOCOL_VERSION;
  roomCode: RoomCode;
  selfPeerId: PeerId;
  hostPeerId: PeerId;
  peers: PeerInfo[];
  iceServers: IceServerConfig[];
  locked: boolean;
  serverTime: TimestampMs;
}

export interface RoomPeerJoinedSignal {
  type: 'room:peer-joined';
  peer: PeerInfo;
}

export interface RoomPeerLeftSignal {
  type: 'room:peer-left';
  peerId: PeerId;
  reason?: 'left' | 'timeout' | 'closed';
  newHostPeerId?: PeerId;
}

export interface RoomPeerUpdatedSignal {
  type: 'room:peer-updated';
  peerId: PeerId;
  media?: Partial<PeerMediaState>;
  displayName?: string;
}

export interface RoomLockedSignal {
  type: 'room:locked';
  locked: boolean;
  byPeerId: PeerId;
}

export interface RoomPongSignal {
  type: 'room:pong';
  sentAt: TimestampMs;
  serverTime: TimestampMs;
}

export interface RoomErrorSignal {
  type: 'room:error';
  code: SignalErrorCode;
  message: string;
}

export interface ServerOfferSignal {
  type: 'signal:offer';
  fromPeerId: PeerId;
  sdp: SessionDescriptionPayload;
}

export interface ServerAnswerSignal {
  type: 'signal:answer';
  fromPeerId: PeerId;
  sdp: SessionDescriptionPayload;
}

export interface ServerIceSignal {
  type: 'signal:ice';
  fromPeerId: PeerId;
  candidate: IceCandidatePayload;
}

export type ServerSignalMessage =
  | RoomWelcomeSignal
  | RoomPeerJoinedSignal
  | RoomPeerLeftSignal
  | RoomPeerUpdatedSignal
  | RoomLockedSignal
  | RoomPongSignal
  | RoomErrorSignal
  | ServerOfferSignal
  | ServerAnswerSignal
  | ServerIceSignal;

export type SignalMessage = ClientSignalMessage | ServerSignalMessage;

// ---------------------------------------------------------------------------
// P2P Chat Messages & Persistent Lamport Sync Events
// ---------------------------------------------------------------------------

export type ChatMessageKind = 'text' | 'voice' | 'image' | 'file' | 'system';

export type ChatMessageStatus = 'sending' | 'sent' | 'delivered' | 'read';

export interface ChatReplyTo {
  id: string;
  senderName: string;
  preview: string;
}

export interface ChatMediaPayload {
  name: string;
  mimeType: string;
  size: number;
  durationMs?: number;
  waveform?: number[];
  dataUrl?: string;
  transferId?: string;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  createdAt: number;
  lamport: number;
  kind: ChatMessageKind;
  status: ChatMessageStatus;
  text?: string;
  replyTo?: ChatReplyTo;
  reactions?: Record<string, string[]>;
  editedAt?: number;
  deletedAt?: number;
  media?: ChatMediaPayload;
}

export interface ChatMessageEvent {
  type: 'chat-message';
  message: ChatMessage;
}

export interface ChatTypingEvent {
  type: 'chat-typing';
  roomId: string;
  peerId: PeerId;
  isTyping: boolean;
  timestamp: TimestampMs;
}

export interface ChatSyncHelloEvent {
  type: 'chat-sync-hello';
  roomId: string;
  peerId: PeerId;
  knownLatestLamport: number;
  knownIds: string[];
}

export interface ChatSyncBatchEvent {
  type: 'chat-sync-batch';
  roomId: string;
  peerId: PeerId;
  messages: ChatMessage[];
}

export interface ChatAckEvent {
  type: 'chat-ack';
  messageId: string;
  peerId: PeerId;
  status: 'delivered' | 'read';
  timestamp?: TimestampMs;
}

export interface ChatReactionEvent {
  type: 'chat-reaction';
  messageId: string;
  peerId: PeerId;
  emoji: string;
  action: 'add' | 'remove';
  lamport: number;
  timestamp: TimestampMs;
}

export interface ChatEditEvent {
  type: 'chat-edit';
  messageId: string;
  peerId: PeerId;
  text: string;
  editedAt: number;
  lamport: number;
}

export interface ChatDeleteEvent {
  type: 'chat-delete';
  messageId: string;
  peerId: PeerId;
  deletedAt: number;
  lamport: number;
  deleteForEveryone?: boolean;
}

export type ChatEvent =
  | ChatMessageEvent
  | ChatTypingEvent
  | ChatSyncHelloEvent
  | ChatSyncBatchEvent
  | ChatAckEvent
  | ChatReactionEvent
  | ChatEditEvent
  | ChatDeleteEvent;

// ---------------------------------------------------------------------------
// Voice / Video Call (VC) State & Events
// ---------------------------------------------------------------------------

export type CallMode = 'none' | 'audio' | 'video';

export interface VcState {
  active: boolean;
  mode: CallMode;
  startedBy?: PeerId;
  startedAt?: TimestampMs;
  participants: Record<PeerId, PeerMediaState>;
}

export interface VcStateEvent {
  type: 'vc:state';
  peerId: PeerId;
  media: PeerMediaState;
  callMode: CallMode;
  timestamp: TimestampMs;
}

export interface VcSpeakingEvent {
  type: 'vc:speaking';
  peerId: PeerId;
  speaking: boolean;
  audioLevel: number;
}

export interface VcRequestEvent {
  type: 'vc:request';
  peerId: PeerId;
  mode: Exclude<CallMode, 'none'>;
  action: 'invite' | 'accept' | 'decline' | 'hangup';
}

export type VcEvent = VcStateEvent | VcSpeakingEvent | VcRequestEvent;

// ---------------------------------------------------------------------------
// Theater Watch Party Sources, Subtitles & Sync Events
// ---------------------------------------------------------------------------

export type StreamSourceType =
  | 'screen'
  | 'local-file'
  | 'url'
  | 'youtube'
  | 'hls'
  | 'dual-sync';

export interface StreamSource {
  id: string;
  type: StreamSourceType;
  title: string;
  url?: string;
  youtubeVideoId?: string;
  fileName?: string;
  fileSizeBytes?: number;
  mimeType?: string;
  durationSec?: number;
  hasAudio?: boolean;
  transmuxed?: boolean;
  hostPeerId: PeerId;
  createdAt: TimestampMs;
}

export interface SubtitleTrackMeta {
  id: string;
  label: string;
  language: string;
  format: 'vtt' | 'srt';
  cueCount: number;
}

export interface SubtitleCue {
  id: string;
  trackId: string;
  index: number;
  startTimeSec: number;
  endTimeSec: number;
  text: string;
}

export type TheaterPlaybackState =
  | 'idle'
  | 'buffering'
  | 'playing'
  | 'paused'
  | 'ended';

export interface TheaterSyncState {
  active: boolean;
  source: StreamSource | null;
  playbackState: TheaterPlaybackState;
  currentTimeSec: number;
  playbackRate: number;
  mutedByHost?: boolean;
  updatedAt: TimestampMs;
  seq: number;
  controllerPeerId?: PeerId;
  activeSubtitleTrack?: SubtitleTrackMeta | null;
  peerReadyMap?: Record<PeerId, boolean>;
}

export interface TheaterSourceEvent {
  type: 'theater:source';
  source: StreamSource | null;
  updatedAt: TimestampMs;
  seq: number;
}

export interface TheaterSyncEvent {
  type: 'theater:sync';
  action: 'play' | 'pause' | 'seek' | 'rate' | 'heartbeat' | 'state';
  playbackState: TheaterPlaybackState;
  currentTimeSec: number;
  playbackRate: number;
  sentAt: TimestampMs;
  seq: number;
  controllerPeerId: PeerId;
}

export interface TheaterReadyEvent {
  type: 'theater:ready';
  peerId: PeerId;
  sourceId: string;
  ready: boolean;
  fileMatched?: boolean;
  fileName?: string;
  fileSizeBytes?: number;
  durationSec?: number;
}

export interface TheaterSubtitleTrackEvent {
  type: 'theater:subtitle-track';
  track: SubtitleTrackMeta | null;
  cues?: SubtitleCue[];
}

export interface TheaterSubtitleCueEvent {
  type: 'theater:subtitle-cue';
  cue: SubtitleCue;
}

export interface TheaterLatencyPingEvent {
  type: 'theater:latency-ping';
  peerId: PeerId;
  sentAt: TimestampMs;
}

export interface TheaterLatencyPongEvent {
  type: 'theater:latency-pong';
  peerId: PeerId;
  sentAt: TimestampMs;
  receivedAt: TimestampMs;
}

export type TheaterEvent =
  | TheaterSourceEvent
  | TheaterSyncEvent
  | TheaterReadyEvent
  | TheaterSubtitleTrackEvent
  | TheaterSubtitleCueEvent
  | TheaterLatencyPingEvent
  | TheaterLatencyPongEvent;

// ---------------------------------------------------------------------------
// Binary File & Media Chunk Framing
// ---------------------------------------------------------------------------

export type TransferPurpose =
  | 'chat-image'
  | 'chat-file'
  | 'voice-note'
  | 'theater-file'
  | 'subtitle';

export interface ChunkHeader {
  magic?: typeof CHUNK_BINARY_MAGIC | number;
  transferId: TransferId;
  purpose: TransferPurpose;
  chunkIndex: number;
  totalChunks: number;
  byteOffset: number;
  byteLength: number;
  totalBytes: number;
  fileName?: string;
  mimeType: string;
  isLast: boolean;
  checksum?: string;
}

export interface ChunkData {
  header: ChunkHeader;
  payload: ArrayBuffer | Uint8Array;
}

export interface TransferInitEvent {
  type: 'transfer:init';
  transferId: TransferId;
  purpose: TransferPurpose;
  fileName: string;
  mimeType: string;
  totalBytes: number;
  totalChunks: number;
  chunkSize: number;
  sha256?: string;
  messageId?: MessageId;
}

export interface TransferAckEvent {
  type: 'transfer:ack';
  transferId: TransferId;
  receivedChunks: number;
  receivedBytes: number;
  complete: boolean;
}

export interface TransferCancelEvent {
  type: 'transfer:cancel';
  transferId: TransferId;
  reason?: string;
}

export type TransferControlEvent =
  | TransferInitEvent
  | TransferAckEvent
  | TransferCancelEvent;

export type DataChannelMessage =
  | ChatEvent
  | VcEvent
  | TheaterEvent
  | TransferControlEvent;
