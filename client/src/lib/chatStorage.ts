import type {
  ChatAckEvent,
  ChatDeleteEvent,
  ChatEditEvent,
  ChatEvent,
  ChatMediaPayload,
  ChatMessage,
  ChatMessageStatus,
  ChatReactionEvent,
} from '../types/protocol';
import type {
  LocalProfile,
  OutboxItem,
  RoomExportBundle,
  RoomExportMediaEntry,
  RoomSummary,
} from '../types/vesper';

const DB_NAME = 'vesper-db';
const DB_VERSION = 1;

const STORE_ROOMS = 'rooms';
const STORE_MESSAGES = 'messages';
const STORE_OUTBOX = 'outbox';
const STORE_MEDIA_BLOBS = 'mediaBlobs';

const PROFILE_STORAGE_KEY = 'vesper:local-profile';
const SYNC_CLOCK_STORAGE_PREFIX = 'vesper:sync-clocks:';

const AVATAR_PALETTE = [
  '#8b5cf6',
  '#22d3ee',
  '#ec4899',
  '#10b981',
  '#f59e0b',
  '#6366f1',
  '#14b8a6',
  '#f43f5e',
];

const STATUS_RANK: Record<ChatMessageStatus, number> = {
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

interface StoredMediaBlobRecord {
  id: string;
  blob: Blob;
  mimeType: string;
  updatedAt: number;
}

// In-memory fallback stores if IndexedDB is blocked (e.g. strict private browsing)
const memRooms = new Map<string, RoomSummary>();
const memMessages = new Map<string, ChatMessage>();
const memOutbox = new Map<string, OutboxItem>();
const memBlobs = new Map<string, StoredMediaBlobRecord>();
let memProfileFallback: LocalProfile | null = null;

// Tracks local reaction removals so stale snapshots cannot resurrect removed reactions
const removedReactionClocks = new Map<string, number>();

// Tracks latest mutation Lamport per messageId without mutating ChatMessage.lamport (creation order)
const roomSyncClocks = new Map<string, Map<string, number>>();

function getRoomSyncClockMap(roomId: string): Map<string, number> {
  let map = roomSyncClocks.get(roomId);
  if (map) return map;

  map = new Map<string, number>();
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(`${SYNC_CLOCK_STORAGE_PREFIX}${roomId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, number>;
        if (parsed && typeof parsed === 'object') {
          for (const [msgId, clock] of Object.entries(parsed)) {
            if (typeof clock === 'number' && Number.isFinite(clock)) {
              map.set(msgId, clock);
            }
          }
        }
      }
    }
  } catch {
    // Ignore private browsing errors
  }
  roomSyncClocks.set(roomId, map);
  return map;
}

function persistRoomSyncClocks(roomId: string, map: Map<string, number>): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const obj: Record<string, number> = {};
      for (const [k, v] of map.entries()) obj[k] = v;
      window.localStorage.setItem(
        `${SYNC_CLOCK_STORAGE_PREFIX}${roomId}`,
        JSON.stringify(obj),
      );
    }
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

export function recordMessageSyncLamport(
  roomId: string,
  messageId: string,
  lamport: number,
): void {
  if (!roomId || !messageId || !Number.isFinite(lamport)) return;
  const map = getRoomSyncClockMap(roomId);
  const prev = map.get(messageId) ?? 0;
  if (lamport > prev) {
    map.set(messageId, lamport);
    persistRoomSyncClocks(roomId, map);
  }
}

export function getMessageSyncLamport(msg: ChatMessage): number {
  const recorded = getRoomSyncClockMap(msg.roomId).get(msg.id) ?? 0;
  return Math.max(msg.lamport, recorded);
}

export function getMaxRoomSyncLamport(
  roomId: string,
  messages: ChatMessage[],
): number {
  let max = 0;
  for (const m of messages) {
    if (m.lamport > max) max = m.lamport;
  }
  for (const clock of getRoomSyncClockMap(roomId).values()) {
    if (clock > max) max = clock;
  }
  return max;
}

function clearRoomSyncClocks(roomId: string): void {
  roomSyncClocks.delete(roomId);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(`${SYNC_CLOCK_STORAGE_PREFIX}${roomId}`);
    }
  } catch {
    // Ignore
  }
}

// Object URL cache for saved media blobs
const objectUrlCache = new Map<string, string>();

let dbPromise: Promise<IDBDatabase | null> | null = null;
let idbUnavailable = false;

function generateId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function pickRandomColor(): string {
  return AVATAR_PALETTE[Math.floor(Math.random() * AVATAR_PALETTE.length)] ?? '#8b5cf6';
}

function createDefaultProfile(): LocalProfile {
  const peerId = generateId('peer');
  const shortTag = peerId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || '0001';
  return {
    peerId,
    displayName: `Guest ${shortTag}`,
    avatarColor: pickRandomColor(),
    saveHistoryLocally: true,
    soundEnabled: true,
  };
}

export function loadLocalProfile(): LocalProfile {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(PROFILE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalProfile>;
        if (parsed && typeof parsed.peerId === 'string' && parsed.peerId.trim()) {
          const normalized: LocalProfile = {
            peerId: parsed.peerId,
            displayName:
              typeof parsed.displayName === 'string' && parsed.displayName.trim()
                ? parsed.displayName.trim()
                : createDefaultProfile().displayName,
            avatarColor:
              typeof parsed.avatarColor === 'string' && parsed.avatarColor
                ? parsed.avatarColor
                : pickRandomColor(),
            saveHistoryLocally:
              typeof parsed.saveHistoryLocally === 'boolean'
                ? parsed.saveHistoryLocally
                : true,
            soundEnabled:
              typeof parsed.soundEnabled === 'boolean' ? parsed.soundEnabled : true,
          };
          memProfileFallback = normalized;
          return normalized;
        }
      }
      const created = createDefaultProfile();
      saveLocalProfile(created);
      return created;
    }
  } catch {
    // Private browsing or blocked storage fallback
  }
  if (!memProfileFallback) {
    memProfileFallback = createDefaultProfile();
  }
  return memProfileFallback;
}

export function saveLocalProfile(profile: LocalProfile): void {
  memProfileFallback = profile;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    }
  } catch {
    // Ignore storage quota / private browsing errors
  }
}

async function openDb(): Promise<IDBDatabase | null> {
  if (idbUnavailable) return null;
  if (typeof indexedDB === 'undefined') {
    idbUnavailable = true;
    return null;
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;

        if (!db.objectStoreNames.contains(STORE_ROOMS)) {
          const roomStore = db.createObjectStore(STORE_ROOMS, { keyPath: 'roomCode' });
          roomStore.createIndex('byUpdated', 'updatedAt', { unique: false });
        }

        if (!db.objectStoreNames.contains(STORE_MESSAGES)) {
          const msgStore = db.createObjectStore(STORE_MESSAGES, { keyPath: 'id' });
          msgStore.createIndex('byRoom', 'roomId', { unique: false });
          msgStore.createIndex('byRoomTime', ['roomId', 'lamport', 'createdAt'], {
            unique: false,
          });
        }

        if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
          const outboxStore = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
          outboxStore.createIndex('byRoom', 'roomId', { unique: false });
        }

        if (!db.objectStoreNames.contains(STORE_MEDIA_BLOBS)) {
          db.createObjectStore(STORE_MEDIA_BLOBS, { keyPath: 'id' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        idbUnavailable = true;
        dbPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        resolve(null);
      };
    } catch {
      idbUnavailable = true;
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbTransactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function cloneReactions(
  reactions?: Record<string, string[]>,
): Record<string, string[]> | undefined {
  if (!reactions) return undefined;
  const out: Record<string, string[]> = {};
  for (const [emoji, peers] of Object.entries(reactions)) {
    if (Array.isArray(peers) && peers.length > 0) {
      out[emoji] = Array.from(new Set(peers));
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function mergeReactions(
  existing: ChatMessage,
  incoming: ChatMessage,
): Record<string, string[]> | undefined {
  const merged = new Map<string, Set<string>>();
  const addFrom = (src: ChatMessage) => {
    if (!src.reactions) return;
    for (const [emoji, peers] of Object.entries(src.reactions)) {
      if (!Array.isArray(peers)) continue;
      for (const peerId of peers) {
        const key = `${existing.id}::${emoji}::${peerId}`;
        const removedAt = removedReactionClocks.get(key);
        if (removedAt !== undefined && getMessageSyncLamport(src) <= removedAt) {
          continue;
        }
        let set = merged.get(emoji);
        if (!set) {
          set = new Set<string>();
          merged.set(emoji, set);
        }
        set.add(peerId);
      }
    }
  };

  addFrom(existing);
  addFrom(incoming);

  if (merged.size === 0) return undefined;
  const result: Record<string, string[]> = {};
  for (const [emoji, set] of merged.entries()) {
    if (set.size > 0) {
      result[emoji] = Array.from(set).sort();
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function mergeMedia(
  a?: ChatMediaPayload,
  b?: ChatMediaPayload,
): ChatMediaPayload | undefined {
  if (!a && !b) return undefined;
  if (!a) return b ? { ...b } : undefined;
  if (!b) return { ...a };
  return {
    name: b.name || a.name,
    mimeType: b.mimeType || a.mimeType,
    size: b.size || a.size,
    durationMs: b.durationMs ?? a.durationMs,
    waveform: b.waveform && b.waveform.length > 0 ? b.waveform : a.waveform,
    dataUrl: b.dataUrl ?? a.dataUrl,
    transferId: b.transferId ?? a.transferId,
  };
}

export function mergeChatMessages(
  existing: ChatMessage | undefined,
  incoming: ChatMessage,
): ChatMessage {
  if (!existing) {
    return {
      ...incoming,
      reactions: cloneReactions(incoming.reactions),
      media: incoming.media ? { ...incoming.media } : undefined,
    };
  }

  const bestStatus =
    STATUS_RANK[existing.status] >= STATUS_RANK[incoming.status]
      ? existing.status
      : incoming.status;

  const creationLamport = Math.min(existing.lamport, incoming.lamport);
  const syncLamport = Math.max(
    getMessageSyncLamport(existing),
    getMessageSyncLamport(incoming),
  );
  recordMessageSyncLamport(
    existing.roomId || incoming.roomId,
    existing.id,
    syncLamport,
  );
  const deletedAt =
    existing.deletedAt || incoming.deletedAt
      ? Math.max(existing.deletedAt ?? 0, incoming.deletedAt ?? 0)
      : undefined;

  let text = existing.text;
  let editedAt = existing.editedAt;

  if (deletedAt) {
    text = undefined;
    editedAt = existing.editedAt ?? incoming.editedAt;
  } else {
    const existingEdit = existing.editedAt ?? 0;
    const incomingEdit = incoming.editedAt ?? 0;
    if (incomingEdit > existingEdit) {
      text = incoming.text;
      editedAt = incoming.editedAt;
    } else if (incomingEdit === existingEdit && incomingEdit === 0) {
      if (incoming.text !== undefined && existing.text === undefined) {
        text = incoming.text;
      }
    } else if (
      incomingEdit === existingEdit &&
      getMessageSyncLamport(incoming) > getMessageSyncLamport(existing)
    ) {
      text = incoming.text;
      editedAt = incoming.editedAt;
    }
  }

  return {
    id: existing.id,
    roomId: existing.roomId || incoming.roomId,
    senderId: existing.senderId || incoming.senderId,
    senderName: incoming.senderName || existing.senderName,
    createdAt: Math.min(existing.createdAt, incoming.createdAt),
    lamport: creationLamport,
    kind: existing.kind,
    status: bestStatus,
    text,
    replyTo: existing.replyTo ?? incoming.replyTo,
    reactions: deletedAt ? undefined : mergeReactions(existing, incoming),
    editedAt,
    deletedAt,
    media: deletedAt ? undefined : mergeMedia(existing.media, incoming.media),
  };
}

export function sortChatMessages(messages: ChatMessage[]): ChatMessage[] {
  return [...messages].sort((a, b) => {
    if (a.lamport !== b.lamport) return a.lamport - b.lamport;
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });
}

export async function saveMessage(msg: ChatMessage): Promise<ChatMessage> {
  const db = await openDb();
  if (!db) {
    const merged = mergeChatMessages(memMessages.get(msg.id), msg);
    memMessages.set(msg.id, merged);
    return merged;
  }

  const tx = db.transaction(STORE_MESSAGES, 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  const existing = await idbRequest<ChatMessage | undefined>(store.get(msg.id));
  const merged = mergeChatMessages(existing, msg);
  await idbRequest(store.put(merged));
  await idbTransactionDone(tx);
  memMessages.set(msg.id, merged);
  return merged;
}

export async function saveMessagesBatch(msgs: ChatMessage[]): Promise<ChatMessage[]> {
  if (msgs.length === 0) return [];
  const db = await openDb();
  if (!db) {
    const results: ChatMessage[] = [];
    for (const msg of msgs) {
      const merged = mergeChatMessages(memMessages.get(msg.id), msg);
      memMessages.set(msg.id, merged);
      results.push(merged);
    }
    return results;
  }

  const tx = db.transaction(STORE_MESSAGES, 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  const results: ChatMessage[] = [];

  for (const msg of msgs) {
    const existing = await idbRequest<ChatMessage | undefined>(store.get(msg.id));
    const merged = mergeChatMessages(existing, msg);
    await idbRequest(store.put(merged));
    memMessages.set(msg.id, merged);
    results.push(merged);
  }

  await idbTransactionDone(tx);
  return results;
}

export async function getRoomMessages(roomCode: string): Promise<ChatMessage[]> {
  const db = await openDb();
  if (!db) {
    const list: ChatMessage[] = [];
    for (const msg of memMessages.values()) {
      if (msg.roomId === roomCode) list.push(msg);
    }
    return sortChatMessages(list);
  }

  const tx = db.transaction(STORE_MESSAGES, 'readonly');
  const store = tx.objectStore(STORE_MESSAGES);
  const index = store.index('byRoom');
  const rows = await idbRequest<ChatMessage[]>(index.getAll(roomCode));
  await idbTransactionDone(tx);
  return sortChatMessages(rows);
}

export async function applyChatAck(event: ChatAckEvent): Promise<ChatMessage | null> {
  const db = await openDb();
  const apply = (existing?: ChatMessage): ChatMessage | null => {
    if (!existing) return null;
    if (STATUS_RANK[event.status] <= STATUS_RANK[existing.status]) {
      return existing;
    }
    return { ...existing, status: event.status };
  };

  if (!db) {
    const next = apply(memMessages.get(event.messageId));
    if (next) memMessages.set(next.id, next);
    return next;
  }

  const tx = db.transaction(STORE_MESSAGES, 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  const existing = await idbRequest<ChatMessage | undefined>(store.get(event.messageId));
  const next = apply(existing);
  if (next && next !== existing) {
    await idbRequest(store.put(next));
    memMessages.set(next.id, next);
  }
  await idbTransactionDone(tx);
  return next;
}

export async function applyChatReaction(
  event: ChatReactionEvent,
): Promise<ChatMessage | null> {
  const clockKey = `${event.messageId}::${event.emoji}::${event.peerId}`;
  if (event.action === 'remove') {
    const prev = removedReactionClocks.get(clockKey) ?? 0;
    if (event.lamport > prev) {
      removedReactionClocks.set(clockKey, event.lamport);
    }
  } else {
    const prev = removedReactionClocks.get(clockKey);
    if (prev !== undefined && event.lamport > prev) {
      removedReactionClocks.delete(clockKey);
    }
  }

  const mutate = (existing?: ChatMessage): ChatMessage | null => {
    if (!existing || existing.deletedAt) return existing ?? null;
    recordMessageSyncLamport(existing.roomId, existing.id, event.lamport);
    const reactions = cloneReactions(existing.reactions) ?? {};
    const list = new Set(reactions[event.emoji] ?? []);
    if (event.action === 'add') {
      list.add(event.peerId);
    } else {
      list.delete(event.peerId);
    }
    if (list.size > 0) {
      reactions[event.emoji] = Array.from(list).sort();
    } else {
      delete reactions[event.emoji];
    }
    return {
      ...existing,
      reactions: Object.keys(reactions).length > 0 ? reactions : undefined,
    };
  };

  const db = await openDb();
  if (!db) {
    const next = mutate(memMessages.get(event.messageId));
    if (next) memMessages.set(next.id, next);
    return next;
  }

  const tx = db.transaction(STORE_MESSAGES, 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  const existing = await idbRequest<ChatMessage | undefined>(store.get(event.messageId));
  const next = mutate(existing);
  if (next) {
    await idbRequest(store.put(next));
    memMessages.set(next.id, next);
  }
  await idbTransactionDone(tx);
  return next;
}

export async function applyChatEdit(event: ChatEditEvent): Promise<ChatMessage | null> {
  const mutate = (existing?: ChatMessage): ChatMessage | null => {
    if (!existing || existing.deletedAt) return existing ?? null;
    const prevEdited = existing.editedAt ?? 0;
    const prevSyncLamport = getMessageSyncLamport(existing);
    if (event.editedAt < prevEdited && event.lamport <= prevSyncLamport) {
      return existing;
    }
    recordMessageSyncLamport(existing.roomId, existing.id, event.lamport);
    return {
      ...existing,
      text: event.text,
      editedAt: Math.max(prevEdited, event.editedAt),
    };
  };

  const db = await openDb();
  if (!db) {
    const next = mutate(memMessages.get(event.messageId));
    if (next) memMessages.set(next.id, next);
    return next;
  }

  const tx = db.transaction(STORE_MESSAGES, 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  const existing = await idbRequest<ChatMessage | undefined>(store.get(event.messageId));
  const next = mutate(existing);
  if (next) {
    await idbRequest(store.put(next));
    memMessages.set(next.id, next);
  }
  await idbTransactionDone(tx);
  return next;
}

export async function applyChatDelete(event: ChatDeleteEvent): Promise<ChatMessage | null> {
  const mutate = (existing?: ChatMessage): ChatMessage | null => {
    if (!existing) return null;
    recordMessageSyncLamport(existing.roomId, existing.id, event.lamport);
    return {
      ...existing,
      text: undefined,
      media: undefined,
      reactions: undefined,
      deletedAt: Math.max(existing.deletedAt ?? 0, event.deletedAt),
    };
  };

  const db = await openDb();
  if (!db) {
    const next = mutate(memMessages.get(event.messageId));
    if (next) memMessages.set(next.id, next);
    return next;
  }

  const tx = db.transaction(STORE_MESSAGES, 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  const existing = await idbRequest<ChatMessage | undefined>(store.get(event.messageId));
  const next = mutate(existing);
  if (next) {
    await idbRequest(store.put(next));
    memMessages.set(next.id, next);
  }
  await idbTransactionDone(tx);
  return next;
}

export async function saveMediaBlob(id: string, blob: Blob): Promise<string> {
  const record: StoredMediaBlobRecord = {
    id,
    blob,
    mimeType: blob.type || 'application/octet-stream',
    updatedAt: Date.now(),
  };
  memBlobs.set(id, record);

  const prevUrl = objectUrlCache.get(id);
  if (prevUrl) {
    URL.revokeObjectURL(prevUrl);
  }
  const objectUrl = URL.createObjectURL(blob);
  objectUrlCache.set(id, objectUrl);

  const db = await openDb();
  if (db) {
    const tx = db.transaction(STORE_MEDIA_BLOBS, 'readwrite');
    await idbRequest(tx.objectStore(STORE_MEDIA_BLOBS).put(record));
    await idbTransactionDone(tx);
  }

  return objectUrl;
}

export async function getMediaBlob(id: string): Promise<Blob | null> {
  const mem = memBlobs.get(id);
  if (mem) return mem.blob;

  const db = await openDb();
  if (!db) return null;

  const tx = db.transaction(STORE_MEDIA_BLOBS, 'readonly');
  const record = await idbRequest<StoredMediaBlobRecord | undefined>(
    tx.objectStore(STORE_MEDIA_BLOBS).get(id),
  );
  await idbTransactionDone(tx);
  if (!record?.blob) return null;
  memBlobs.set(id, record);
  return record.blob;
}

export async function getMediaBlobUrl(id: string): Promise<string | null> {
  const cached = objectUrlCache.get(id);
  if (cached) return cached;

  const blob = await getMediaBlob(id);
  if (!blob) return null;

  const url = URL.createObjectURL(blob);
  objectUrlCache.set(id, url);
  return url;
}

export async function queueOutbox(
  itemOrRoomId: OutboxItem | string,
  maybeEvent?: ChatEvent,
  maybeId?: string,
): Promise<OutboxItem> {
  const item: OutboxItem =
    typeof itemOrRoomId === 'string'
      ? {
          id: maybeId || generateId('outbox'),
          roomId: itemOrRoomId,
          createdAt: Date.now(),
          event: maybeEvent!,
        }
      : itemOrRoomId;

  memOutbox.set(item.id, item);

  const db = await openDb();
  if (db) {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    await idbRequest(tx.objectStore(STORE_OUTBOX).put(item));
    await idbTransactionDone(tx);
  }

  return item;
}

export async function getOutbox(roomCode: string): Promise<OutboxItem[]> {
  const db = await openDb();
  if (!db) {
    const items: OutboxItem[] = [];
    for (const item of memOutbox.values()) {
      if (item.roomId === roomCode) items.push(item);
    }
    return items.sort((a, b) => a.createdAt - b.createdAt);
  }

  const tx = db.transaction(STORE_OUTBOX, 'readonly');
  const index = tx.objectStore(STORE_OUTBOX).index('byRoom');
  const rows = await idbRequest<OutboxItem[]>(index.getAll(roomCode));
  await idbTransactionDone(tx);
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function clearOutboxItem(id: string): Promise<void> {
  memOutbox.delete(id);
  const db = await openDb();
  if (db) {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    await idbRequest(tx.objectStore(STORE_OUTBOX).delete(id));
    await idbTransactionDone(tx);
  }
}

export async function getRecentRooms(): Promise<RoomSummary[]> {
  const db = await openDb();
  if (!db) {
    return Array.from(memRooms.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  const tx = db.transaction(STORE_ROOMS, 'readonly');
  const rows = await idbRequest<RoomSummary[]>(tx.objectStore(STORE_ROOMS).getAll());
  await idbTransactionDone(tx);
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function upsertRoomSummary(
  summary: Partial<RoomSummary> & { roomCode: string },
): Promise<RoomSummary> {
  const now = Date.now();
  const db = await openDb();

  let existing: RoomSummary | undefined = memRooms.get(summary.roomCode);
  if (db) {
    const readTx = db.transaction(STORE_ROOMS, 'readonly');
    existing = await idbRequest<RoomSummary | undefined>(
      readTx.objectStore(STORE_ROOMS).get(summary.roomCode),
    );
    await idbTransactionDone(readTx);
  }

  const merged: RoomSummary = {
    roomCode: summary.roomCode,
    label: summary.label ?? existing?.label ?? `Room ${summary.roomCode}`,
    lastPeerName: summary.lastPeerName ?? existing?.lastPeerName,
    createdAt: existing?.createdAt ?? summary.createdAt ?? now,
    updatedAt: summary.updatedAt ?? now,
    messageCount: summary.messageCount ?? existing?.messageCount ?? 0,
    lastMessagePreview:
      summary.lastMessagePreview !== undefined
        ? summary.lastMessagePreview
        : existing?.lastMessagePreview,
    unreadCount: summary.unreadCount ?? existing?.unreadCount ?? 0,
  };

  memRooms.set(merged.roomCode, merged);

  if (db) {
    const writeTx = db.transaction(STORE_ROOMS, 'readwrite');
    await idbRequest(writeTx.objectStore(STORE_ROOMS).put(merged));
    await idbTransactionDone(writeTx);
  }

  return merged;
}

export async function deleteRoomData(
  roomCode: string,
  options: { keepRoomSummary?: boolean } = {},
): Promise<void> {
  const messages = await getRoomMessages(roomCode);
  const blobIds = new Set<string>();
  for (const msg of messages) {
    blobIds.add(msg.id);
    if (msg.media?.transferId) blobIds.add(msg.media.transferId);
  }

  for (const blobId of blobIds) {
    memBlobs.delete(blobId);
    const cachedUrl = objectUrlCache.get(blobId);
    if (cachedUrl) {
      URL.revokeObjectURL(cachedUrl);
      objectUrlCache.delete(blobId);
    }
  }

  for (const [id, msg] of memMessages.entries()) {
    if (msg.roomId === roomCode) memMessages.delete(id);
  }
  for (const [id, item] of memOutbox.entries()) {
    if (item.roomId === roomCode) memOutbox.delete(id);
  }
  if (!options.keepRoomSummary) {
    memRooms.delete(roomCode);
  }
  clearRoomSyncClocks(roomCode);

  const db = await openDb();
  if (!db) return;

  const storeNames = options.keepRoomSummary
    ? [STORE_MESSAGES, STORE_OUTBOX, STORE_MEDIA_BLOBS]
    : [STORE_ROOMS, STORE_MESSAGES, STORE_OUTBOX, STORE_MEDIA_BLOBS];

  const tx = db.transaction(storeNames, 'readwrite');

  if (!options.keepRoomSummary) {
    await idbRequest(tx.objectStore(STORE_ROOMS).delete(roomCode));
  }

  const msgStore = tx.objectStore(STORE_MESSAGES);
  const msgKeys = await idbRequest<IDBValidKey[]>(
    msgStore.index('byRoom').getAllKeys(roomCode),
  );
  for (const key of msgKeys) {
    await idbRequest(msgStore.delete(key));
  }

  const outboxStore = tx.objectStore(STORE_OUTBOX);
  const outboxKeys = await idbRequest<IDBValidKey[]>(
    outboxStore.index('byRoom').getAllKeys(roomCode),
  );
  for (const key of outboxKeys) {
    await idbRequest(outboxStore.delete(key));
  }

  const blobStore = tx.objectStore(STORE_MEDIA_BLOBS);
  for (const blobId of blobIds) {
    await idbRequest(blobStore.delete(blobId));
  }

  await idbTransactionDone(tx);
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to encode blob'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

export async function exportRoomJson(roomCode: string): Promise<string> {
  const messages = await getRoomMessages(roomCode);
  const rooms = await getRecentRooms();
  const room: RoomSummary = rooms.find((r) => r.roomCode === roomCode) ?? {
    roomCode,
    label: `Room ${roomCode}`,
    createdAt: messages[0]?.createdAt ?? Date.now(),
    updatedAt: Date.now(),
    messageCount: messages.length,
  unreadCount: 0,
  };

  const media: Record<string, RoomExportMediaEntry> = {};
  const candidateIds = new Set<string>();
  for (const msg of messages) {
    if (msg.media?.transferId) candidateIds.add(msg.media.transferId);
    if (msg.media) candidateIds.add(msg.id);
  }

  for (const mediaId of candidateIds) {
    const blob = await getMediaBlob(mediaId);
    if (blob) {
      const base64 = await blobToBase64(blob);
      media[mediaId] = {
        mimeType: blob.type || 'application/octet-stream',
        base64,
      };
    }
  }

  const bundle: RoomExportBundle = {
    version: 1,
    exportedAt: Date.now(),
    room,
    messages,
    media,
  };

  return JSON.stringify(bundle, null, 2);
}

export async function importRoomJson(
  rawJson: string,
): Promise<{ roomCode: string; importedMessages: number; importedMedia: number }> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON backup file.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Backup JSON must be an object.');
  }

  const bundle = parsed as Partial<RoomExportBundle>;
  if (
    bundle.version !== 1 ||
    !bundle.room ||
    typeof bundle.room.roomCode !== 'string' ||
    !Array.isArray(bundle.messages)
  ) {
    throw new Error('Unsupported or corrupted Vesper backup format.');
  }

  const roomCode = bundle.room.roomCode.trim().toUpperCase();
  let importedMedia = 0;

  if (bundle.media && typeof bundle.media === 'object') {
    for (const [id, entry] of Object.entries(bundle.media)) {
      if (entry && typeof entry.base64 === 'string' && entry.base64.length > 0) {
        const blob = base64ToBlob(entry.base64, entry.mimeType || 'application/octet-stream');
        await saveMediaBlob(id, blob);
        importedMedia += 1;
      }
    }
  }

  const normalizedMessages: ChatMessage[] = bundle.messages
    .filter((m): m is ChatMessage => Boolean(m && typeof m.id === 'string'))
    .map((m) => ({
      ...m,
      roomId: roomCode,
    }));

  await saveMessagesBatch(normalizedMessages);

  const allRoomMessages = await getRoomMessages(roomCode);
  const lastMsg = allRoomMessages[allRoomMessages.length - 1];

  await upsertRoomSummary({
    ...bundle.room,
    roomCode,
    messageCount: allRoomMessages.length,
    lastMessagePreview: lastMsg
      ? lastMsg.deletedAt
        ? 'Message deleted'
        : lastMsg.text || lastMsg.media?.name || lastMsg.kind
      : bundle.room.lastMessagePreview,
    updatedAt: Math.max(bundle.room.updatedAt ?? 0, Date.now()),
  });

  return {
    roomCode,
    importedMessages: normalizedMessages.length,
    importedMedia,
  };
}
