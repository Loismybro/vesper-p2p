import crypto from 'node:crypto';
import type http from 'node:http';
import { nanoid } from 'nanoid';
import { WebSocket, WebSocketServer } from 'ws';
import { getIceServers } from './iceConfig.js';
import {
  DEFAULT_MAX_PEERS,
  PROTOCOL_VERSION,
  type ClientSignalMessage,
  type DeviceHint,
  type PeerId,
  type PeerInfo,
  type PeerMediaState,
  type RoomCode,
  type RoomWelcomeSignal,
  type ServerSignalMessage,
  type SignalErrorCode,
} from './protocol.js';

const ROOM_CODE_PATTERN = /^[A-Z0-9]{4,12}$/;
const ROOM_GRACE_PERIOD_MS = 60_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const MAX_WS_PAYLOAD_BYTES = 2 * 1024 * 1024;
const MAX_DISPLAY_NAME_LEN = 32;
const MAX_PEER_ID_LEN = 64;

const VALID_DEVICE_HINTS = new Set<DeviceHint>([
  'desktop',
  'ipad',
  'mobile',
  'unknown',
]);

interface ConnectedPeer {
  ws: WebSocket;
  info: PeerInfo;
}

interface RoomState {
  roomCode: RoomCode;
  hostPeerId: PeerId;
  maxPeers: number;
  locked: boolean;
  peers: Map<PeerId, ConnectedPeer>;
  knownPeerIds: Set<PeerId>;
  graceTimer: ReturnType<typeof setTimeout> | null;
}

interface SocketSession {
  roomCode: RoomCode;
  peerId: PeerId;
}

interface SocketHealth {
  isAlive: boolean;
  timedOut: boolean;
}

export interface SignalingController {
  wss: WebSocketServer;
  getActiveRoomCount: () => number;
  close: () => void;
}

function createDefaultMediaState(): PeerMediaState {
  return {
    audioEnabled: false,
    videoEnabled: false,
    screenSharing: false,
    speaking: false,
    deafened: false,
  };
}

function sanitizeDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Guest';
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  if (!trimmed) return 'Guest';
  return trimmed.slice(0, MAX_DISPLAY_NAME_LEN);
}

function sanitizePeerId(raw: unknown): PeerId {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && trimmed.length <= MAX_PEER_ID_LEN) {
      return trimmed;
    }
  }
  return nanoid(12);
}

function sanitizeDeviceHint(raw: unknown): DeviceHint {
  if (typeof raw === 'string' && VALID_DEVICE_HINTS.has(raw as DeviceHint)) {
    return raw as DeviceHint;
  }
  return 'unknown';
}

function normalizeRoomCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toUpperCase();
  if (!ROOM_CODE_PATTERN.test(normalized)) return null;
  return normalized;
}

function generateNumericRoomCode(existingRooms: ReadonlyMap<RoomCode, RoomState>): RoomCode {
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = crypto.randomInt(100_000, 1_000_000).toString();
    if (!existingRooms.has(code)) {
      return code;
    }
  }
  // Fallback in the unlikely event of dense random collisions
  for (let codeNum = 100_000; codeNum <= 999_999; codeNum++) {
    const code = codeNum.toString();
    if (!existingRooms.has(code)) {
      return code;
    }
  }
  return crypto.randomInt(100_000, 1_000_000).toString();
}

function sendJson(ws: WebSocket, message: ServerSignalMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(message));
}

function sendError(ws: WebSocket, code: SignalErrorCode, message: string): void {
  sendJson(ws, { type: 'room:error', code, message });
}

function broadcastToRoom(
  room: RoomState,
  message: ServerSignalMessage,
  excludePeerId?: PeerId,
): void {
  const encoded = JSON.stringify(message);
  for (const [peerId, peer] of room.peers) {
    if (excludePeerId && peerId === excludePeerId) continue;
    if (peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(encoded);
    }
  }
}

function clampMaxPeers(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_MAX_PEERS;
  }
  const rounded = Math.floor(raw);
  return Math.min(Math.max(rounded, 2), 32);
}

function mergeMediaPatch(
  current: PeerMediaState,
  patch: Partial<PeerMediaState>,
): PeerMediaState {
  const next: PeerMediaState = { ...current };
  if (typeof patch.audioEnabled === 'boolean') next.audioEnabled = patch.audioEnabled;
  if (typeof patch.videoEnabled === 'boolean') next.videoEnabled = patch.videoEnabled;
  if (typeof patch.screenSharing === 'boolean') next.screenSharing = patch.screenSharing;
  if (typeof patch.speaking === 'boolean') next.speaking = patch.speaking;
  if (typeof patch.deafened === 'boolean') next.deafened = patch.deafened;
  return next;
}

/**
 * Attaches the Vesper WebSocket signaling server at path `/ws` on the provided HTTP server.
 * Ephemeral only: manages room membership, WebRTC SDP/ICE forwarding, and ephemeral
 * `signal:relay` envelopes without persisting any chat messages on the server.
 */
export function setupSignaling(server: http.Server): SignalingController {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  const rooms = new Map<RoomCode, RoomState>();
  const socketSessionMap = new Map<WebSocket, SocketSession>();
  const socketHealthMap = new WeakMap<WebSocket, SocketHealth>();

  const clearRoomGraceTimer = (room: RoomState): void => {
    if (room.graceTimer) {
      clearTimeout(room.graceTimer);
      room.graceTimer = null;
    }
  };

  const scheduleRoomGraceCleanup = (room: RoomState): void => {
    clearRoomGraceTimer(room);
    if (room.peers.size > 0) return;

    room.graceTimer = setTimeout(() => {
      const current = rooms.get(room.roomCode);
      if (current && current.peers.size === 0) {
        rooms.delete(room.roomCode);
      }
    }, ROOM_GRACE_PERIOD_MS);
  };

  const removePeerFromRoom = (
    roomCode: RoomCode,
    peerId: PeerId,
    reason: 'left' | 'timeout' | 'closed',
  ): void => {
    const room = rooms.get(roomCode);
    if (!room) return;

    const existing = room.peers.get(peerId);
    if (!existing) return;

    room.peers.delete(peerId);
    if (socketSessionMap.get(existing.ws)?.peerId === peerId) {
      socketSessionMap.delete(existing.ws);
    }

    let newHostPeerId: PeerId | undefined;
    if (room.hostPeerId === peerId && room.peers.size > 0) {
      const nextHost = room.peers.values().next().value;
      if (nextHost) {
        nextHost.info.role = 'host';
        room.hostPeerId = nextHost.info.peerId;
        newHostPeerId = nextHost.info.peerId;
      }
    }

    if (room.peers.size > 0) {
      broadcastToRoom(room, {
        type: 'room:peer-left',
        peerId,
        reason,
        ...(newHostPeerId ? { newHostPeerId } : {}),
      });
    } else {
      scheduleRoomGraceCleanup(room);
    }
  };

  const detachSocketFromCurrentRoom = (
    ws: WebSocket,
    reason: 'left' | 'timeout' | 'closed',
  ): void => {
    const session = socketSessionMap.get(ws);
    if (!session) return;

    socketSessionMap.delete(ws);
    const room = rooms.get(session.roomCode);
    if (!room) return;

    const activePeer = room.peers.get(session.peerId);
    // Only remove if this socket is still the active socket for that peerId
    if (!activePeer || activePeer.ws !== ws) {
      return;
    }

    removePeerFromRoom(session.roomCode, session.peerId, reason);
  };

  const enterRoom = async (
    ws: WebSocket,
    room: RoomState,
    rawDisplayName: unknown,
    rawPeerId: unknown,
    rawDeviceHint: unknown,
  ): Promise<void> => {
    const peerId = sanitizePeerId(rawPeerId);
    const displayName = sanitizeDisplayName(rawDisplayName);
    const deviceHint = sanitizeDeviceHint(rawDeviceHint);

    // If this socket belonged to another room, leave the old room first
    const priorSession = socketSessionMap.get(ws);
    if (priorSession && (priorSession.roomCode !== room.roomCode || priorSession.peerId !== peerId)) {
      detachSocketFromCurrentRoom(ws, 'left');
    }

    clearRoomGraceTimer(room);

    const existingPeer = room.peers.get(peerId);
    if (existingPeer) {
      // Same peerId reconnecting: swap stale socket cleanly without ghost leave/join
      const staleWs = existingPeer.ws;
      if (staleWs !== ws) {
        socketSessionMap.delete(staleWs);
        try {
          if (
            staleWs.readyState === WebSocket.OPEN ||
            staleWs.readyState === WebSocket.CONNECTING
          ) {
            staleWs.close(4001, 'Replaced by reconnected session');
          }
        } catch {
          // Ignore errors closing stale sockets
        }
      }

      const nameChanged = existingPeer.info.displayName !== displayName;
      existingPeer.ws = ws;
      existingPeer.info.displayName = displayName;
      existingPeer.info.deviceHint = deviceHint;
      existingPeer.info.role = room.hostPeerId === peerId ? 'host' : 'guest';
      socketSessionMap.set(ws, { roomCode: room.roomCode, peerId });

      if (nameChanged) {
        broadcastToRoom(
          room,
          {
            type: 'room:peer-updated',
            peerId,
            displayName,
          },
          peerId,
        );
      }
    } else {
      if (room.locked && !room.knownPeerIds.has(peerId)) {
        sendError(ws, 'ROOM_LOCKED', 'Room is locked by the host');
        return;
      }

      if (room.peers.size >= room.maxPeers) {
        sendError(ws, 'ROOM_FULL', 'Room has reached its peer capacity');
        return;
      }

      const isReturningEmptyRoom = room.peers.size === 0;
      if (isReturningEmptyRoom || room.hostPeerId === peerId) {
        room.hostPeerId = peerId;
      }

      const peerInfo: PeerInfo = {
        peerId,
        displayName,
        role: room.hostPeerId === peerId ? 'host' : 'guest',
        joinedAt: Date.now(),
        media: createDefaultMediaState(),
        deviceHint,
      };

      room.peers.set(peerId, { ws, info: peerInfo });
      room.knownPeerIds.add(peerId);
      socketSessionMap.set(ws, { roomCode: room.roomCode, peerId });

      broadcastToRoom(
        room,
        {
          type: 'room:peer-joined',
          peer: peerInfo,
        },
        peerId,
      );
    }

    const iceServers = await getIceServers();
    // Guard against socket closing or being replaced while awaiting ICE config
    const activeAfterAwait = room.peers.get(peerId);
    if (!activeAfterAwait || activeAfterAwait.ws !== ws || ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const remotePeers: PeerInfo[] = [];
    for (const [otherId, peer] of room.peers) {
      if (otherId === peerId) continue;
      remotePeers.push({
        ...peer.info,
        role: otherId === room.hostPeerId ? 'host' : 'guest',
      });
    }

    const welcome: RoomWelcomeSignal = {
      type: 'room:welcome',
      protocolVersion: PROTOCOL_VERSION,
      roomCode: room.roomCode,
      selfPeerId: peerId,
      hostPeerId: room.hostPeerId,
      peers: remotePeers,
      iceServers,
      locked: room.locked,
      serverTime: Date.now(),
    };
    sendJson(ws, welcome);
  };

  const handleRoomCreate = async (
    ws: WebSocket,
    msg: Extract<ClientSignalMessage, { type: 'room:create' }>,
  ): Promise<void> => {
    const hasExplicitCode =
      typeof msg.roomCode === 'string' && msg.roomCode.trim().length > 0;

    let roomCode: RoomCode;
    if (hasExplicitCode) {
      const normalized = normalizeRoomCode(msg.roomCode);
      if (!normalized) {
        sendError(
          ws,
          'INVALID_ROOM_CODE',
          'Room code must be 4-12 alphanumeric characters',
        );
        return;
      }
      roomCode = normalized;
    } else {
      roomCode = generateNumericRoomCode(rooms);
    }

    let room = rooms.get(roomCode);
    if (!room) {
      const initialPeerId = sanitizePeerId(msg.peerId);
      room = {
        roomCode,
        hostPeerId: initialPeerId,
        maxPeers: clampMaxPeers(msg.maxPeers),
        locked: false,
        peers: new Map(),
        knownPeerIds: new Set(),
        graceTimer: null,
      };
      rooms.set(roomCode, room);
      await enterRoom(ws, room, msg.displayName, initialPeerId, msg.deviceHint);
      return;
    }

    await enterRoom(ws, room, msg.displayName, msg.peerId, msg.deviceHint);
  };

  const handleRoomJoin = async (
    ws: WebSocket,
    msg: Extract<ClientSignalMessage, { type: 'room:join' }>,
  ): Promise<void> => {
    const roomCode = normalizeRoomCode(msg.roomCode);
    if (!roomCode) {
      sendError(
        ws,
        'INVALID_ROOM_CODE',
        'Room code must be 4-12 alphanumeric characters',
      );
      return;
    }

    const room = rooms.get(roomCode);
    if (!room) {
      sendError(ws, 'ROOM_NOT_FOUND', `Room ${roomCode} does not exist or has expired`);
      return;
    }

    await enterRoom(ws, room, msg.displayName, msg.peerId, msg.deviceHint);
  };

  const getSessionRoomAndPeer = (
    ws: WebSocket,
  ): { room: RoomState; peer: ConnectedPeer; peerId: PeerId } | null => {
    const session = socketSessionMap.get(ws);
    if (!session) {
      sendError(ws, 'INVALID_MESSAGE', 'Join or create a room first');
      return null;
    }

    const room = rooms.get(session.roomCode);
    if (!room) {
      socketSessionMap.delete(ws);
      sendError(ws, 'ROOM_NOT_FOUND', 'Room no longer exists');
      return null;
    }

    const peer = room.peers.get(session.peerId);
    if (!peer || peer.ws !== ws) {
      sendError(ws, 'PEER_NOT_FOUND', 'Active peer session not found');
      return null;
    }

    return { room, peer, peerId: session.peerId };
  };

  const handleMessage = async (ws: WebSocket, rawData: string): Promise<void> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      sendError(ws, 'INVALID_MESSAGE', 'Malformed JSON payload');
      return;
    }

    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
      sendError(ws, 'INVALID_MESSAGE', 'Message must be a JSON object with a string type');
      return;
    }

    const msg = parsed as ClientSignalMessage;

    switch (msg.type) {
      case 'room:ping': {
        sendJson(ws, {
          type: 'room:pong',
          sentAt: typeof msg.sentAt === 'number' ? msg.sentAt : Date.now(),
          serverTime: Date.now(),
        });
        return;
      }

      case 'room:create': {
        await handleRoomCreate(ws, msg);
        return;
      }

      case 'room:join': {
        await handleRoomJoin(ws, msg);
        return;
      }

      case 'room:leave': {
        detachSocketFromCurrentRoom(ws, 'left');
        return;
      }

      case 'room:lock': {
        const ctx = getSessionRoomAndPeer(ws);
        if (!ctx) return;

        if (ctx.room.hostPeerId !== ctx.peerId) {
          sendError(ws, 'HOST_ONLY', 'Only the room host can lock or unlock the room');
          return;
        }

        ctx.room.locked = Boolean(msg.locked);
        broadcastToRoom(ctx.room, {
          type: 'room:locked',
          locked: ctx.room.locked,
          byPeerId: ctx.peerId,
        });
        return;
      }

      case 'peer:update': {
        const ctx = getSessionRoomAndPeer(ws);
        if (!ctx) return;

        const mediaPatch =
          msg.media && typeof msg.media === 'object' ? msg.media : undefined;
        if (mediaPatch) {
          ctx.peer.info.media = mergeMediaPatch(ctx.peer.info.media, mediaPatch);
        }

        let updatedName: string | undefined;
        if (typeof msg.displayName === 'string' && msg.displayName.trim().length > 0) {
          updatedName = sanitizeDisplayName(msg.displayName);
          ctx.peer.info.displayName = updatedName;
        }

        broadcastToRoom(
          ctx.room,
          {
            type: 'room:peer-updated',
            peerId: ctx.peerId,
            ...(mediaPatch ? { media: mediaPatch } : {}),
            ...(updatedName ? { displayName: updatedName } : {}),
          },
          ctx.peerId,
        );
        return;
      }

      case 'signal:offer': {
        const ctx = getSessionRoomAndPeer(ws);
        if (!ctx) return;
        if (typeof msg.targetPeerId !== 'string' || !msg.sdp) {
          sendError(ws, 'INVALID_MESSAGE', 'signal:offer requires targetPeerId and sdp');
          return;
        }

        const target = ctx.room.peers.get(msg.targetPeerId);
        if (!target) {
          sendError(ws, 'PEER_NOT_FOUND', 'Target peer is not connected');
          return;
        }

        sendJson(target.ws, {
          type: 'signal:offer',
          fromPeerId: ctx.peerId,
          sdp: msg.sdp,
        });
        return;
      }

      case 'signal:answer': {
        const ctx = getSessionRoomAndPeer(ws);
        if (!ctx) return;
        if (typeof msg.targetPeerId !== 'string' || !msg.sdp) {
          sendError(ws, 'INVALID_MESSAGE', 'signal:answer requires targetPeerId and sdp');
          return;
        }

        const target = ctx.room.peers.get(msg.targetPeerId);
        if (!target) {
          sendError(ws, 'PEER_NOT_FOUND', 'Target peer is not connected');
          return;
        }

        sendJson(target.ws, {
          type: 'signal:answer',
          fromPeerId: ctx.peerId,
          sdp: msg.sdp,
        });
        return;
      }

      case 'signal:ice': {
        const ctx = getSessionRoomAndPeer(ws);
        if (!ctx) return;
        if (typeof msg.targetPeerId !== 'string' || !msg.candidate) {
          sendError(ws, 'INVALID_MESSAGE', 'signal:ice requires targetPeerId and candidate');
          return;
        }

        const target = ctx.room.peers.get(msg.targetPeerId);
        if (!target) {
          sendError(ws, 'PEER_NOT_FOUND', 'Target peer is not connected');
          return;
        }

        sendJson(target.ws, {
          type: 'signal:ice',
          fromPeerId: ctx.peerId,
          candidate: msg.candidate,
        });
        return;
      }

      case 'signal:relay': {
        const ctx = getSessionRoomAndPeer(ws);
        if (!ctx) return;
        if (msg.envelope === undefined) {
          sendError(ws, 'INVALID_MESSAGE', 'signal:relay requires an envelope');
          return;
        }

        const outbound: ServerSignalMessage = {
          type: 'signal:relay',
          fromPeerId: ctx.peerId,
          envelope: msg.envelope,
        };

        if (typeof msg.targetPeerId === 'string' && msg.targetPeerId.length > 0) {
          const target = ctx.room.peers.get(msg.targetPeerId);
          if (!target) {
            sendError(ws, 'PEER_NOT_FOUND', 'Target peer is not connected');
            return;
          }
          sendJson(target.ws, outbound);
        } else {
          broadcastToRoom(ctx.room, outbound, ctx.peerId);
        }
        return;
      }

      default: {
        sendError(ws, 'INVALID_MESSAGE', 'Unsupported signaling message type');
      }
    }
  };

  wss.on('connection', (ws) => {
    const health: SocketHealth = { isAlive: true, timedOut: false };
    socketHealthMap.set(ws, health);

    ws.on('pong', () => {
      health.isAlive = true;
    });

    ws.on('message', (data) => {
      health.isAlive = true;
      const text = typeof data === 'string' ? data : data.toString('utf8');
      void handleMessage(ws, text).catch((error) => {
        console.error('[signaling] Unhandled message error:', error);
        sendError(ws, 'INTERNAL_ERROR', 'Internal signaling error');
      });
    });

    ws.on('close', () => {
      detachSocketFromCurrentRoom(ws, health.timedOut ? 'timeout' : 'closed');
    });

    ws.on('error', (error) => {
      console.warn('[signaling] WebSocket error:', error.message);
      detachSocketFromCurrentRoom(ws, 'closed');
    });
  });

  const heartbeatInterval = setInterval(() => {
    for (const client of wss.clients) {
      const health = socketHealthMap.get(client);
      if (health && !health.isAlive) {
        health.timedOut = true;
        client.terminate();
        continue;
      }
      if (health) {
        health.isAlive = false;
      }
      if (client.readyState === WebSocket.OPEN) {
        client.ping();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
    for (const room of rooms.values()) {
      clearRoomGraceTimer(room);
    }
    rooms.clear();
    socketSessionMap.clear();
  });

  return {
    wss,
    getActiveRoomCount: () => rooms.size,
    close: () => {
      clearInterval(heartbeatInterval);
      for (const room of rooms.values()) {
        clearRoomGraceTimer(room);
      }
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close();
    },
  };
}
