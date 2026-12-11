import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { toolSchema } from "@duoboard/shared";

const roomIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
const baseOpSchema = z.object({
  id: z.string().uuid(),
  participantId: z.string().uuid(),
  seq: z.number().int().nonnegative(),
  endSeq: z.number().int().nonnegative().nullable(),
  createdAt: z.number().finite(),
  status: z.enum(["active", "committed", "undone"])
});

const drawOpSchema = baseOpSchema.extend({
  kind: z.literal("draw"),
  tool: toolSchema,
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
  width: z.number().int().min(1).max(64),
  points: z.array(z.number().finite()).max(10_000)
}).strict().superRefine((op, ctx) => {
  if (op.points.length % 2 !== 0) {
    ctx.addIssue({ code: "custom", message: "Coordinates must be x/y pairs" });
  }
  if (op.tool !== "pencil" && op.tool !== "eraser" && op.points.length !== 4) {
    ctx.addIssue({ code: "custom", message: "Shapes require exactly two points" });
  }
});

const clearOpSchema = baseOpSchema.extend({ kind: z.literal("clear") }).strict();
const roomSnapshotSchema = z.object({
  createdAt: z.number().finite(),
  lastActivityAt: z.number().finite(),
  everJoined: z.boolean(),
  seats: z.array(z.object({
    participantId: z.string().uuid(),
    tokenHash: z.string().regex(/^[a-f0-9]{64}$/)
  }).strict().nullable()).length(2),
  doc: z.object({
    seq: z.number().int().nonnegative(),
    ops: z.array(z.discriminatedUnion("kind", [drawOpSchema, clearOpSchema])),
    redo: z.record(z.string(), z.array(z.string().uuid()))
  }).strict()
}).strict();

export type PersistedRoom = z.infer<typeof roomSnapshotSchema> & { id: string };

export class SQLiteSnapshotStore {
  private readonly database: Database.Database;
  private readonly saveStatement: Database.Statement;
  private readonly removeStatement: Database.Statement;
  private readonly tombstoneStatement: Database.Statement;
  private readonly lookupTombstoneStatement: Database.Statement;
  private readonly cleanupTombstonesStatement: Database.Statement;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.database = new Database(path);
    this.database.pragma("journal_mode = WAL");
    this.database.pragma("busy_timeout = 5000");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS rooms (
        id TEXT PRIMARY KEY,
        snapshot TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tombstones (
        room_hash TEXT PRIMARY KEY,
        expires_at INTEGER NOT NULL
      );
    `);
    this.saveStatement = this.database.prepare(
      "INSERT INTO rooms (id, snapshot) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET snapshot = excluded.snapshot"
    );
    this.removeStatement = this.database.prepare("DELETE FROM rooms WHERE id = ?");
    this.tombstoneStatement = this.database.prepare(
      "INSERT INTO tombstones (room_hash, expires_at) VALUES (?, ?) ON CONFLICT(room_hash) DO UPDATE SET expires_at = excluded.expires_at"
    );
    this.lookupTombstoneStatement = this.database.prepare(
      "SELECT 1 FROM tombstones WHERE room_hash = ? AND expires_at > ?"
    );
    this.cleanupTombstonesStatement = this.database.prepare("DELETE FROM tombstones WHERE expires_at <= ?");
  }

  load(): PersistedRoom[] {
    const rows = this.database.prepare("SELECT id, snapshot FROM rooms").all() as Array<{ id: string; snapshot: string }>;
    return rows.map(({ id, snapshot }) => ({
      id: roomIdSchema.parse(id),
      ...roomSnapshotSchema.parse(JSON.parse(snapshot) as unknown)
    }));
  }

  save(room: PersistedRoom): void {
    roomIdSchema.parse(room.id);
    const { id, ...value } = room;
    const snapshot = roomSnapshotSchema.parse(value);
    this.saveStatement.run(id, JSON.stringify(snapshot));
  }

  remove(roomId: string): void {
    this.removeStatement.run(roomId);
  }

  tombstone(roomId: string, expiresAt: number): void {
    this.tombstoneStatement.run(this.hashRoomId(roomId), expiresAt);
  }

  hasTombstone(roomId: string, now = Date.now()): boolean {
    return this.lookupTombstoneStatement.get(this.hashRoomId(roomId), now) !== undefined;
  }

  cleanupTombstones(now = Date.now()): void {
    this.cleanupTombstonesStatement.run(now);
  }

  checkHealth(): void {
    this.database.prepare("SELECT 1").get();
  }

  close(): void {
    this.database.close();
  }

  private hashRoomId(roomId: string): string {
    return createHash("sha256").update(roomId).digest("hex");
  }
}
