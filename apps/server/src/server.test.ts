import { afterEach, describe, expect, it } from "vitest";
import { io as createClient, type Socket as ClientSocket } from "socket.io-client";
import { isVisible, reduceDocument, SOCKET_EVENTS } from "@duoboard/shared";
import { buildServer } from "./server.js";
import type { ServerConfig } from "./config.js";

const servers: ReturnType<typeof buildServer>[] = [];
const clients: ClientSocket[] = [];
const testConfig = {
  NODE_ENV: "test",
  PORT: 3000,
  APP_ORIGIN: "http://localhost:5173",
  LOG_LEVEL: "silent",
  TRUST_PROXY: false
} satisfies ServerConfig;

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  for (const server of servers.splice(0)) await server.app.close();
});

async function connectClient(url: string): Promise<ClientSocket> {
  const client = createClient(url, {
    transports: ["websocket"],
    reconnection: false
  });
  clients.push(client);
  await new Promise<void>((resolve, reject) => {
    client.once("connect", resolve);
    client.once("connect_error", reject);
  });
  return client;
}

function emitAck<T>(client: ClientSocket, event: string, payload: unknown): Promise<T> {
  return new Promise((resolve) => client.emit(event, payload, resolve));
}

describe("DuoBoard server", () => {
  it("returns expired rather than invalid for an expired room tombstone", () => {
    const server = buildServer({ config: testConfig });
    servers.push(server);
    const created = server.rooms.create(1_000);
    if (!created) throw new Error("Room creation failed");
    const expiredAt = 1_000 + 60 * 60 * 1000;
    server.rooms.cleanup(expiredAt);
    expect(server.rooms.join(created.roomId, undefined, expiredAt)).toBe("EXPIRED_ROOM");
  });

  it("creates secure two-seat rooms and applies authorized document events", async () => {
    const server = buildServer({ config: testConfig });
    servers.push(server);
    await server.app.listen({ host: "127.0.0.1", port: 0 });
    const address = server.app.server.address();
    if (!address || typeof address === "string") throw new Error("Missing server address");
    const url = `http://127.0.0.1:${address.port}`;

    expect((await server.app.inject("/healthz")).json()).toEqual({ ok: true });
    expect((await server.app.inject({
      method: "POST",
      url: "/api/rooms",
      headers: { origin: "https://not-duoboard.example" }
    })).statusCode).toBe(403);
    const response = await server.app.inject({ method: "POST", url: "/api/rooms" });
    expect(response.statusCode).toBe(201);
    expect(response.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    const { roomId, token, inviteUrl } = response.json<{ roomId: string; token: string; inviteUrl: string }>();
    expect(roomId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(token).toHaveLength(43);
    expect(inviteUrl).toBe(`http://localhost:5173/b/${roomId}`);

    const host = await connectClient(url);
    const guest = await connectClient(url);
    const stranger = await connectClient(url);
    const strangerEvent = await emitAck<{ ok: boolean; code: string }>(
      stranger,
      SOCKET_EVENTS.drawingBegin,
      {}
    );
    expect(strangerEvent).toEqual({ ok: false, code: "NOT_JOINED" });

    const hostJoin = await emitAck<{ ok: boolean; participantId: string }>(host, SOCKET_EVENTS.roomJoin, {
      v: 1,
      roomId,
      token
    });
    expect(hostJoin.ok).toBe(true);

    expect(await emitAck(guest, SOCKET_EVENTS.roomJoin, {
      v: 2,
      roomId
    })).toEqual({ ok: false, code: "BAD_VERSION" });
    expect(await emitAck(guest, SOCKET_EVENTS.roomJoin, {
      v: 1,
      roomId,
      participantId: "spoof"
    })).toEqual({ ok: false, code: "BAD_PAYLOAD" });
    const guestJoin = await emitAck<{ ok: boolean; token: string }>(guest, SOCKET_EVENTS.roomJoin, {
      v: 1,
      roomId
    });
    expect(guestJoin.ok).toBe(true);
    expect(guestJoin.token).toHaveLength(43);

    expect(await emitAck(host, SOCKET_EVENTS.roomJoin, { v: 1, roomId, token }))
      .toEqual({ ok: false, code: "ROOM_FULL" });
    expect(await emitAck(stranger, SOCKET_EVENTS.roomJoin, { v: 1, roomId }))
      .toEqual({ ok: false, code: "ROOM_FULL" });

    const opId = "1b671a64-40d5-491e-99b0-da01ff1f3341";
    expect(await emitAck(host, SOCKET_EVENTS.drawingBegin, {
      opId,
      tool: "pencil",
      color: "#123abc",
      width: 4,
      x: 1,
      y: 2,
      participantId: guestJoin.token
    })).toEqual({ ok: false, code: "BAD_PAYLOAD" });
    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingBegin, {
      opId,
      tool: "pencil",
      color: "#123abc",
      width: 4,
      x: 1,
      y: 2
    })).ok).toBe(true);
    expect(await emitAck(guest, SOCKET_EVENTS.drawingUpdate, {
      opId,
      from: 1,
      points: [3, 4]
    })).toEqual({ ok: false, code: "NOTHING_TO_DO" });
    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingUpdate, {
      opId,
      from: 1,
      points: [3, 4]
    })).ok).toBe(true);
    expect(await emitAck(host, SOCKET_EVENTS.drawingEnd, { opId, total: 3 }))
      .toEqual({ ok: false, code: "NEEDS_PUT" });
    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingEnd, { opId, total: 2 })).ok).toBe(true);

    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingUndo, { opId })).ok).toBe(true);
    expect(server.rooms.find(roomId)?.doc.ops.get(opId)?.status).toBe("undone");
    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingRedo, { opId })).ok).toBe(true);
    expect(server.rooms.find(roomId)?.doc.ops.get(opId)?.status).toBe("committed");
    const put = {
      opId,
      tool: "pencil",
      color: "#123abc",
      width: 4,
      points: [1, 2, 3, 4, 5, 6]
    };
    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingPut, put)).ok).toBe(true);
    const updatedOp = server.rooms.find(roomId)?.doc.ops.get(opId);
    expect(updatedOp?.kind === "draw" ? updatedOp.points : undefined).toEqual(put.points);
    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingPut, put)).ok).toBe(true);

    const clearId = "7e47db58-2dc3-4a80-8d9d-44d61cf4fe05";
    expect((await emitAck<{ ok: boolean }>(guest, SOCKET_EVENTS.canvasClear, { opId: clearId })).ok).toBe(true);
    const room = server.rooms.find(roomId);
    expect(room?.doc.ops.get(clearId)?.kind).toBe("clear");
    const draw = room?.doc.ops.get(opId);
    expect(draw && room ? isVisible(room.doc, draw) : true).toBe(false);

    const activeId = "9c644a2c-f0df-44e1-9af0-25d574195346";
    expect((await emitAck<{ ok: boolean }>(host, SOCKET_EVENTS.drawingBegin, {
      opId: activeId,
      tool: "pencil",
      color: "#123abc",
      width: 4,
      x: 8,
      y: 9
    })).ok).toBe(true);
    const activeStrokeEnded = new Promise<void>((resolve) => {
      const onEnd = (op: { id: string }) => {
        if (op.id === activeId) {
          guest.off(SOCKET_EVENTS.drawingEnd, onEnd);
          resolve();
        }
      };
      guest.on(SOCKET_EVENTS.drawingEnd, onEnd);
    });
    const replacedSession = new Promise<void>((resolve) => host.once("session:replaced", resolve));
    const oldDisconnected = new Promise<void>((resolve) => host.once("disconnect", () => resolve()));
    const replacement = await connectClient(url);
    const replacementJoin = await emitAck<{ ok: boolean; participantId: string }>(
      replacement,
      SOCKET_EVENTS.roomJoin,
      { v: 1, roomId, token }
    );
    expect(replacementJoin.ok).toBe(true);
    expect(replacementJoin.participantId).toBe(hostJoin.participantId);
    await Promise.all([replacedSession, oldDisconnected, activeStrokeEnded]);
    expect(server.rooms.find(roomId)?.doc.ops.get(activeId)?.status).toBe("committed");
  });
});
