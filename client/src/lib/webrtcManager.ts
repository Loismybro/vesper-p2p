import {
  CHUNK_BINARY_MAGIC,
  CHUNK_SIZE_BYTES,
  DATA_CHANNEL_LABELS,
  type ChunkHeader,
  type DataChannelLabel,
  type IceServerConfig,
  type PeerConnectionState,
  type PeerId,
  type PeerInfo,
  type PeerMediaState,
  type PeerState,
  type RtcIceConnectionState,
  type SessionDescriptionPayload,
  type TransferPurpose,
  type VcSpeakingEvent,
} from '../types/protocol';
import type {
  RelayChunkControlEvent,
  TrackRoleControlEvent,
  TransferProgress,
  TransportMode,
  WireDataChannelMessage,
} from '../types/vesper';
import { SignalingClient } from './signalingClient';
import { getSharedAudioContext, unlockSafariAudioContext } from './streamCapture';

const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];

const CHANNEL_IDS: Record<DataChannelLabel, number> = {
  [DATA_CHANNEL_LABELS.CHAT]: 0,
  [DATA_CHANNEL_LABELS.CONTROL]: 1,
  [DATA_CHANNEL_LABELS.TRANSFER]: 2,
  [DATA_CHANNEL_LABELS.SUBTITLES]: 3,
};

const DC_HIGH_WATER_MARK = 262_144; // 256 KB
const DC_LOW_WATER_MARK = 65_536; // 64 KB
const FALLBACK_TIMEOUT_MS = 4500;
const MAX_WS_RELAY_TRANSFER_BYTES = 2_500_000; // 2.5 MB cap for WS fallback chunks

interface IncomingTrackRecord {
  track: MediaStreamTrack;
  streamId: string;
}

interface IncomingTransferBuffer {
  transferId: string;
  purpose: TransferPurpose;
  fileName: string;
  mimeType: string;
  totalChunks: number;
  totalBytes: number;
  chunks: Array<Uint8Array | undefined>;
  receivedChunks: number;
  receivedBytes: number;
}

interface PeerContext {
  info: PeerInfo;
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingIceCandidates: RTCIceCandidateInit[];
  channels: Map<DataChannelLabel, RTCDataChannel>;
  wsFallbackActive: boolean;
  fallbackTimer: number | null;
  connectionState: PeerConnectionState;
  iceConnectionState: RtcIceConnectionState;
  latencyMs?: number;
  transportMode: TransportMode;
  vcSender: RTCRtpSender | null;
  theaterVideoSender: RTCRtpSender | null;
  theaterAudioSender: RTCRtpSender | null;
  incomingTracks: Map<string, IncomingTrackRecord>;
  announcedTrackRoles: Map<string, 'vc' | 'theater'>;
  announcedStreamRoles: Map<string, 'vc' | 'theater'>;
  vcStream: MediaStream | null;
  theaterStream: MediaStream | null;
}

export interface CompletedTransfer {
  fromPeerId: PeerId;
  transferId: string;
  purpose: TransferPurpose;
  fileName: string;
  mimeType: string;
  totalBytes: number;
  blob: Blob;
}

export interface WebRTCManagerCallbacks {
  onPeersChange?: (peers: PeerState[]) => void;
  onTransportChange?: (mode: TransportMode, latencyMs: number | null) => void;
  onMessage?: (
    fromPeerId: PeerId,
    channel: DataChannelLabel | 'ws-relay',
    message: WireDataChannelMessage,
  ) => void;
  onTransferProgress?: (progress: TransferProgress) => void;
  onTransferComplete?: (transfer: CompletedTransfer) => void;
  onPeerVcStream?: (peerId: PeerId, stream: MediaStream | null) => void;
  onRemoteTheaterStream?: (stream: MediaStream | null, hostPeerId: PeerId | null) => void;
  onLocalSpeakingChange?: (speaking: boolean, level: number) => void;
}

function encodeChunkFrame(header: ChunkHeader, payload: Uint8Array): ArrayBuffer {
  const headerJson = JSON.stringify({
    ...header,
    magic: CHUNK_BINARY_MAGIC,
  });
  const headerBytes = new TextEncoder().encode(headerJson);
  const totalLen = 8 + headerBytes.byteLength + payload.byteLength;
  const buffer = new ArrayBuffer(totalLen);
  const view = new DataView(buffer);
  view.setUint32(0, CHUNK_BINARY_MAGIC, false);
  view.setUint32(4, headerBytes.byteLength, false);

  const bytes = new Uint8Array(buffer);
  bytes.set(headerBytes, 8);
  bytes.set(payload, 8 + headerBytes.byteLength);
  return buffer;
}

function decodeChunkFrame(
  raw: ArrayBuffer,
): { header: ChunkHeader; payload: Uint8Array } | null {
  if (raw.byteLength < 8) return null;
  const view = new DataView(raw);
  const magic = view.getUint32(0, false);
  if (magic !== CHUNK_BINARY_MAGIC) return null;

  const headerLen = view.getUint32(4, false);
  if (headerLen <= 0 || 8 + headerLen > raw.byteLength) return null;

  const headerSlice = new Uint8Array(raw, 8, headerLen);
  let header: ChunkHeader;
  try {
    header = JSON.parse(new TextDecoder().decode(headerSlice)) as ChunkHeader;
  } catch {
    return null;
  }

  const payload = new Uint8Array(raw, 8 + headerLen);
  return { header, payload };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const chunk = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function waitForBufferedLow(dc: RTCDataChannel): Promise<void> {
  if (dc.readyState !== 'open' || dc.bufferedAmount <= DC_HIGH_WATER_MARK) {
    return;
  }
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      dc.removeEventListener('bufferedamountlow', onLow);
      window.clearTimeout(timer);
      resolve();
    };
    const onLow = () => finish();
    dc.addEventListener('bufferedamountlow', onLow);
    const timer = window.setTimeout(finish, 120);
  });
}

export class WebRTCManager {
  private signaling: SignalingClient;
  private callbacks: WebRTCManagerCallbacks;
  private selfPeerId = '';
  private iceServers: IceServerConfig[] = DEFAULT_ICE_SERVERS;
  private peers = new Map<PeerId, PeerContext>();
  private unsubs: Array<() => void> = [];
  private statsTimer: number | null = null;

  // Local Audio-Only VC State
  private localVcStream: MediaStream | null = null;
  private localVcTrack: MediaStreamTrack | null = null;
  private localMicMuted = false;
  private vcAnalyser: AnalyserNode | null = null;
  private vcAudioSource: MediaStreamAudioSourceNode | null = null;
  private vcLevelTimer: number | null = null;
  private lastSpeaking = false;
  private lastSpeakingHoldUntil = 0;
  private lastSpeakingBroadcastTs = 0;

  // Local Theater Stream State
  private localTheaterStream: MediaStream | null = null;
  private activeRemoteTheaterHostId: PeerId | null = null;

  // Incoming binary transfers
  private incomingTransfers = new Map<string, IncomingTransferBuffer>();

  constructor(signaling: SignalingClient, callbacks: WebRTCManagerCallbacks = {}) {
    this.signaling = signaling;
    this.callbacks = callbacks;
    this.attachSignalingHandlers();
  }

  public setCallbacks(callbacks: WebRTCManagerCallbacks): void {
    this.callbacks = callbacks;
  }

  public ensureAttached(): void {
    this.attachSignalingHandlers();
  }

  public configureSession(selfPeerId: PeerId, iceServers?: IceServerConfig[]): void {
    this.ensureAttached();
    this.selfPeerId = selfPeerId;
    if (iceServers && iceServers.length > 0) {
      this.iceServers = iceServers;
    }
    if (this.statsTimer === null) {
      this.statsTimer = window.setInterval(() => {
        this.pollStats().catch(() => {});
      }, 2000);
    }
  }

  private attachSignalingHandlers(): void {
    if (this.unsubs.length > 0) return;
    this.unsubs.push(
      this.signaling.onMessage('signal:offer', (msg) => {
        this.handleRemoteOffer(msg.fromPeerId, msg.sdp).catch(() => {});
      }),
      this.signaling.onMessage('signal:answer', (msg) => {
        this.handleRemoteAnswer(msg.fromPeerId, msg.sdp).catch(() => {});
      }),
      this.signaling.onMessage('signal:ice', (msg) => {
        this.handleRemoteIce(msg.fromPeerId, msg.candidate).catch(() => {});
      }),
      this.signaling.onMessage('signal:relay', (msg) => {
        this.handleIncomingControlOrMessage(msg.fromPeerId, 'ws-relay', msg.envelope);
      }),
    );
  }

  public syncPeers(peerInfos: PeerInfo[]): void {
    const incomingIds = new Set<PeerId>();
    for (const info of peerInfos) {
      if (!info.peerId || info.peerId === this.selfPeerId) continue;
      incomingIds.add(info.peerId);
      const existing = this.peers.get(info.peerId);
      if (existing) {
        existing.info = { ...existing.info, ...info };
      } else {
        this.createPeerContext(info);
      }
    }

    for (const existingId of Array.from(this.peers.keys())) {
      if (!incomingIds.has(existingId)) {
        this.removePeer(existingId);
      }
    }

    this.emitPeersState();
    this.emitTransportSummary();
  }

  public addOrUpdatePeer(info: PeerInfo): void {
    if (!info.peerId || info.peerId === this.selfPeerId) return;
    const existing = this.peers.get(info.peerId);
    if (existing) {
      existing.info = { ...existing.info, ...info };
    } else {
      this.createPeerContext(info);
    }
    this.emitPeersState();
    this.emitTransportSummary();
  }

  public updatePeerMetadata(
    peerId: PeerId,
    patch: {
      displayName?: string;
      role?: PeerInfo['role'];
      media?: Partial<PeerMediaState>;
    },
  ): void {
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    ctx.info = {
      ...ctx.info,
      ...patch,
      media: patch.media ? { ...ctx.info.media, ...patch.media } : ctx.info.media,
    };
    this.emitPeersState();
  }

  public removePeer(peerId: PeerId): void {
    const ctx = this.peers.get(peerId);
    if (!ctx) return;
    if (ctx.fallbackTimer !== null) {
      window.clearTimeout(ctx.fallbackTimer);
      ctx.fallbackTimer = null;
    }
    for (const dc of ctx.channels.values()) {
      try {
        dc.close();
      } catch {
        // Ignore
      }
    }
    ctx.channels.clear();
    try {
      ctx.pc.close();
    } catch {
      // Ignore
    }
    this.peers.delete(peerId);
    this.callbacks.onPeerVcStream?.(peerId, null);
    if (this.activeRemoteTheaterHostId === peerId) {
      this.activeRemoteTheaterHostId = null;
      this.callbacks.onRemoteTheaterStream?.(null, null);
    }
    this.emitPeersState();
    this.emitTransportSummary();
  }

  public resetAllPeers(): void {
    for (const peerId of Array.from(this.peers.keys())) {
      this.removePeer(peerId);
    }
    this.incomingTransfers.clear();
  }

  public destroy(): void {
    this.leaveVc();
    this.setTheaterStream(null);
    this.resetAllPeers();
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    for (const unsub of this.unsubs) {
      unsub();
    }
    this.unsubs = [];
  }

  public getPeerStates(): PeerState[] {
    const out: PeerState[] = [];
    for (const ctx of this.peers.values()) {
      const chatOpen =
        ctx.channels.get(DATA_CHANNEL_LABELS.CHAT)?.readyState === 'open';
      const controlOpen =
        ctx.channels.get(DATA_CHANNEL_LABELS.CONTROL)?.readyState === 'open';
      out.push({
        ...ctx.info,
        connectionState: ctx.connectionState,
        iceConnectionState: ctx.iceConnectionState,
        latencyMs: ctx.latencyMs,
        dataChannelOpen: chatOpen && controlOpen,
      });
    }
    return out;
  }

  public hasConnectedPeer(): boolean {
    for (const ctx of this.peers.values()) {
      const chatOpen =
        ctx.channels.get(DATA_CHANNEL_LABELS.CHAT)?.readyState === 'open';
      if (chatOpen || ctx.wsFallbackActive) return true;
    }
    return false;
  }

  public isPeerDataChannelOpen(peerId: PeerId): boolean {
    const ctx = this.peers.get(peerId);
    if (!ctx) return false;
    return ctx.channels.get(DATA_CHANNEL_LABELS.CHAT)?.readyState === 'open';
  }

  public isPeerReadyForMessaging(peerId: PeerId): boolean {
    const ctx = this.peers.get(peerId);
    if (!ctx) return false;
    const chatOpen =
      ctx.channels.get(DATA_CHANNEL_LABELS.CHAT)?.readyState === 'open';
    return chatOpen || ctx.wsFallbackActive;
  }

  private createPeerContext(info: PeerInfo): PeerContext {
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers.length > 0 ? this.iceServers : DEFAULT_ICE_SERVERS,
    });

    const polite = this.selfPeerId ? this.selfPeerId < info.peerId : true;

    const ctx: PeerContext = {
      info,
      pc,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingIceCandidates: [],
      channels: new Map(),
      wsFallbackActive: false,
      fallbackTimer: null,
      connectionState: 'connecting',
      iceConnectionState: 'new',
      transportMode: 'connecting',
      vcSender: null,
      theaterVideoSender: null,
      theaterAudioSender: null,
      incomingTracks: new Map(),
      announcedTrackRoles: new Map(),
      announcedStreamRoles: new Map(),
      vcStream: null,
      theaterStream: null,
    };

    this.peers.set(info.peerId, ctx);

    // Create symmetric negotiated DataChannels (avoids Perfect Negotiation glare)
    const labels: DataChannelLabel[] = [
      DATA_CHANNEL_LABELS.CHAT,
      DATA_CHANNEL_LABELS.CONTROL,
      DATA_CHANNEL_LABELS.TRANSFER,
      DATA_CHANNEL_LABELS.SUBTITLES,
    ];
    for (const label of labels) {
      const dc = pc.createDataChannel(label, {
        ordered: true,
        negotiated: true,
        id: CHANNEL_IDS[label],
      });
      this.wireDataChannel(ctx, label, dc);
    }

    pc.ondatachannel = (ev) => {
      const ch = ev.channel;
      const label = ch.label as DataChannelLabel;
      if (Object.values(DATA_CHANNEL_LABELS).includes(label)) {
        const existing = ctx.channels.get(label);
        if (!existing || existing.readyState === 'closed') {
          this.wireDataChannel(ctx, label, ch);
        }
      }
    };

    // Fallback watchdog if strict NAT/firewall blocks ICE
    ctx.fallbackTimer = window.setTimeout(() => {
      ctx.fallbackTimer = null;
      const chatDc = ctx.channels.get(DATA_CHANNEL_LABELS.CHAT);
      if (!chatDc || chatDc.readyState !== 'open') {
        ctx.wsFallbackActive = true;
        ctx.transportMode = 'ws-fallback';
        if (ctx.connectionState === 'connecting') {
          ctx.connectionState = 'connected';
        }
        this.emitPeersState();
        this.emitTransportSummary();
      }
    }, FALLBACK_TIMEOUT_MS);

    pc.onnegotiationneeded = async () => {
      try {
        ctx.makingOffer = true;
        try {
          await pc.setLocalDescription();
        } catch {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
        }
        if (pc.localDescription) {
          this.signaling.sendSignal({
            type: 'signal:offer',
            targetPeerId: info.peerId,
            sdp: {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp,
            },
          });
        }
      } catch {
        // Ignore transient negotiation errors
      } finally {
        ctx.makingOffer = false;
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.signaling.sendSignal({
          type: 'signal:ice',
          targetPeerId: info.peerId,
          candidate: {
            candidate: ev.candidate.candidate,
            sdpMid: ev.candidate.sdpMid,
            sdpMLineIndex: ev.candidate.sdpMLineIndex,
            usernameFragment: ev.candidate.usernameFragment,
          },
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      const iceState = pc.iceConnectionState as RtcIceConnectionState;
      ctx.iceConnectionState = iceState;

      if (iceState === 'failed') {
        ctx.wsFallbackActive = true;
        ctx.transportMode = 'ws-fallback';
        try {
          pc.restartIce();
        } catch {
          // Ignore
        }
      } else if (iceState === 'disconnected') {
        ctx.connectionState = 'reconnecting';
      } else if (iceState === 'connected' || iceState === 'completed') {
        ctx.connectionState = 'connected';
      }

      this.emitPeersState();
      this.emitTransportSummary();
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      if (state === 'connected') {
        ctx.connectionState = 'connected';
        if (ctx.channels.get(DATA_CHANNEL_LABELS.CHAT)?.readyState === 'open') {
          ctx.wsFallbackActive = false;
        }
      } else if (state === 'connecting' || state === 'new') {
        ctx.connectionState = ctx.wsFallbackActive ? 'connected' : 'connecting';
      } else if (state === 'disconnected') {
        ctx.connectionState = 'reconnecting';
      } else if (state === 'failed') {
        ctx.connectionState = ctx.wsFallbackActive ? 'connected' : 'failed';
      } else if (state === 'closed') {
        ctx.connectionState = 'disconnected';
      }
      this.emitPeersState();
      this.emitTransportSummary();
    };

    pc.ontrack = (ev) => {
      const track = ev.track;
      const streamId = ev.streams[0]?.id ?? '';
      ctx.incomingTracks.set(track.id, { track, streamId });

      track.onended = () => {
        ctx.incomingTracks.delete(track.id);
        this.reconcilePeerMediaStreams(ctx);
      };

      if (ev.streams[0]) {
        ev.streams[0].onremovetrack = (remEv) => {
          ctx.incomingTracks.delete(remEv.track.id);
          this.reconcilePeerMediaStreams(ctx);
        };
      }

      this.reconcilePeerMediaStreams(ctx);
    };

    // Attach active local tracks (audio-only VC + Theater stream) if already running
    this.syncLocalTracksToPeer(ctx);

    return ctx;
  }

  private wireDataChannel(
    ctx: PeerContext,
    label: DataChannelLabel,
    dc: RTCDataChannel,
  ): void {
    ctx.channels.set(label, dc);
    if (label === DATA_CHANNEL_LABELS.TRANSFER) {
      dc.binaryType = 'arraybuffer';
      dc.bufferedAmountLowThreshold = DC_LOW_WATER_MARK;
    }

    dc.onopen = () => {
      if (label === DATA_CHANNEL_LABELS.CHAT || label === DATA_CHANNEL_LABELS.CONTROL) {
        if (ctx.fallbackTimer !== null) {
          window.clearTimeout(ctx.fallbackTimer);
          ctx.fallbackTimer = null;
        }
        ctx.wsFallbackActive = false;
        ctx.connectionState = 'connected';
        if (ctx.transportMode === 'connecting' || ctx.transportMode === 'ws-fallback') {
          ctx.transportMode = 'p2p-direct';
        }
        this.announceLocalTrackRolesToPeer(ctx);
        this.emitPeersState();
        this.emitTransportSummary();
      }
    };

    dc.onclose = () => {
      if (label === DATA_CHANNEL_LABELS.CHAT || label === DATA_CHANNEL_LABELS.CONTROL) {
        ctx.wsFallbackActive = true;
        ctx.transportMode = 'ws-fallback';
        this.emitPeersState();
        this.emitTransportSummary();
      }
    };

    dc.onerror = () => {
      ctx.wsFallbackActive = true;
      this.emitPeersState();
    };

    dc.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        this.handleBinaryChunk(ctx.info.peerId, ev.data);
        return;
      }
      if (ev.data instanceof Blob) {
        ev.data
          .arrayBuffer()
          .then((buf) => this.handleBinaryChunk(ctx.info.peerId, buf))
          .catch(() => {});
        return;
      }
      if (typeof ev.data === 'string') {
        let parsed: WireDataChannelMessage;
        try {
          parsed = JSON.parse(ev.data) as WireDataChannelMessage;
        } catch {
          return;
        }
        this.handleIncomingControlOrMessage(ctx.info.peerId, label, parsed);
      }
    };
  }

  private handleIncomingControlOrMessage(
    fromPeerId: PeerId,
    channel: DataChannelLabel | 'ws-relay',
    msg: WireDataChannelMessage,
  ): void {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

    if (msg.type === 'vesper:track-role') {
      const ctx = this.peers.get(fromPeerId);
      if (ctx) {
        ctx.announcedTrackRoles.set(msg.trackId, msg.role);
        if (msg.streamId) {
          ctx.announcedStreamRoles.set(msg.streamId, msg.role);
        }
        this.reconcilePeerMediaStreams(ctx);
      }
      return;
    }

    if (msg.type === 'vesper:relay-chunk') {
      this.handleRelayChunk(fromPeerId, msg);
      return;
    }

    this.callbacks.onMessage?.(fromPeerId, channel, msg);
  }

  private async handleRemoteOffer(
    fromPeerId: PeerId,
    sdp: SessionDescriptionPayload,
  ): Promise<void> {
    let ctx = this.peers.get(fromPeerId);
    if (!ctx) {
      ctx = this.createPeerContext({
        peerId: fromPeerId,
        displayName: `Peer ${fromPeerId.slice(0, 4)}`,
        role: 'guest',
        joinedAt: Date.now(),
        media: {
          audioEnabled: false,
          videoEnabled: false,
          screenSharing: false,
          speaking: false,
        },
      });
    }

    const { pc } = ctx;
    const readyForOffer =
      !ctx.makingOffer &&
      (pc.signalingState === 'stable' || ctx.isSettingRemoteAnswerPending);
    const offerCollision = !readyForOffer;

    ctx.ignoreOffer = !ctx.polite && offerCollision;
    if (ctx.ignoreOffer) return;

    try {
      try {
        await pc.setRemoteDescription({
          type: sdp.type,
          sdp: sdp.sdp,
        });
      } catch (err) {
        if (offerCollision && pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' });
          await pc.setRemoteDescription({
            type: sdp.type,
            sdp: sdp.sdp,
          });
        } else {
          throw err;
        }
      }
      await this.flushPendingIce(ctx);

      try {
        await pc.setLocalDescription();
      } catch {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
      }

      if (pc.localDescription) {
        this.signaling.sendSignal({
          type: 'signal:answer',
          targetPeerId: fromPeerId,
          sdp: {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp,
          },
        });
      }
    } catch {
      // Ignore transient signaling race
    }
  }

  private async handleRemoteAnswer(
    fromPeerId: PeerId,
    sdp: SessionDescriptionPayload,
  ): Promise<void> {
    const ctx = this.peers.get(fromPeerId);
    if (!ctx) return;

    ctx.isSettingRemoteAnswerPending = true;
    try {
      await ctx.pc.setRemoteDescription({
        type: sdp.type,
        sdp: sdp.sdp,
      });
      await this.flushPendingIce(ctx);
    } catch {
      // Ignore stale answer
    } finally {
      ctx.isSettingRemoteAnswerPending = false;
    }
  }

  private async handleRemoteIce(
    fromPeerId: PeerId,
    candidate: RTCIceCandidateInit,
  ): Promise<void> {
    const ctx = this.peers.get(fromPeerId);
    if (!ctx) return;
    if (!ctx.pc.remoteDescription) {
      ctx.pendingIceCandidates.push(candidate);
      return;
    }
    try {
      await ctx.pc.addIceCandidate(candidate);
    } catch {
      if (!ctx.ignoreOffer) {
        // Non-fatal candidate error
      }
    }
  }

  private async flushPendingIce(ctx: PeerContext): Promise<void> {
    if (ctx.pendingIceCandidates.length === 0) return;
    const queued = ctx.pendingIceCandidates.splice(0, ctx.pendingIceCandidates.length);
    for (const candidate of queued) {
      try {
        await ctx.pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale candidate
      }
    }
  }

  // -------------------------------------------------------------------------
  // Sending Messages (DataChannel -> Automatic WS signal:relay Fallback)
  // -------------------------------------------------------------------------

  public sendToPeer(
    targetPeerId: PeerId,
    channel: DataChannelLabel,
    message: WireDataChannelMessage,
  ): boolean {
    const ctx = this.peers.get(targetPeerId);
    if (!ctx) return false;

    const dc = ctx.channels.get(channel);
    if (dc && dc.readyState === 'open') {
      try {
        dc.send(JSON.stringify(message));
        return true;
      } catch {
        // Fall through to WS relay
      }
    }

    return this.signaling.sendRelay(message, targetPeerId);
  }

  public broadcast(
    channel: DataChannelLabel,
    message: WireDataChannelMessage,
  ): boolean {
    if (this.peers.size === 0) return false;

    let anySent = false;
    let needsBroadcastRelay = false;

    for (const ctx of this.peers.values()) {
      const dc = ctx.channels.get(channel);
      if (dc && dc.readyState === 'open') {
        try {
          dc.send(JSON.stringify(message));
          anySent = true;
          continue;
        } catch {
          // Fall through to relay
        }
      }
      needsBroadcastRelay = true;
      if (this.signaling.sendRelay(message, ctx.info.peerId)) {
        anySent = true;
      }
    }

    if (!anySent && needsBroadcastRelay) {
      anySent = this.signaling.sendRelay(message);
    }

    return anySent;
  }

  // -------------------------------------------------------------------------
  // Audio-Only VC (NEVER requests video!)
  // -------------------------------------------------------------------------

  public async joinVc(initialMuted = false): Promise<MediaStream> {
    if (this.localVcStream && this.localVcTrack && this.localVcTrack.readyState === 'live') {
      this.setMicMuted(initialMuted);
      return this.localVcStream;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access is not supported in this browser.');
    }

    // STRICTLY AUDIO ONLY — NEVER video: true
    const rawStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });

    const audioTrack = rawStream.getAudioTracks()[0];
    if (!audioTrack) {
      throw new Error('No microphone audio track returned.');
    }

    // Strip any unexpected non-audio track defensively
    for (const vTrack of rawStream.getVideoTracks()) {
      vTrack.stop();
      rawStream.removeTrack(vTrack);
    }

    this.localVcStream = rawStream;
    this.localVcTrack = audioTrack;
    this.localMicMuted = initialMuted;
    audioTrack.enabled = !initialMuted;

    this.startLocalSpeakingMonitor(rawStream);

    for (const ctx of this.peers.values()) {
      this.syncLocalTracksToPeer(ctx);
    }

    return rawStream;
  }

  public leaveVc(): void {
    this.stopLocalSpeakingMonitor();

    if (this.localVcTrack) {
      for (const ctx of this.peers.values()) {
        if (ctx.vcSender) {
          try {
            ctx.pc.removeTrack(ctx.vcSender);
          } catch {
            // Ignore
          }
          ctx.vcSender = null;
        }
      }
      try {
        this.localVcTrack.stop();
      } catch {
        // Ignore
      }
      this.localVcTrack = null;
    }

    if (this.localVcStream) {
      for (const track of this.localVcStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.localVcStream = null;
    }

    this.callbacks.onLocalSpeakingChange?.(false, 0);
  }

  public setMicMuted(muted: boolean): void {
    this.localMicMuted = muted;
    if (this.localVcTrack) {
      this.localVcTrack.enabled = !muted;
    }
    if (muted) {
      this.lastSpeaking = false;
      this.callbacks.onLocalSpeakingChange?.(false, 0);
      this.broadcastSpeakingState(false, 0);
    }
  }

  private startLocalSpeakingMonitor(stream: MediaStream): void {
    this.stopLocalSpeakingMonitor();
    const ctx = getSharedAudioContext();
    if (!ctx) return;

    unlockSafariAudioContext(ctx).catch(() => {});

    try {
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);

      this.vcAudioSource = source;
      this.vcAnalyser = analyser;

      const buf = new Uint8Array(analyser.fftSize);
      this.vcLevelTimer = window.setInterval(() => {
        if (!this.vcAnalyser || !this.localVcTrack) return;
        if (this.localMicMuted || !this.localVcTrack.enabled) {
          if (this.lastSpeaking) {
            this.lastSpeaking = false;
            this.callbacks.onLocalSpeakingChange?.(false, 0);
            this.broadcastSpeakingState(false, 0);
          }
          return;
        }

        this.vcAnalyser.getByteTimeDomainData(buf);
        let sumSq = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const v = (buf[i]! - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / buf.length);
        const level = Math.min(1, Number((rms * 4.5).toFixed(3)));
        const now = performance.now();
        const activeNow = rms > 0.018;
        if (activeNow) {
          this.lastSpeakingHoldUntil = now + 260;
        }
        const speaking = activeNow || now < this.lastSpeakingHoldUntil;

        this.callbacks.onLocalSpeakingChange?.(speaking, level);

        if (
          speaking !== this.lastSpeaking ||
          (speaking && now - this.lastSpeakingBroadcastTs >= 120)
        ) {
          this.lastSpeaking = speaking;
          this.lastSpeakingBroadcastTs = now;
          this.broadcastSpeakingState(speaking, level);
        }
      }, 75);
    } catch {
      // Ignore AudioContext restriction errors
    }
  }

  private stopLocalSpeakingMonitor(): void {
    if (this.vcLevelTimer !== null) {
      window.clearInterval(this.vcLevelTimer);
      this.vcLevelTimer = null;
    }
    if (this.vcAudioSource) {
      try {
        this.vcAudioSource.disconnect();
      } catch {
        // Ignore
      }
      this.vcAudioSource = null;
    }
    this.vcAnalyser = null;
  }

  private broadcastSpeakingState(speaking: boolean, audioLevel: number): void {
    if (!this.selfPeerId) return;
    const ev: VcSpeakingEvent = {
      type: 'vc:speaking',
      peerId: this.selfPeerId,
      speaking,
      audioLevel,
    };
    this.broadcast(DATA_CHANNEL_LABELS.CONTROL, ev);
  }

  // -------------------------------------------------------------------------
  // Theater Stream Attachment (Video + Movie Audio, Separate from VC!)
  // -------------------------------------------------------------------------

  public setTheaterStream(stream: MediaStream | null): void {
    this.localTheaterStream = stream;
    for (const ctx of this.peers.values()) {
      this.syncLocalTracksToPeer(ctx);
    }
  }

  private syncLocalTracksToPeer(ctx: PeerContext): void {
    // 1. Sync Audio-Only VC track
    if (this.localVcTrack && this.localVcStream) {
      if (ctx.vcSender) {
        if (ctx.vcSender.track !== this.localVcTrack) {
          ctx.vcSender.replaceTrack(this.localVcTrack).catch(() => {});
        }
      } else {
        try {
          ctx.vcSender = ctx.pc.addTrack(this.localVcTrack, this.localVcStream);
        } catch {
          // Ignore duplicate sender errors
        }
      }
      this.sendTrackRoleAnnouncement(
        ctx,
        this.localVcTrack.id,
        this.localVcStream.id,
        'vc',
      );
    } else if (ctx.vcSender) {
      try {
        ctx.pc.removeTrack(ctx.vcSender);
      } catch {
        // Ignore
      }
      ctx.vcSender = null;
    }

    // 2. Sync Theater Movie Stream (video + movie audio)
    const videoTrack = this.localTheaterStream?.getVideoTracks()[0] ?? null;
    const movieAudioTrack = this.localTheaterStream?.getAudioTracks()[0] ?? null;

    if (videoTrack && this.localTheaterStream) {
      if (ctx.theaterVideoSender) {
        if (ctx.theaterVideoSender.track !== videoTrack) {
          ctx.theaterVideoSender.replaceTrack(videoTrack).catch(() => {});
        }
      } else {
        try {
          ctx.theaterVideoSender = ctx.pc.addTrack(
            videoTrack,
            this.localTheaterStream,
          );
        } catch {
          // Ignore
        }
      }
      this.sendTrackRoleAnnouncement(
        ctx,
        videoTrack.id,
        this.localTheaterStream.id,
        'theater',
      );
    } else if (ctx.theaterVideoSender) {
      try {
        ctx.pc.removeTrack(ctx.theaterVideoSender);
      } catch {
        // Ignore
      }
      ctx.theaterVideoSender = null;
    }

    if (movieAudioTrack && this.localTheaterStream) {
      if (ctx.theaterAudioSender) {
        if (ctx.theaterAudioSender.track !== movieAudioTrack) {
          ctx.theaterAudioSender.replaceTrack(movieAudioTrack).catch(() => {});
        }
      } else {
        try {
          ctx.theaterAudioSender = ctx.pc.addTrack(
            movieAudioTrack,
            this.localTheaterStream,
          );
        } catch {
          // Ignore
        }
      }
      this.sendTrackRoleAnnouncement(
        ctx,
        movieAudioTrack.id,
        this.localTheaterStream.id,
        'theater',
      );
    } else if (ctx.theaterAudioSender) {
      try {
        ctx.pc.removeTrack(ctx.theaterAudioSender);
      } catch {
        // Ignore
      }
      ctx.theaterAudioSender = null;
    }
  }

  private sendTrackRoleAnnouncement(
    ctx: PeerContext,
    trackId: string,
    streamId: string,
    role: 'vc' | 'theater',
  ): void {
    if (!this.selfPeerId) return;
    const payload: TrackRoleControlEvent = {
      type: 'vesper:track-role',
      peerId: this.selfPeerId,
      trackId,
      streamId,
      role,
    };
    this.sendToPeer(ctx.info.peerId, DATA_CHANNEL_LABELS.CONTROL, payload);
  }

  private announceLocalTrackRolesToPeer(ctx: PeerContext): void {
    if (this.localVcTrack && this.localVcStream) {
      this.sendTrackRoleAnnouncement(
        ctx,
        this.localVcTrack.id,
        this.localVcStream.id,
        'vc',
      );
    }
    if (this.localTheaterStream) {
      for (const track of this.localTheaterStream.getTracks()) {
        this.sendTrackRoleAnnouncement(
          ctx,
          track.id,
          this.localTheaterStream.id,
          'theater',
        );
      }
    }
  }

  private reconcilePeerMediaStreams(ctx: PeerContext): void {
    const vcAudioTracks: MediaStreamTrack[] = [];
    const theaterTracks: MediaStreamTrack[] = [];

    // Find stream IDs that contain a video track — any audio sharing that streamId is theater audio by fallback
    const videoStreamIds = new Set<string>();
    for (const rec of ctx.incomingTracks.values()) {
      if (rec.track.kind === 'video' && rec.track.readyState !== 'ended') {
        videoStreamIds.add(rec.streamId);
      }
    }

    for (const rec of ctx.incomingTracks.values()) {
      if (rec.track.readyState === 'ended') continue;
      if (rec.track.kind === 'video') {
        theaterTracks.push(rec.track);
        continue;
      }

      if (rec.track.kind === 'audio') {
        const explicitRole =
          ctx.announcedTrackRoles.get(rec.track.id) ??
          (rec.streamId ? ctx.announcedStreamRoles.get(rec.streamId) : undefined);

        if (explicitRole === 'theater') {
          theaterTracks.push(rec.track);
        } else if (explicitRole === 'vc') {
          vcAudioTracks.push(rec.track);
        } else if (rec.streamId && videoStreamIds.has(rec.streamId)) {
          theaterTracks.push(rec.track);
        } else {
          vcAudioTracks.push(rec.track);
        }
      }
    }

    if (vcAudioTracks.length > 0) {
      const nextVcStream = new MediaStream(vcAudioTracks);
      ctx.vcStream = nextVcStream;
      this.callbacks.onPeerVcStream?.(ctx.info.peerId, nextVcStream);
    } else if (ctx.vcStream) {
      ctx.vcStream = null;
      this.callbacks.onPeerVcStream?.(ctx.info.peerId, null);
    }

    if (theaterTracks.length > 0) {
      const nextTheater = new MediaStream(theaterTracks);
      ctx.theaterStream = nextTheater;
      this.activeRemoteTheaterHostId = ctx.info.peerId;
      this.callbacks.onRemoteTheaterStream?.(nextTheater, ctx.info.peerId);
    } else if (ctx.theaterStream) {
      ctx.theaterStream = null;
      if (this.activeRemoteTheaterHostId === ctx.info.peerId) {
        this.activeRemoteTheaterHostId = null;
        this.callbacks.onRemoteTheaterStream?.(null, null);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Chunked 16KB Binary Transfer (vesper-transfer + WS Fallback for small files)
  // -------------------------------------------------------------------------

  public async sendFile(
    fileOrBlob: Blob,
    options: {
      transferId: string;
      purpose: TransferPurpose;
      fileName: string;
      mimeType: string;
      messageId?: string;
      targetPeerId?: PeerId;
    },
  ): Promise<void> {
    const targets = options.targetPeerId
      ? [this.peers.get(options.targetPeerId)].filter(
          (p): p is PeerContext => Boolean(p),
        )
      : Array.from(this.peers.values());

    if (targets.length === 0) return;

    const totalBytes = fileOrBlob.size;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / CHUNK_SIZE_BYTES));
    const arrayBuffer = await fileOrBlob.arrayBuffer();
    const fullBytes = new Uint8Array(arrayBuffer);

    const initEvent: WireDataChannelMessage = {
      type: 'transfer:init',
      transferId: options.transferId,
      purpose: options.purpose,
      fileName: options.fileName,
      mimeType: options.mimeType,
      totalBytes,
      totalChunks,
      chunkSize: CHUNK_SIZE_BYTES,
      messageId: options.messageId,
    };
    for (const target of targets) {
      this.sendToPeer(target.info.peerId, DATA_CHANNEL_LABELS.CONTROL, initEvent);
    }

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const byteOffset = chunkIndex * CHUNK_SIZE_BYTES;
      const end = Math.min(totalBytes, byteOffset + CHUNK_SIZE_BYTES);
      const slice = fullBytes.subarray(byteOffset, end);
      const isLast = chunkIndex === totalChunks - 1;

      const header: ChunkHeader = {
        magic: CHUNK_BINARY_MAGIC,
        transferId: options.transferId,
        purpose: options.purpose,
        chunkIndex,
        totalChunks,
        byteOffset,
        byteLength: slice.byteLength,
        totalBytes,
        fileName: options.fileName,
        mimeType: options.mimeType,
        isLast,
      };

      const frame = encodeChunkFrame(header, slice);

      for (const ctx of targets) {
        const dc = ctx.channels.get(DATA_CHANNEL_LABELS.TRANSFER);
        if (dc && dc.readyState === 'open') {
          if (dc.bufferedAmount > DC_HIGH_WATER_MARK) {
            await waitForBufferedLow(dc);
          }
          if (dc.readyState === 'open') {
            dc.send(frame);
            continue;
          }
        }

        // Fallback over WebSocket relay for voice notes, images, and small files
        if (totalBytes <= MAX_WS_RELAY_TRANSFER_BYTES) {
          const relayChunk: RelayChunkControlEvent = {
            type: 'vesper:relay-chunk',
            transferId: options.transferId,
            purpose: options.purpose,
            chunkIndex,
            totalChunks,
            totalBytes,
            fileName: options.fileName,
            mimeType: options.mimeType,
            base64Payload: uint8ToBase64(slice),
          };
          this.signaling.sendRelay(relayChunk, ctx.info.peerId);
          await new Promise<void>((r) => window.setTimeout(r, 6));
        }
      }

      const transferredBytes = end;
      this.callbacks.onTransferProgress?.({
        transferId: options.transferId,
        fileName: options.fileName,
        purpose: options.purpose,
        direction: 'send',
        progress: totalBytes > 0 ? Math.min(1, transferredBytes / totalBytes) : 1,
        totalBytes,
        transferredBytes,
      });
    }
  }

  private handleBinaryChunk(fromPeerId: PeerId, raw: ArrayBuffer): void {
    const decoded = decodeChunkFrame(raw);
    if (!decoded) return;
    const { header, payload } = decoded;
    this.ingestTransferChunk(
      fromPeerId,
      header.transferId,
      header.purpose,
      header.fileName || 'file',
      header.mimeType || 'application/octet-stream',
      header.chunkIndex,
      header.totalChunks,
      header.totalBytes,
      payload,
    );
  }

  private handleRelayChunk(fromPeerId: PeerId, chunk: RelayChunkControlEvent): void {
    const payload = base64ToUint8(chunk.base64Payload);
    this.ingestTransferChunk(
      fromPeerId,
      chunk.transferId,
      chunk.purpose,
      chunk.fileName,
      chunk.mimeType,
      chunk.chunkIndex,
      chunk.totalChunks,
      chunk.totalBytes,
      payload,
    );
  }

  private ingestTransferChunk(
    fromPeerId: PeerId,
    transferId: string,
    purpose: TransferPurpose,
    fileName: string,
    mimeType: string,
    chunkIndex: number,
    totalChunks: number,
    totalBytes: number,
    payload: Uint8Array,
  ): void {
    let buffer = this.incomingTransfers.get(transferId);
    if (!buffer) {
      buffer = {
        transferId,
        purpose,
        fileName,
        mimeType,
        totalChunks: Math.max(1, totalChunks),
        totalBytes,
        chunks: new Array<Uint8Array | undefined>(Math.max(1, totalChunks)),
        receivedChunks: 0,
        receivedBytes: 0,
      };
      this.incomingTransfers.set(transferId, buffer);
    }

    if (chunkIndex < 0 || chunkIndex >= buffer.totalChunks) return;
    if (!buffer.chunks[chunkIndex]) {
      const copy = new Uint8Array(payload.byteLength);
      copy.set(payload);
      buffer.chunks[chunkIndex] = copy;
      buffer.receivedChunks += 1;
      buffer.receivedBytes += copy.byteLength;
    }

    this.callbacks.onTransferProgress?.({
      transferId,
      fileName: buffer.fileName,
      purpose: buffer.purpose,
      direction: 'receive',
      progress:
        buffer.totalBytes > 0
          ? Math.min(1, buffer.receivedBytes / buffer.totalBytes)
          : buffer.receivedChunks / buffer.totalChunks,
      totalBytes: buffer.totalBytes,
      transferredBytes: buffer.receivedBytes,
    });

    if (buffer.receivedChunks >= buffer.totalChunks) {
      this.incomingTransfers.delete(transferId);
      const parts = buffer.chunks.map((c) => {
        const bytes = c ?? new Uint8Array(0);
        const ab = new ArrayBuffer(bytes.byteLength);
        new Uint8Array(ab).set(bytes);
        return ab;
      });
      const blob = new Blob(parts, {
        type: buffer.mimeType || 'application/octet-stream',
      });

      this.sendToPeer(fromPeerId, DATA_CHANNEL_LABELS.CONTROL, {
        type: 'transfer:ack',
        transferId,
        receivedChunks: buffer.receivedChunks,
        receivedBytes: buffer.receivedBytes,
        complete: true,
      });

      this.callbacks.onTransferComplete?.({
        fromPeerId,
        transferId,
        purpose: buffer.purpose,
        fileName: buffer.fileName,
        mimeType: buffer.mimeType,
        totalBytes: buffer.totalBytes,
        blob,
      });
    }
  }

  // -------------------------------------------------------------------------
  // Telemetry & Transport Detection (p2p-direct vs turn-relay vs ws-fallback)
  // -------------------------------------------------------------------------

  private async pollStats(): Promise<void> {
    if (this.peers.size === 0) return;
    let changed = false;

    for (const ctx of this.peers.values()) {
      const chatOpen =
        ctx.channels.get(DATA_CHANNEL_LABELS.CHAT)?.readyState === 'open';
      if (!chatOpen) {
        if (ctx.wsFallbackActive) {
          ctx.transportMode = 'ws-fallback';
          ctx.latencyMs = this.signaling.getSignalingRttMs() ?? ctx.latencyMs;
          changed = true;
        }
        continue;
      }

      try {
        const stats = await ctx.pc.getStats();
        let selectedPairId: string | null = null;
        const candidateTypes = new Map<string, string>();
        let bestPair: RTCStats & {
          state?: string;
          nominated?: boolean;
          localCandidateId?: string;
          remoteCandidateId?: string;
          currentRoundTripTime?: number;
        } | null = null;

        stats.forEach((report) => {
          if (report.type === 'transport' && 'selectedCandidatePairId' in report) {
            selectedPairId = (report as { selectedCandidatePairId?: string })
              .selectedCandidatePairId ?? null;
          } else if (
            report.type === 'local-candidate' ||
            report.type === 'remote-candidate'
          ) {
            const cand = report as { id: string; candidateType?: string };
            if (cand.candidateType) {
              candidateTypes.set(cand.id, cand.candidateType);
            }
          }
        });

        stats.forEach((report) => {
          if (report.type !== 'candidate-pair') return;
          const pair = report as RTCStats & {
            state?: string;
            nominated?: boolean;
            localCandidateId?: string;
            remoteCandidateId?: string;
            currentRoundTripTime?: number;
          };
          if (selectedPairId && pair.id === selectedPairId) {
            bestPair = pair;
          } else if (
            !bestPair &&
            pair.state === 'succeeded' &&
            pair.nominated
          ) {
            bestPair = pair;
          }
        });

        if (bestPair) {
          const typedPair = bestPair as {
            localCandidateId?: string;
            remoteCandidateId?: string;
            currentRoundTripTime?: number;
          };
          const localType = typedPair.localCandidateId
            ? candidateTypes.get(typedPair.localCandidateId)
            : undefined;
          const remoteType = typedPair.remoteCandidateId
            ? candidateTypes.get(typedPair.remoteCandidateId)
            : undefined;

          const nextMode: TransportMode =
            localType === 'relay' || remoteType === 'relay'
              ? 'turn-relay'
              : 'p2p-direct';
          if (ctx.transportMode !== nextMode) {
            ctx.transportMode = nextMode;
            changed = true;
          }
          if (typeof typedPair.currentRoundTripTime === 'number') {
            const nextLatency = Math.round(typedPair.currentRoundTripTime * 1000);
            if (ctx.latencyMs !== nextLatency) {
              ctx.latencyMs = nextLatency;
              changed = true;
            }
          }
        }
      } catch {
        // Ignore getStats errors during peer close
      }
    }

    if (changed) {
      this.emitPeersState();
      this.emitTransportSummary();
    }
  }

  private emitPeersState(): void {
    this.callbacks.onPeersChange?.(this.getPeerStates());
  }

  private emitTransportSummary(): void {
    if (this.peers.size === 0) {
      this.callbacks.onTransportChange?.(
        'connecting',
        this.signaling.getSignalingRttMs(),
      );
      return;
    }

    let mode: TransportMode = 'connecting';
    let minLatency: number | null = null;

    for (const ctx of this.peers.values()) {
      if (typeof ctx.latencyMs === 'number') {
        minLatency =
          minLatency === null ? ctx.latencyMs : Math.min(minLatency, ctx.latencyMs);
      }
      if (ctx.transportMode === 'p2p-direct') {
        mode = 'p2p-direct';
      } else if (ctx.transportMode === 'turn-relay' && mode !== 'p2p-direct') {
        mode = 'turn-relay';
      } else if (
        ctx.transportMode === 'ws-fallback' &&
        mode === 'connecting'
      ) {
        mode = 'ws-fallback';
      }
    }

    this.callbacks.onTransportChange?.(
      mode,
      minLatency ?? this.signaling.getSignalingRttMs(),
    );
  }
}
