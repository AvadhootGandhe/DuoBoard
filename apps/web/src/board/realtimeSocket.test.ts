import { afterEach, describe, expect, it, vi } from "vitest";
import { RealtimeSocket } from "./realtimeSocket";

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instance: FakeWebSocket | null = null;
  readyState = FakeWebSocket.CONNECTING;
  readonly frames: string[] = [];

  constructor(readonly url: string) {
    super();
    FakeWebSocket.instance = this;
  }

  send(frame: string): void {
    this.frames.push(frame);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  respond(frame: unknown): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(frame) }));
  }

  close(code = 1000): void {
    this.readyState = FakeWebSocket.CLOSED;
    const event = Object.assign(new Event("close"), { code });
    this.dispatchEvent(event);
  }
}

describe("RealtimeSocket", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeWebSocket.instance = null;
  });

  it("uses the Django Channels frame contract and resolves acknowledgements", () => {
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("window", { location: { protocol: "https:", host: "board.example", origin: "https://board.example" } });
    const socket = new RealtimeSocket("abc_room-123456789012345");
    const connected = vi.fn();
    const acknowledgement = vi.fn();
    socket.on("connect", connected).connect();

    const transport = FakeWebSocket.instance;
    expect(transport?.url).toBe("wss://board.example/ws/rooms/abc_room-123456789012345/");
    transport?.open();
    expect(connected).toHaveBeenCalledOnce();
    socket.timeout(1000).emit("room:join", { v: 1 }, acknowledgement);

    const request = JSON.parse(transport?.frames[0] ?? "{}") as { id: string; event: string; payload: unknown };
    expect(request.event).toBe("room:join");
    expect(request.payload).toEqual({ v: 1 });
    transport?.respond({ id: request.id, ack: { ok: true, participantId: "participant" } });
    expect(acknowledgement).toHaveBeenCalledWith(null, { ok: true, participantId: "participant" });
    socket.removeAllListeners();
    socket.disconnect();
  });
});
