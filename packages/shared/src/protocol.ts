import { z } from "zod";
import { LIMITS } from "./limits.js";

export const toolSchema = z.enum(["pencil", "eraser", "line", "rect", "circle"]);
export type Tool = z.infer<typeof toolSchema>;

export const SOCKET_EVENTS = {
  roomJoin: "room:join",
  roomLeave: "room:leave",
  drawingBegin: "drawing:begin",
  drawingUpdate: "drawing:update",
  drawingEnd: "drawing:end",
  drawingCancel: "drawing:cancel",
  drawingPut: "drawing:put",
  drawingUndo: "drawing:undo",
  drawingRedo: "drawing:redo",
  canvasClear: "canvas:clear",
  canvasSync: "canvas:sync",
  cursorMove: "cursor:move",
  cursorHide: "cursor:hide"
} as const;

const finiteCoordinate = z.number().finite().min(-LIMITS.coordinateRange).max(LIMITS.coordinateRange);
const colorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const opIdSchema = z.string().uuid();
const roomIdSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

export const joinPayloadSchema = z.object({
  v: z.number().int().positive().max(65_535),
  roomId: roomIdSchema,
  token: z.string().min(32).max(64).optional()
}).strict();

export const beginPayloadSchema = z.object({
  opId: opIdSchema,
  tool: toolSchema,
  color: colorSchema,
  width: z.number().int().min(1).max(64),
  x: finiteCoordinate,
  y: finiteCoordinate
}).strict();

export const updatePayloadSchema = z.object({
  opId: opIdSchema,
  from: z.number().int().min(0).max(LIMITS.pointsPerOp - 1).optional(),
  points: z.array(finiteCoordinate).max(LIMITS.pointsPerUpdate * 2).optional(),
  end: z.tuple([finiteCoordinate, finiteCoordinate]).optional()
}).strict().superRefine((value, ctx) => {
  if ((value.points !== undefined) === (value.end !== undefined)) {
    ctx.addIssue({ code: "custom", message: "Provide exactly one of points or end" });
  }
  if (value.points !== undefined && (value.from === undefined || value.points.length === 0 || value.points.length % 2 !== 0)) {
    ctx.addIssue({ code: "custom", message: "Stroke update requires from and flat even-numbered points" });
  }
});

export const endPayloadSchema = z.object({
  opId: opIdSchema,
  total: z.number().int().min(1).max(LIMITS.pointsPerOp)
}).strict();

export const opActionPayloadSchema = z.object({ opId: opIdSchema }).strict();
export const emptyPayloadSchema = z.object({}).strict();
export const clearPayloadSchema = z.object({ opId: opIdSchema }).strict();
export const putPayloadSchema = z.object({
  opId: opIdSchema,
  tool: toolSchema,
  color: colorSchema,
  width: z.number().int().min(1).max(64),
  points: z.array(finiteCoordinate).min(2).max(LIMITS.pointsPerOp * 2)
}).strict().superRefine((value, ctx) => {
  if (value.points.length % 2 !== 0) {
    ctx.addIssue({ code: "custom", message: "Coordinates must be x/y pairs" });
  }
  if (value.tool !== "pencil" && value.tool !== "eraser" && value.points.length !== 4) {
    ctx.addIssue({ code: "custom", message: "Shapes require exactly two points" });
  }
});

export const cursorPayloadSchema = z.object({
  x: finiteCoordinate,
  y: finiteCoordinate,
  drawing: z.boolean()
}).strict();

export const serverErrorCodes = [
  "INVALID_ROOM",
  "EXPIRED_ROOM",
  "ROOM_FULL",
  "BAD_VERSION",
  "BAD_PAYLOAD",
  "NOT_JOINED",
  "RATE_LIMITED",
  "LIMIT_REACHED",
  "NEEDS_PUT",
  "NOTHING_TO_DO",
  "SERVER_ERROR"
] as const;

export type Ack<T = Record<string, never>> =
  | ({ ok: true } & T)
  | { ok: false; code: ErrorCode };

export type ErrorCode = (typeof serverErrorCodes)[number];
