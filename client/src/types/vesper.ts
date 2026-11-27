import type {
  ChatEvent,
  ChatMessage,
  ChatReplyTo,
  ClientSignalMessage,
  DataChannelMessage,
  PeerId,
  PeerState,
  RoomCode,
  ServerSignalMessage,
  StreamSource,
  SubtitleCue,
  SubtitleTrackMeta,
  TheaterPlaybackState,
  TransferPurpose,
} from './protocol';

export interface LocalProfile {
  peerId: string;
  displayName: string;
  avatarColor: string;
  saveHistoryLocally: boolean;
  soundEnabled: boolean;
}

export interface RoomSummary {
  roomCode: string;
  label: string;
  lastPeerName?: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  lastMessagePreview?: string;
  unreadCount: number;
}

export type ServerConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'waking'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export type TransportMode =
  | 'p2p-direct'
  | 'turn-relay'
  | 'ws-fallback'
  | 'connecting';

export interface TransferProgress {
  transferId: string;
  fileName: string;
  purpose: TransferPurpose;
  direction: 'send' | 'receive';
  progress: number;
  totalBytes: number;
  transferredBytes: number;
}

export interface VcControllerState {
  joined: boolean;
  micMuted: boolean;
  deafened: boolean;
  pushToTalk: boolean;
  pushToTalkActive?: boolean;
  speaking: boolean;
  localLevel: number;
  friendVolume: number;
  peerSpeaking: Record<string, { speaking: boolean; level: number }>;
}

export interface TheaterPartyState {
  active: boolean;
  source: StreamSource | null;
  localPreviewUrl: string | null;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  playbackState: TheaterPlaybackState;
  currentTimeSec: number;
  playbackRate: number;
  hostOnlyControl: boolean;
  movieVolume: number;
  subtitles: SubtitleCue[];
  activeSubtitleTrack: SubtitleTrackMeta | null;
  activeCueText: string;
  isHostStreaming: boolean;
  captureModeLabel: string | null;
  peerReadyMap: Record<string, boolean>;
}

export interface VesperToast {
  id: string;
  title: string;
  description?: string;
  variant?: 'info' | 'success' | 'warning' | 'error';
}

export interface VoiceRecordingResult {
  blob: Blob;
  mimeType: string;
  durationMs: number;
  waveform: number[];
  dataUrl: string;
}

export interface VoiceRecordingProgress {
  durationMs: number;
  level: number;
  waveform: number[];
}

export interface OutboxItem {
  id: string;
  roomId: string;
  createdAt: number;
  event: ChatEvent;
}

export interface RoomExportMediaEntry {
  mimeType: string;
  base64: string;
}

export interface RoomExportBundle {
  version: 1;
  exportedAt: number;
  room: RoomSummary;
  messages: ChatMessage[];
  media: Record<string, RoomExportMediaEntry>;
}

export interface UrlClassification {
  kind: 'youtube' | 'hls' | 'direct' | 'invalid';
  normalizedUrl: string;
  youtubeVideoId?: string;
  proxyUrl?: string;
}

export interface RemuxResult {
  file: File;
  objectUrl: string;
}

export type VideoBridgeMode = 'native-capture' | 'ipad-canvas-audio-bridge';

export interface VideoBridgeResult {
  stream: MediaStream;
  mode: VideoBridgeMode;
  dispose: () => void;
  setMonitorVolume: (volume: number) => void;
}

export interface ClientRelaySignal {
  type: 'signal:relay';
  targetPeerId?: PeerId;
  envelope: WireDataChannelMessage;
}

export interface ServerRelaySignal {
  type: 'signal:relay';
  fromPeerId: PeerId;
  envelope: WireDataChannelMessage;
}

export type ExtendedClientSignalMessage = ClientSignalMessage | ClientRelaySignal;
export type ExtendedServerSignalMessage = ServerSignalMessage | ServerRelaySignal;

export interface TrackRoleControlEvent {
  type: 'vesper:track-role';
  peerId: PeerId;
  trackId: string;
  streamId: string;
  role: 'vc' | 'theater';
}

export interface TheaterPolicyControlEvent {
  type: 'vesper:theater-policy';
  hostOnlyControl: boolean;
  controllerPeerId: PeerId;
}

export interface RelayChunkControlEvent {
  type: 'vesper:relay-chunk';
  transferId: string;
  purpose: TransferPurpose;
  chunkIndex: number;
  totalChunks: number;
  totalBytes: number;
  fileName: string;
  mimeType: string;
  base64Payload: string;
}

export type InternalControlEnvelope =
  | TrackRoleControlEvent
  | TheaterPolicyControlEvent
  | RelayChunkControlEvent;

export type WireDataChannelMessage = DataChannelMessage | InternalControlEnvelope;

export interface UseVesperRoomReturn {
  // Profile & Recent Rooms (Zero Login)
  profile: LocalProfile;
  updateProfile: (patch: Partial<LocalProfile>) => void;
  recentRooms: RoomSummary[];
  deleteRecentRoom: (roomCode: string) => Promise<void>;

  // Room & Connection State
  inRoom: boolean;
  roomCode: RoomCode | null;
  inviteUrl: string | null;
  roomLocked: boolean;
  hostPeerId: PeerId | null;
  isHost: boolean;
  peers: PeerState[];
  serverStatus: ServerConnectionStatus;
  transportMode: TransportMode;
  latencyMs: number | null;
  createRoom: (options?: { roomCode?: string; label?: string }) => Promise<RoomCode>;
  joinRoom: (roomCode: string) => Promise<void>;
  leaveRoom: () => void;
  setRoomLocked: (locked: boolean) => void;

  // Messaging & Persistence (IndexedDB + Lamport Sync)
  messages: ChatMessage[];
  typingPeers: Record<PeerId, boolean>;
  typingPeerNames: string[];
  transfers: Record<string, TransferProgress>;
  activeTransfers: TransferProgress[];
  mediaUrls: Record<string, string>;
  resolveMediaUrl: (id: string) => Promise<string | null>;
  sendTextMessage: (text: string, replyTo?: ChatReplyTo) => Promise<void>;
  sendVoiceMessage: (
    recording: VoiceRecordingResult,
    replyTo?: ChatReplyTo,
  ) => Promise<void>;
  sendFileMessage: (file: File, replyTo?: ChatReplyTo) => Promise<void>;
  editMessage: (messageId: string, newText: string) => Promise<void>;
  deleteMessage: (messageId: string, deleteForEveryone?: boolean) => Promise<void>;
  toggleReaction: (messageId: string, emoji: string) => Promise<void>;
  sendTyping: (isTyping: boolean) => void;
  markRoomAsRead: () => void;
  exportChatBackup: () => Promise<string>;
  importChatBackup: (
    rawJson: string,
  ) => Promise<{ roomCode: string; importedMessages: number }>;
  clearRoomHistory: () => Promise<void>;
  toggleSaveHistoryLocally: (enabled: boolean) => void;

  // Voice Note Recorder (Audio-Only)
  isRecordingVoice: boolean;
  recordingDurationMs: number;
  recordingWaveform: number[];
  startVoiceRecording: () => Promise<void>;
  stopVoiceRecording: (
    sendImmediately?: boolean,
    replyTo?: ChatReplyTo,
  ) => Promise<VoiceRecordingResult | null>;
  cancelVoiceRecording: () => void;

  // Voice Chat (Audio-Only, Independent Volume)
  vc: VcControllerState;
  peerAudioStreams: Record<PeerId, MediaStream>;
  joinVc: () => Promise<void>;
  leaveVc: () => void;
  toggleMicMute: () => void;
  toggleDeafen: () => void;
  setPushToTalk: (enabled: boolean) => void;
  setPushToTalkActive: (pressed: boolean) => void;
  setFriendVolume: (volume: number) => void;

  // Theater Watch Party & iPad/VLC Streaming
  theater: TheaterPartyState;
  canScreenShare: boolean;
  attachLocalTheaterVideo: (videoEl: HTMLVideoElement | null) => void;
  startScreenShareStream: (title?: string) => Promise<void>;
  startLocalFileStream: (
    file: File,
    options?: {
      dualSync?: boolean;
      subtitleFile?: File;
      subtitleCues?: SubtitleCue[];
      subtitleTrack?: SubtitleTrackMeta;
    },
  ) => Promise<void>;
  startUrlStream: (
    url: string,
    options?: {
      title?: string;
      useProxy?: boolean;
      subtitleCues?: SubtitleCue[];
      subtitleTrack?: SubtitleTrackMeta;
    },
  ) => Promise<void>;
  remuxVideoFile: (
    file: File,
    onProgress?: (progress: number) => void,
  ) => Promise<RemuxResult>;
  sendTheaterFileToFriend: (file: File) => Promise<void>;
  loadSubtitleFile: (
    file: File,
  ) => Promise<{ track: SubtitleTrackMeta; cues: SubtitleCue[] }>;
  clearSubtitles: () => void;
  stopTheater: () => void;
  theaterPlay: (timeSec?: number) => void;
  theaterPause: (timeSec?: number) => void;
  theaterSeek: (timeSec: number) => void;
  theaterSetRate: (rate: number) => void;
  theaterSetHostOnlyControl: (hostOnly: boolean) => void;
  theaterSetMovieVolume: (volume: number) => void;
  reportTheaterTime: (timeSec: number, durationSec?: number) => void;
  reportDualSyncReady: (
    ready: boolean,
    fileInfo?: { fileName: string; fileSizeBytes: number; durationSec?: number },
  ) => void;
  unlockSafariAudio: () => Promise<void>;

  // Notifications & Errors
  toasts: VesperToast[];
  pushToast: (toast: Omit<VesperToast, 'id'>) => string;
  dismissToast: (id: string) => void;
  lastError: string | null;
  clearError: () => void;
}
