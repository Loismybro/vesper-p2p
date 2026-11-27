import type { PeerId } from '../types/protocol';
import type {
  ExtendedClientSignalMessage,
  ExtendedServerSignalMessage,
  ServerConnectionStatus,
  WireDataChannelMessage,
} from '../types/vesper';

const WAKING_DELAY_MS = 2200;
const PING_INTERVAL_MS = 25_000;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15_000;
const MAX_CONNECTING_QUEUE = 64;

export type SignalingMessageType = ExtendedServerSignalMessage['type'];
export type SignalingMessageOfType<T extends SignalingMessageType> = Extract<
  ExtendedServerSignalMessage,
  { type: T }
>;

export class SignalingClient {
  private ws: WebSocket | null = null;
  private status: ServerConnectionStatus = 'idle';
  private explicitClose = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private wakingTimer: number | null = null;
  private pingTimer: number | null = null;
  private customUrl?: string;
  private pendingQueue: ExtendedClientSignalMessage[] = [];
  private connectWaiters: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
  }> = [];

  private statusListeners = new Set<(status: ServerConnectionStatus) => void>();
  private anyListeners = new Set<(msg: ExtendedServerSignalMessage) => void>();
  private typedListeners = new Map<
    SignalingMessageType,
    Set<(msg: ExtendedServerSignalMessage) => void>
  >();
  private openListeners = new Set<() => void>();
  private closeListeners = new Set<(ev: CloseEvent) => void>();
  private lastPongRttMs: number | null = null;

  constructor(wsUrl?: string) {
    this.customUrl = wsUrl;
  }

  public getStatus(): ServerConnectionStatus {
    return this.status;
  }

  public getSignalingRttMs(): number | null {
    return this.lastPongRttMs;
  }

  public isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private resolveWsUrl(): string {
    if (this.customUrl) return this.customUrl;
    if (typeof window === 'undefined') return 'ws://localhost:3000/ws';
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${window.location.host}/ws`;
  }

  private setStatus(next: ServerConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const cb of this.statusListeners) {
      try {
        cb(next);
      } catch {
        // Isolate subscriber errors
      }
    }
  }

  private clearTimers(): void {
    if (this.wakingTimer !== null) {
      window.clearTimeout(this.wakingTimer);
      this.wakingTimer = null;
    }
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startWakingTimer(): void {
    if (this.wakingTimer !== null) {
      window.clearTimeout(this.wakingTimer);
    }
    this.wakingTimer = window.setTimeout(() => {
      this.wakingTimer = null;
      if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
        this.setStatus('waking');
      }
    }, WAKING_DELAY_MS);
  }

  private startPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
    }
    this.pingTimer = window.setInterval(() => {
      if (this.isOpen()) {
        this.sendSignal({ type: 'room:ping', sentAt: Date.now() });
      }
    }, PING_INTERVAL_MS);
  }

  private scheduleReconnect(): void {
    if (this.explicitClose || this.reconnectTimer !== null) return;
    const exp = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** this.reconnectAttempt);
    const jitter = Math.floor(Math.random() * 400);
    const delay = exp + jitter;
    this.reconnectAttempt += 1;
    this.setStatus('reconnecting');

    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.explicitClose) {
        this.openSocket();
      }
    }, delay);
  }

  private flushPendingQueue(): void {
    if (!this.isOpen() || this.pendingQueue.length === 0) return;
    const toSend = this.pendingQueue.splice(0, this.pendingQueue.length);
    for (const msg of toSend) {
      try {
        this.ws!.send(JSON.stringify(msg));
      } catch {
        // Ignore send errors during closing transition
      }
    }
  }

  private openSocket(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const url = this.resolveWsUrl();
    this.setStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');
    this.startWakingTimer();

    const socket = new WebSocket(url);
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket) return;
      if (this.wakingTimer !== null) {
        window.clearTimeout(this.wakingTimer);
        this.wakingTimer = null;
      }
      this.reconnectAttempt = 0;
      this.setStatus('connected');
      this.startPingLoop();
      this.flushPendingQueue();

      const waiters = this.connectWaiters.splice(0, this.connectWaiters.length);
      for (const w of waiters) {
        w.resolve();
      }

      for (const cb of this.openListeners) {
        try {
          cb();
        } catch {
          // Isolate listener errors
        }
      }
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket || typeof event.data !== 'string') return;
      let parsed: ExtendedServerSignalMessage;
      try {
        parsed = JSON.parse(event.data) as ExtendedServerSignalMessage;
      } catch {
        return;
      }
      if (!parsed || typeof parsed.type !== 'string') return;

      if (parsed.type === 'room:pong' && typeof parsed.sentAt === 'number') {
        this.lastPongRttMs = Math.max(0, Date.now() - parsed.sentAt);
      }

      const typedSet = this.typedListeners.get(parsed.type);
      if (typedSet) {
        for (const cb of typedSet) {
          try {
            cb(parsed);
          } catch {
            // Isolate listener errors
          }
        }
      }

      for (const cb of this.anyListeners) {
        try {
          cb(parsed);
        } catch {
          // Isolate listener errors
        }
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect cleanly
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.ws = null;
      if (this.wakingTimer !== null) {
        window.clearTimeout(this.wakingTimer);
        this.wakingTimer = null;
      }
      if (this.pingTimer !== null) {
        window.clearInterval(this.pingTimer);
        this.pingTimer = null;
      }

      for (const cb of this.closeListeners) {
        try {
          cb(ev);
        } catch {
          // Isolate listener errors
        }
      }

      if (this.explicitClose) {
        this.setStatus('disconnected');
        const waiters = this.connectWaiters.splice(0, this.connectWaiters.length);
        for (const w of waiters) {
          w.reject(new Error('Signaling disconnected'));
        }
      } else {
        this.scheduleReconnect();
      }
    };
  }

  public connect(): Promise<void> {
    this.explicitClose = false;
    if (this.isOpen()) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      this.connectWaiters.push({ resolve, reject });
      if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.openSocket();
      }
    });
  }

  public disconnect(): void {
    this.explicitClose = true;
    this.clearTimers();
    this.pendingQueue = [];
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      try {
        socket.close(1000, 'client_disconnect');
      } catch {
        // Ignore close errors
      }
    }
    const waiters = this.connectWaiters.splice(0, this.connectWaiters.length);
    for (const w of waiters) {
      w.reject(new Error('Signaling disconnected'));
    }
    this.setStatus('disconnected');
  }

  public sendSignal(msg: ExtendedClientSignalMessage): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(msg));
        return true;
      } catch {
        return false;
      }
    }

    if (
      !this.explicitClose &&
      msg.type !== 'room:ping' &&
      this.ws &&
      this.ws.readyState === WebSocket.CONNECTING
    ) {
      if (this.pendingQueue.length < MAX_CONNECTING_QUEUE) {
        this.pendingQueue.push(msg);
      }
      return true;
    }

    return false;
  }

  public sendRelay(envelope: WireDataChannelMessage, targetPeerId?: PeerId): boolean {
    return this.sendSignal({
      type: 'signal:relay',
      targetPeerId,
      envelope,
    });
  }

  public onStatusChange(cb: (status: ServerConnectionStatus) => void): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  public onMessage<T extends SignalingMessageType>(
    type: T,
    cb: (msg: SignalingMessageOfType<T>) => void,
  ): () => void {
    let set = this.typedListeners.get(type);
    if (!set) {
      set = new Set();
      this.typedListeners.set(type, set);
    }
    const wrapped = cb as (msg: ExtendedServerSignalMessage) => void;
    set.add(wrapped);
    return () => {
      set?.delete(wrapped);
    };
  }

  public onAnyMessage(cb: (msg: ExtendedServerSignalMessage) => void): () => void {
    this.anyListeners.add(cb);
    return () => {
      this.anyListeners.delete(cb);
    };
  }

  public onOpen(cb: () => void): () => void {
    this.openListeners.add(cb);
    return () => {
      this.openListeners.delete(cb);
    };
  }

  public onClose(cb: (ev: CloseEvent) => void): () => void {
    this.closeListeners.add(cb);
    return () => {
      this.closeListeners.delete(cb);
    };
  }
}
