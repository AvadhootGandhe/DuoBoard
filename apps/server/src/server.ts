import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { Server as SocketServer, type Socket } from "socket.io";
import {
  LIMITS,
  SOCKET_EVENTS,
  beginPayloadSchema,
  clearPayloadSchema,
  createDocument,
  cursorPayloadSchema,
  emptyPayloadSchema,
  endPayloadSchema,
  joinPayloadSchema,
  opActionPayloadSchema,
  putPayloadSchema,
  reduceDocument,
  sortedVisibleOps,
  updatePayloadSchema,
  type BoardDoc,
  type ClearOp,
  type DrawOp,
  type ErrorCode
} from "@duoboard/shared";
import { SQLiteSnapshotStore, type PersistedRoom } from "./sqliteStore.js";
import { loadConfig, type ServerConfig } from "./config.js";
import { registerWebFiles } from "./webFiles.js";

type AckResult = { ok: true; [key: string]: unknown } | { ok: false; code: ErrorCode };
type AckCallback = (result: AckResult) => void;

interface ParticipantSeat {
  participantId: string;
  tokenHash: Buffer;
  socketId: string | null;
  disconnectedAt: number | null;
  releaseTimer: NodeJS.Timeout | null;
}

interface Room {
  id: string;
  createdAt: number;
  lastActivityAt: number;
  everJoined: boolean;
  seats: Array<ParticipantSeat | null>;
  doc: BoardDoc;
}

interface SocketIdentity {
  roomId?: string;
  participantId?: string;
}

interface RoomJoin {
  room: Room;
  seat: ParticipantSeat;
  token: string | null;
  replacedSocketId: string | null;
  committedOps: DrawOp[];
}

interface RateWindow {
  startedAt: number;
  count: number;
}

class FixedWindowLimiter {
  private readonly windows = new Map<string, RateWindow>();

  consume(key: string, maximum: number, durationMs: number, now = Date.now()): boolean {
    if (this.windows.size > 10_000) {
      for (const [candidate, window] of this.windows) {
        if (now - window.startedAt >= durationMs) this.windows.delete(candidate);
      }
    }
    const window = this.windows.get(key);
    if (!window || now - window.startedAt >= durationMs) {
      this.windows.set(key, { startedAt: now, count: 1 });
      return true;
    }
    if (window.count >= maximum) return false;
    window.count += 1;
    return true;
  }
}

const hashToken = (token: string): Buffer =>
  createHash("sha256").update(token, "utf8").digest();

const mintToken = (): { token: string; tokenHash: Buffer } => {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashToken(token) };
};

const matchesToken = (candidate: string, tokenHash: Buffer): boolean =>
  timingSafeEqual(hashToken(candidate), tokenHash);

const roomIsExpired = (room: Room, now: number): boolean =>
  !room.seats.some((seat) => seat !== null && seat.socketId !== null) &&
  (now - room.lastActivityAt >= LIMITS.idleRoomExpiryMs ||
    (!room.everJoined && now - room.createdAt >= LIMITS.neverJoinedExpiryMs));

const countPoints = (doc: BoardDoc): number =>
  Array.from(doc.ops.values()).reduce((total, op) =>
    total + (op.kind === "draw" ? op.points.length / 2 : 0), 0);

const serializeDoc = (doc: BoardDoc) => ({
  seq: doc.seq,
  ops: Array.from(doc.ops.values()).sort((a, b) => a.seq - b.seq),
  redo: doc.redo
});

export class RoomManager {
  private readonly rooms = new Map<string, Room>();
  private readonly dirtyRooms = new Set<string>();

  constructor(private readonly store: SQLiteSnapshotStore) {
    const now = Date.now();
    for (const saved of store.load()) {
      const room = this.restoreRoom(saved);
      if (roomIsExpired(room, now)) {
        this.expireRoom(room, now);
      } else {
        this.rooms.set(room.id, room);
      }
    }
    store.cleanupTombstones(now);
  }

  create(now = Date.now()): { roomId: string; token: string } | null {
    this.prune(now);
    if (this.rooms.size >= LIMITS.liveRoomsPerServer) return null;

    const roomId = randomBytes(16).toString("base64url");
    const { token, tokenHash } = mintToken();
    const room: Room = {
      id: roomId,
      createdAt: now,
      lastActivityAt: now,
      everJoined: false,
      seats: [{
        participantId: randomUUID(),
        tokenHash,
        socketId: null,
        disconnectedAt: null,
        releaseTimer: null
      }, null],
      doc: createDocument()
    };
    this.rooms.set(roomId, room);
    this.dirtyRooms.add(roomId);
    return { roomId, token };
  }

  join(roomId: string, token: string | undefined, now = Date.now()): RoomJoin | ErrorCode {
    const room = this.rooms.get(roomId);
    if (!room) return this.store.hasTombstone(roomId, now) ? "EXPIRED_ROOM" : "INVALID_ROOM";
    if (roomIsExpired(room, now)) {
      this.expireRoom(room, now);
      return "EXPIRED_ROOM";
    }

    let seat: ParticipantSeat | null = null;
    let newToken: string | null = null;
    let replacedSocketId: string | null = null;
    let committedOps: DrawOp[] = [];
    if (token !== undefined) {
      for (const candidate of room.seats) {
        if (candidate && matchesToken(token, candidate.tokenHash)) {
          seat = candidate;
          break;
        }
      }
      if (!seat) return "INVALID_ROOM";
    } else {
      const emptyIndex = room.seats.findIndex((candidate) => candidate === null);
      if (emptyIndex === -1) return "ROOM_FULL";
      const minted = mintToken();
      newToken = minted.token;
      seat = {
        participantId: randomUUID(),
        tokenHash: minted.tokenHash,
        socketId: null,
        disconnectedAt: null,
        releaseTimer: null
      };
      room.seats[emptyIndex] = seat;
    }

    if (seat.socketId !== null) {
      if (token === undefined) return "ROOM_FULL";
      replacedSocketId = seat.socketId;
      committedOps = this.commitActive(room, seat.participantId);
      seat.socketId = null;
    }
    if (seat.disconnectedAt !== null &&
        now - seat.disconnectedAt >= LIMITS.disconnectSeatHoldMs) {
      this.releaseSeat(room, seat);
      if (newToken !== null) return "ROOM_FULL";
      return "ROOM_FULL";
    }
    if (seat.releaseTimer) clearTimeout(seat.releaseTimer);
    seat.releaseTimer = null;
    seat.disconnectedAt = null;
    this.dirtyRooms.add(room.id);
    room.everJoined = true;
    room.lastActivityAt = now;
    return { room, seat, token: newToken, replacedSocketId, committedOps };
  }

  attach(room: Room, seat: ParticipantSeat, socketId: string): void {
    seat.socketId = socketId;
    this.dirtyRooms.add(room.id);
  }

  disconnect(room: Room, participantId: string, socketId: string, now = Date.now()): DrawOp[] {
    const seat = room.seats.find((candidate) =>
      candidate?.participantId === participantId && candidate.socketId === socketId
    );
    if (!seat) return [];
    seat.socketId = null;
    seat.disconnectedAt = now;
    const committed = this.commitActive(room, participantId);
    const timer = setTimeout(() => {
      if (seat.disconnectedAt === now) {
        this.releaseSeat(room, seat);
        this.dirtyRooms.add(room.id);
      }
    }, LIMITS.disconnectSeatHoldMs);
    timer.unref();
    seat.releaseTimer = timer;
    this.dirtyRooms.add(room.id);
    return committed;
  }

  private commitActive(room: Room, participantId: string): DrawOp[] {
    const committed: DrawOp[] = [];
    for (const op of room.doc.ops.values()) {
      if (op.kind !== "draw" || op.participantId !== participantId || op.status !== "active") continue;
      const endSeq = room.doc.seq + 1;
      const ended = { ...op, endSeq, status: "committed" as const };
      room.doc = reduceDocument(room.doc, { type: "upsert", op: ended });
      committed.push(ended);
    }
    if (committed.length) this.dirtyRooms.add(room.id);
    return committed;
  }

  find(roomId: string): Room | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    if (roomIsExpired(room, Date.now())) {
      this.expireRoom(room, Date.now());
      return null;
    }
    return room;
  }

  touch(room: Room, now = Date.now()): void {
    room.lastActivityAt = now;
    this.dirtyRooms.add(room.id);
  }

  cleanup(now = Date.now()): void {
    for (const room of this.rooms.values()) {
      if (roomIsExpired(room, now)) this.expireRoom(room, now);
    }
    this.store.cleanupTombstones(now);
  }

  flush(): void {
    for (const roomId of this.dirtyRooms) {
      const room = this.rooms.get(roomId);
      if (room) this.store.save(this.serializeRoom(room));
    }
    this.dirtyRooms.clear();
  }

  dispose(): void {
    for (const room of this.rooms.values()) {
      for (const seat of room.seats) {
        if (seat?.releaseTimer) clearTimeout(seat.releaseTimer);
      }
    }
    this.rooms.clear();
  }

  private prune(now: number): void {
    for (const room of this.rooms.values()) {
      if (roomIsExpired(room, now)) this.expireRoom(room, now);
    }
  }

  private releaseSeat(room: Room, seat: ParticipantSeat): void {
    if (seat.releaseTimer) clearTimeout(seat.releaseTimer);
    seat.releaseTimer = null;
    seat.disconnectedAt = null;
    const index = room.seats.indexOf(seat);
    if (index >= 0) room.seats[index] = null;
  }

  private expireRoom(room: Room, now: number): void {
    for (const seat of room.seats) {
      if (seat?.releaseTimer) clearTimeout(seat.releaseTimer);
    }
    this.rooms.delete(room.id);
    this.dirtyRooms.delete(room.id);
    this.store.remove(room.id);
    this.store.tombstone(room.id, now + LIMITS.tombstoneExpiryMs);
  }

  private restoreRoom(saved: PersistedRoom): Room {
    return {
      id: saved.id,
      createdAt: saved.createdAt,
      lastActivityAt: saved.lastActivityAt,
      everJoined: saved.everJoined,
      seats: saved.seats.map((seat) => seat ? {
        participantId: seat.participantId,
        tokenHash: Buffer.from(seat.tokenHash, "hex"),
        socketId: null,
        disconnectedAt: null,
        releaseTimer: null
      } : null),
      doc: {
        seq: saved.doc.seq,
        ops: new Map(saved.doc.ops.map((op) => [op.id, op])),
        redo: saved.doc.redo
      }
    };
  }

  private serializeRoom(room: Room): PersistedRoom {
    return {
      id: room.id,
      createdAt: room.createdAt,
      lastActivityAt: room.lastActivityAt,
      everJoined: room.everJoined,
      seats: room.seats.map((seat) => seat ? {
        participantId: seat.participantId,
        tokenHash: seat.tokenHash.toString("hex")
      } : null),
      doc: {
        seq: room.doc.seq,
        ops: Array.from(room.doc.ops.values()),
        redo: room.doc.redo
      }
    };
  }
}

const socketIdentity = (socket: Socket): SocketIdentity =>
  socket.data as SocketIdentity;

const callbackFor = (callback: unknown): AckCallback | null =>
  typeof callback === "function" ? callback as AckCallback : null;

const sendAck = (callback: AckCallback | null, result: AckResult): void => {
  callback?.(result);
};

const takeSocketRate = (
  limiter: FixedWindowLimiter,
  socket: Socket,
  maximum: number,
  durationMs: number
): boolean => limiter.consume(`${socket.id}:${maximum}`, maximum, durationMs);

const authFailure = (): AckResult => ({ ok: false, code: "NOT_JOINED" });

export interface DuoBoardServer {
  app: FastifyInstance;
  io: SocketServer;
  rooms: RoomManager;
}

export function buildServer(options: { config?: ServerConfig; webDir?: string } = {}): DuoBoardServer {
  const config = options.config ?? loadConfig();
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      redact: ["req.url", "req.headers.authorization", "req.headers.cookie"]
    },
    trustProxy: config.TRUST_PROXY
  });
  const appOrigin = config.APP_ORIGIN;
  const io = new SocketServer(app.server, {
    maxHttpBufferSize: LIMITS.incomingSocketBytes,
    cors: { origin: appOrigin, methods: ["GET", "POST"] },
    allowRequest: (request, callback) => {
      const origin = request.headers.origin;
      callback(null, origin === undefined || origin === appOrigin);
    }
  });
  const store = new SQLiteSnapshotStore(":memory:");
  const rooms = new RoomManager(store);
  if (config.NODE_ENV === "production") {
    registerWebFiles(app, options.webDir ?? "apps/web/dist");
  }
  const snapshotTimer = setInterval(() => rooms.flush(), 2_000);
  const cleanupTimer = setInterval(() => rooms.cleanup(), 5 * 60_000);
  snapshotTimer.unref();
  cleanupTimer.unref();
  const createLimiter = new FixedWindowLimiter();
  const joinLimiter = new FixedWindowLimiter();
  const updateLimiter = new FixedWindowLimiter();
  const cursorLimiter = new FixedWindowLimiter();

  app.addHook("onRequest", async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && origin !== appOrigin) {
      return reply.code(403).send({ ok: false, code: "ORIGIN_FORBIDDEN" });
    }
    if (origin) reply.header("Access-Control-Allow-Origin", appOrigin);
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
    if (config.NODE_ENV === "production") reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  });

  app.get("/healthz", () => {
    store.checkHealth();
    return { ok: true };
  });

  app.post("/api/rooms", (request, reply) => {
    if (!createLimiter.consume(request.ip, LIMITS.createRatePerMinute, 60_000)) {
      return reply.code(429).send({ ok: false, code: "RATE_LIMITED" });
    }
    const created = rooms.create();
    if (!created) return reply.code(503).send({ ok: false, code: "LIMIT_REACHED" });
    return reply.code(201).send({
      ...created,
      inviteUrl: `${appOrigin}/b/${created.roomId}`
    });
  });

  io.on("connection", (socket) => {
    const forwardedFor = socket.handshake.headers["x-forwarded-for"];
    const peerKey = config.TRUST_PROXY && typeof forwardedFor === "string"
      ? forwardedFor.split(",")[0]?.trim() ?? socket.handshake.address
      : socket.handshake.address;
    const identity = socketIdentity(socket);
    const joinTimeout = setTimeout(() => {
      if (!identity.roomId) socket.disconnect(true);
    }, 10_000);
    joinTimeout.unref();

    socket.on(SOCKET_EVENTS.roomJoin, (payload: unknown, callback?: unknown) => {
      const ack = callbackFor(callback);
      if (!joinLimiter.consume(peerKey, LIMITS.joinRatePerMinute, 60_000)) {
        sendAck(ack, { ok: false, code: "RATE_LIMITED" });
        return;
      }
      const parsed = joinPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, code: "BAD_PAYLOAD" });
        return;
      }
      if (parsed.data.v !== 1) {
        sendAck(ack, { ok: false, code: "BAD_VERSION" });
        return;
      }
      if (identity.roomId) {
        sendAck(ack, { ok: false, code: "ROOM_FULL" });
        return;
      }

      const joined = rooms.join(parsed.data.roomId, parsed.data.token);
      if (typeof joined === "string") {
        sendAck(ack, { ok: false, code: joined });
        return;
      }

      rooms.attach(joined.room, joined.seat, socket.id);
      clearTimeout(joinTimeout);
      identity.roomId = joined.room.id;
      identity.participantId = joined.seat.participantId;
      for (const op of joined.committedOps) io.to(joined.room.id).emit(SOCKET_EVENTS.drawingEnd, op);
      if (joined.replacedSocketId) {
        const replaced = io.sockets.sockets.get(joined.replacedSocketId);
        replaced?.emit("session:replaced");
        replaced?.disconnect(true);
      }
      void socket.join(joined.room.id);
      const otherSeats = joined.room.seats.filter((seat) => seat && seat !== joined.seat);
      sendAck(ack, {
        ok: true,
        participantId: joined.seat.participantId,
        token: joined.token,
        doc: serializeDoc(joined.room.doc),
        peerConnected: otherSeats.some((seat) => seat?.socketId !== null)
      });
      socket.emit(SOCKET_EVENTS.canvasSync, serializeDoc(joined.room.doc));
      socket.to(joined.room.id).emit("room:peer", {
        participantId: joined.seat.participantId,
        connected: true
      });
    });

    socket.on("disconnect", () => {
      const { roomId, participantId } = identity;
      if (!roomId || !participantId) return;
      const room = rooms.find(roomId);
      if (!room) return;
      const ownsSeat = room.seats.some((seat) =>
        seat?.participantId === participantId && seat.socketId === socket.id
      );
      if (!ownsSeat) return;
      const committed = rooms.disconnect(room, participantId, socket.id);
      for (const op of committed) io.to(roomId).emit(SOCKET_EVENTS.drawingEnd, op);
      socket.to(roomId).emit("room:peer", { participantId, connected: false });
    });

    socket.on(SOCKET_EVENTS.roomLeave, (payload: unknown, callback?: unknown) => {
      const ack = callbackFor(callback);
      if (!emptyPayloadSchema.safeParse(payload).success) {
        sendAck(ack, { ok: false, code: "BAD_PAYLOAD" });
        return;
      }
      const { roomId, participantId } = identity;
      if (!roomId || !participantId) {
        sendAck(ack, authFailure());
        return;
      }
      const room = rooms.find(roomId);
      if (!room) {
        delete identity.roomId;
        delete identity.participantId;
        sendAck(ack, { ok: false, code: "EXPIRED_ROOM" });
        return;
      }
      const committed = rooms.disconnect(room, participantId, socket.id);
      for (const op of committed) io.to(roomId).emit(SOCKET_EVENTS.drawingEnd, op);
      void socket.leave(roomId);
      delete identity.roomId;
      delete identity.participantId;
      socket.to(roomId).emit("room:peer", { participantId, connected: false });
      sendAck(ack, { ok: true });
    });

    socket.on(SOCKET_EVENTS.canvasSync, (payload: unknown, callback?: unknown) => {
      const ack = callbackFor(callback);
      if (!emptyPayloadSchema.safeParse(payload).success) {
        sendAck(ack, { ok: false, code: "BAD_PAYLOAD" });
        return;
      }
      const { roomId } = identity;
      if (!roomId) {
        sendAck(ack, authFailure());
        return;
      }
      const room = rooms.find(roomId);
      if (!room) {
        sendAck(ack, { ok: false, code: "EXPIRED_ROOM" });
        return;
      }
      rooms.touch(room);
      const doc = serializeDoc(room.doc);
      socket.emit(SOCKET_EVENTS.canvasSync, doc);
      sendAck(ack, { ok: true, doc });
    });

    const edit = <T>(
      event: string,
      schema: { safeParse: (input: unknown) => { success: true; data: T } | { success: false } },
      apply: (room: Room, participantId: string, value: T) => AckResult,
      maxBytesPerSecond = LIMITS.updateRatePerSecond
    ) => {
      socket.on(event, (payload: unknown, callback?: unknown) => {
        const ack = callbackFor(callback);
        const { roomId, participantId } = identity;
        if (!roomId || !participantId) {
          sendAck(ack, authFailure());
          return;
        }
        const room = rooms.find(roomId);
        if (!room) {
          sendAck(ack, { ok: false, code: "EXPIRED_ROOM" });
          return;
        }
        if (!takeSocketRate(updateLimiter, socket, maxBytesPerSecond, 1_000)) {
          sendAck(ack, { ok: false, code: "RATE_LIMITED" });
          return;
        }
        const parsed = schema.safeParse(payload);
        if (!parsed.success) {
          sendAck(ack, { ok: false, code: "BAD_PAYLOAD" });
          return;
        }
        const result = apply(room, participantId, parsed.data);
        if (result.ok) rooms.touch(room);
        sendAck(ack, result);
      });
    };

    edit(SOCKET_EVENTS.drawingBegin, beginPayloadSchema, (room, participantId, payload) => {
      if (room.doc.ops.has(payload.opId)) return { ok: false, code: "BAD_PAYLOAD" };
      if (room.doc.ops.size >= LIMITS.opsPerRoom) return { ok: false, code: "LIMIT_REACHED" };
      if (countPoints(room.doc) + 1 > LIMITS.totalPointsPerRoom) {
        return { ok: false, code: "LIMIT_REACHED" };
      }
      const seq = room.doc.seq + 1;
      const op: DrawOp = {
        id: payload.opId,
        participantId,
        kind: "draw",
        tool: payload.tool,
        color: payload.color,
        width: payload.width,
        points: [payload.x, payload.y],
        seq,
        endSeq: null,
        createdAt: Date.now(),
        status: "active"
      };
      room.doc = reduceDocument(room.doc, { type: "upsert", op });
      io.to(room.id).emit(SOCKET_EVENTS.drawingBegin, op);
      return { ok: true, seq };
    });

    edit(SOCKET_EVENTS.drawingUpdate, updatePayloadSchema, (room, participantId, payload) => {
      const current = room.doc.ops.get(payload.opId);
      if (!current || current.kind !== "draw" || current.participantId !== participantId ||
          current.status !== "active") return { ok: false, code: "NOTHING_TO_DO" };
      const points = [...current.points];
      if (payload.points) {
        const from = payload.from!;
        const oldCount = points.length / 2;
        const incomingCount = payload.points.length / 2;
        if (from > oldCount) return { ok: false, code: "BAD_PAYLOAD" };
        const overlap = Math.min(oldCount - from, incomingCount);
        for (let point = 0; point < overlap * 2; point += 1) {
          if (points[from * 2 + point] !== payload.points[point]) {
            return { ok: false, code: "BAD_PAYLOAD" };
          }
        }
        points.push(...payload.points.slice(overlap * 2));
      } else if (payload.end) {
        const lastX = points.at(-2);
        const lastY = points.at(-1);
        if (lastX !== payload.end[0] || lastY !== payload.end[1]) points.push(...payload.end);
      }
      if (points.length / 2 > LIMITS.pointsPerOp) return { ok: false, code: "NEEDS_PUT" };
      const addedPoints = points.length / 2 - current.points.length / 2;
      if (countPoints(room.doc) + addedPoints > LIMITS.totalPointsPerRoom) {
        return { ok: false, code: "LIMIT_REACHED" };
      }
      if (addedPoints === 0) return { ok: true };
      const op = { ...current, points };
      room.doc = reduceDocument(room.doc, { type: "upsert", op });
      io.to(room.id).emit(SOCKET_EVENTS.drawingUpdate, op);
      return { ok: true };
    });

    edit(SOCKET_EVENTS.drawingEnd, endPayloadSchema, (room, participantId, payload) => {
      const current = room.doc.ops.get(payload.opId);
      if (!current || current.kind !== "draw" || current.participantId !== participantId ||
          current.status !== "active") return { ok: false, code: "NOTHING_TO_DO" };
      if (payload.total !== current.points.length / 2) {
        return { ok: false, code: "NEEDS_PUT" };
      }
      const endSeq = room.doc.seq + 1;
      const op = { ...current, endSeq, status: "committed" as const };
      room.doc = reduceDocument(room.doc, { type: "upsert", op });
      io.to(room.id).emit(SOCKET_EVENTS.drawingEnd, op);
      return { ok: true, endSeq };
    });

    edit(SOCKET_EVENTS.drawingPut, putPayloadSchema, (room, participantId, payload) => {
      if (payload.points.length % 2 !== 0) return { ok: false, code: "BAD_PAYLOAD" };
      const pointCount = payload.points.length / 2;
      if (pointCount > LIMITS.pointsPerOp) return { ok: false, code: "NEEDS_PUT" };
      const current = room.doc.ops.get(payload.opId);
      if (current && (current.kind !== "draw" || current.participantId !== participantId)) {
        return { ok: false, code: "BAD_PAYLOAD" };
      }
      if (current?.status === "undone") return { ok: true, seq: current.seq };
      if (!current && room.doc.ops.size >= LIMITS.opsPerRoom) return { ok: false, code: "LIMIT_REACHED" };
      const points = current && current.points.length > payload.points.length
        ? current.points
        : payload.points;
      const addedPoints = points.length / 2 - (current?.kind === "draw" ? current.points.length / 2 : 0);
      if (addedPoints <= 0) return { ok: true, seq: current?.seq ?? room.doc.seq };
      if (countPoints(room.doc) + addedPoints > LIMITS.totalPointsPerRoom) {
        return { ok: false, code: "LIMIT_REACHED" };
      }
      const seq = current?.seq ?? room.doc.seq + 1;
      const op: DrawOp = {
        id: payload.opId,
        participantId,
        kind: "draw",
        tool: current?.kind === "draw" ? current.tool : payload.tool,
        color: current?.kind === "draw" ? current.color : payload.color,
        width: current?.kind === "draw" ? current.width : payload.width,
        points: [...points],
        seq,
        endSeq: current?.endSeq ?? room.doc.seq + 1,
        createdAt: current?.createdAt ?? Date.now(),
        status: "committed"
      };
      room.doc = reduceDocument(room.doc, { type: "upsert", op });
      io.to(room.id).emit(SOCKET_EVENTS.drawingPut, op);
      return { ok: true, seq };
    });

    edit(SOCKET_EVENTS.drawingCancel, opActionPayloadSchema, (room, participantId, payload) => {
      const op = room.doc.ops.get(payload.opId);
      if (!op || op.participantId !== participantId || op.status !== "active") {
        return { ok: false, code: "NOTHING_TO_DO" };
      }
      room.doc = reduceDocument(room.doc, { type: "cancel", opId: payload.opId });
      io.to(room.id).emit(SOCKET_EVENTS.drawingCancel, { opId: payload.opId });
      return { ok: true };
    });

    edit(SOCKET_EVENTS.drawingUndo, opActionPayloadSchema, (room, participantId, payload) => {
      const latest = sortedVisibleOps(room.doc)
        .filter((op) => op.participantId === participantId && op.status === "committed")
        .sort((a, b) => (b.endSeq ?? b.seq) - (a.endSeq ?? a.seq))[0];
      if (!latest || latest.id !== payload.opId) return { ok: false, code: "NOTHING_TO_DO" };
      room.doc = reduceDocument(room.doc, { type: "undo", participantId });
      const updated = room.doc.ops.get(payload.opId);
      if (!updated || updated.status !== "undone") return { ok: false, code: "NOTHING_TO_DO" };
      io.to(room.id).emit(SOCKET_EVENTS.drawingUndo, { opId: payload.opId, status: "undone" });
      return { ok: true };
    });

    edit(SOCKET_EVENTS.drawingRedo, opActionPayloadSchema, (room, participantId, payload) => {
      const redoStack = room.doc.redo[participantId] ?? [];
      if (redoStack.at(-1) !== payload.opId) return { ok: false, code: "NOTHING_TO_DO" };
      room.doc = reduceDocument(room.doc, { type: "redo", participantId });
      const updated = room.doc.ops.get(payload.opId);
      if (!updated || updated.status !== "committed") return { ok: false, code: "NOTHING_TO_DO" };
      io.to(room.id).emit(SOCKET_EVENTS.drawingRedo, { opId: payload.opId, status: "committed" });
      return { ok: true };
    });

    edit(SOCKET_EVENTS.canvasClear, clearPayloadSchema, (room, participantId, payload) => {
      if (room.doc.ops.has(payload.opId)) return { ok: false, code: "BAD_PAYLOAD" };
      if (room.doc.ops.size >= LIMITS.opsPerRoom) return { ok: false, code: "LIMIT_REACHED" };
      const seq = room.doc.seq + 1;
      const endSeq = seq + 1;
      const op: ClearOp = {
        id: payload.opId,
        participantId,
        kind: "clear",
        seq,
        endSeq,
        createdAt: Date.now(),
        status: "committed"
      };
      room.doc = reduceDocument(room.doc, { type: "upsert", op });
      io.to(room.id).emit(SOCKET_EVENTS.canvasClear, op);
      return { ok: true, seq, endSeq };
    });

    socket.on(SOCKET_EVENTS.cursorMove, (payload: unknown, callback?: unknown) => {
      const ack = callbackFor(callback);
      const { roomId, participantId } = identity;
      if (!roomId || !participantId) {
        sendAck(ack, authFailure());
        return;
      }
      const room = rooms.find(roomId);
      if (!room) {
        sendAck(ack, { ok: false, code: "EXPIRED_ROOM" });
        return;
      }
      if (!takeSocketRate(cursorLimiter, socket, LIMITS.cursorRatePerSecond, 1_000)) {
        sendAck(ack, { ok: false, code: "RATE_LIMITED" });
        return;
      }
      const parsed = cursorPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        sendAck(ack, { ok: false, code: "BAD_PAYLOAD" });
        return;
      }
      rooms.touch(room);
      socket.to(roomId).emit(SOCKET_EVENTS.cursorMove, {
        participantId,
        ...parsed.data
      });
      sendAck(ack, { ok: true });
    });

    socket.on(SOCKET_EVENTS.cursorHide, (payload: unknown, callback?: unknown) => {
      const ack = callbackFor(callback);
      if (!emptyPayloadSchema.safeParse(payload).success) {
        sendAck(ack, { ok: false, code: "BAD_PAYLOAD" });
        return;
      }
      const { roomId, participantId } = identity;
      if (!roomId || !participantId) {
        sendAck(ack, authFailure());
        return;
      }
      const room = rooms.find(roomId);
      if (!room) {
        sendAck(ack, { ok: false, code: "EXPIRED_ROOM" });
        return;
      }
      rooms.touch(room);
      socket.to(roomId).emit(SOCKET_EVENTS.cursorHide, { participantId });
      sendAck(ack, { ok: true });
    });
  });

  app.addHook("onClose", async () => {
    clearInterval(snapshotTimer);
    clearInterval(cleanupTimer);
    await io.close();
    rooms.flush();
    rooms.dispose();
    store.close();
  });

  return { app, io, rooms };
}
