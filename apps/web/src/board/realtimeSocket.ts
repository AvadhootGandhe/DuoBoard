import { webSocketEndpoint } from "../api/endpoints";

type Listener = (payload: unknown) => void;
type AckCallback<T> = (error: Error | null, response?: T) => void;

interface PendingAck {
  timer: ReturnType<typeof setTimeout>;
  callback: AckCallback<unknown>;
}

interface WireFrame {
  id?: unknown;
  event?: unknown;
  payload?: unknown;
  ack?: unknown;
}

export class RealtimeSocket {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly pending = new Map<string, PendingAck>();
  private connection: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 250;
  private shouldReconnect = false;
  private isConnected = false;

  constructor(private readonly roomId: string) {}

  get connected(): boolean {
    return this.isConnected && this.connection?.readyState === WebSocket.OPEN;
  }

  on<T = unknown>(event: string, listener: (payload: T) => void): this {
    const listeners = this.listeners.get(event) ?? new Set<Listener>();
    listeners.add((payload) => listener(payload as T));
    this.listeners.set(event, listeners);
    return this;
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }

  connect(): void {
    this.shouldReconnect = true;
    if (this.connection && this.connection.readyState < WebSocket.CLOSING) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.open();
  }

  disconnect(): void {
    this.shouldReconnect = false;
    this.isConnected = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.connection?.close(1000, "Client closed");
    this.connection = null;
    for (const pending of this.pending.values()) clearTimeout(pending.timer);
    this.pending.clear();
  }

  emit<T = unknown>(event: string, payload: unknown, callback?: AckCallback<T>): this {
    this.send(event, payload, callback, 5000);
    return this;
  }

  timeout(milliseconds: number): {
    emit: <T = unknown>(event: string, payload: unknown, callback?: AckCallback<T>) => RealtimeSocket;
  } {
    return {
      emit: <T>(event: string, payload: unknown, callback?: AckCallback<T>) => {
        this.send(event, payload, callback, milliseconds);
        return this;
      }
    };
  }

  private open(): void {
    if (!this.shouldReconnect) return;
    try {
      const connection = new WebSocket(webSocketEndpoint(
        `/ws/rooms/${encodeURIComponent(this.roomId)}/`,
        import.meta.env.VITE_DUOBOARD_BACKEND_URL,
        window.location.origin
      ));
      this.connection = connection;
      connection.addEventListener("open", () => {
        if (this.connection !== connection || !this.shouldReconnect) return;
        this.isConnected = true;
        this.reconnectDelay = 250;
        this.dispatch("connect", undefined);
      });
      connection.addEventListener("message", (event) => this.receive(event.data));
      connection.addEventListener("error", () => {
        this.dispatch("connect_error", new Error("WebSocket connection failed"));
      });
      connection.addEventListener("close", (event) => {
        if (this.connection !== connection) return;
        this.connection = null;
        const wasConnected = this.isConnected;
        this.isConnected = false;
        this.failPending(new Error("WebSocket connection closed before acknowledgement"));
        if (!this.shouldReconnect) return;
        this.dispatch(wasConnected ? "disconnect" : "connect_error", new Error(`WebSocket closed (${event.code})`));
        this.scheduleReconnect();
      });
    } catch (cause) {
      this.dispatch("connect_error", cause instanceof Error ? cause : new Error(String(cause)));
      this.scheduleReconnect();
    }
  }

  private receive(raw: unknown): void {
    if (typeof raw !== "string") {
      this.connection?.close(1003, "Expected JSON text frame");
      return;
    }
    let frame: WireFrame;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Expected an object frame");
      }
      frame = parsed;
    } catch {
      this.connection?.close(1003, "Invalid JSON frame");
      return;
    }

    if (typeof frame.id === "string" && "ack" in frame) {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(frame.id);
      pending.callback(null, frame.ack);
      return;
    }
    if (typeof frame.event === "string") this.dispatch(frame.event, frame.payload);
    else this.connection?.close(1003, "Invalid event frame");
  }

  private send<T>(
    event: string,
    payload: unknown,
    callback: AckCallback<T> | undefined,
    timeoutMs: number
  ): void {
    if (!this.connected || !this.connection) {
      callback?.(new Error("WebSocket is not connected"));
      return;
    }
    const id = crypto.randomUUID();
    const frame = JSON.stringify({ id, event, payload });
    if (callback) {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        callback(new Error(`Timed out waiting for ${event}`));
      }, timeoutMs);
      this.pending.set(id, {
        timer,
        callback: (error, response) => callback(error, response as T | undefined)
      });
    }
    try {
      this.connection.send(frame);
    } catch (cause) {
      const pending = this.pending.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.callback(cause instanceof Error ? cause : new Error(String(cause)));
      }
    }
  }

  private failPending(error: Error): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.callback(error);
      this.pending.delete(id);
    }
  }

  private dispatch(event: string, payload: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect || this.reconnectTimer) return;
    const delay = this.reconnectDelay;
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 10_000);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, delay);
  }
}
