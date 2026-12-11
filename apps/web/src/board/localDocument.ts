import {
  createDocument,
  LIMITS,
  toolSchema,
  type BoardDoc,
  type DrawOp,
  type Op
} from "@duoboard/shared";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUuid = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

const isCoordinateArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((point: unknown) =>
    typeof point === "number" && Number.isFinite(point) &&
    Math.abs(point) <= LIMITS.coordinateRange
  );

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item: unknown) => typeof item === "string");

export interface PendingStroke {
  opId: string;
  tool: DrawOp["tool"];
  color: string;
  width: number;
  points: number[];
}

function parsePendingStroke(value: unknown): PendingStroke | null {
  const tool = isRecord(value) ? toolSchema.safeParse(value.tool) : null;
  if (!isRecord(value) ||
      !isUuid(value.opId) ||
      !tool?.success ||
      typeof value.color !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(value.color) ||
      !Number.isInteger(value.width) || (value.width as number) < 1 || (value.width as number) > 64 ||
      !isCoordinateArray(value.points) ||
      value.points.length < 2 ||
      value.points.length > LIMITS.pointsPerOp * 2 ||
      value.points.length % 2 !== 0) return null;
  if (tool.data !== "pencil" && tool.data !== "eraser" && value.points.length !== 4) return null;
  return {
    opId: value.opId,
    tool: tool.data,
    color: value.color,
    width: value.width as number,
    points: [...value.points]
  };
}

function parseOp(value: unknown): Op | null {
  if (!isRecord(value) ||
      !isUuid(value.id) ||
      !isUuid(value.participantId) ||
      !Number.isSafeInteger(value.seq) || (value.seq as number) < 0 ||
      !(value.endSeq === null || Number.isSafeInteger(value.endSeq) && (value.endSeq as number) >= 0) ||
      typeof value.createdAt !== "number" || !Number.isFinite(value.createdAt) ||
      !["active", "committed", "undone"].includes(String(value.status))) return null;

  const base = {
    id: value.id,
    participantId: value.participantId,
    seq: value.seq as number,
    endSeq: value.endSeq as number | null,
    createdAt: value.createdAt,
    status: value.status as Op["status"]
  };
  if (value.kind === "clear") return { ...base, kind: "clear" };
  const tool = toolSchema.safeParse(value.tool);
  if (value.kind !== "draw" ||
      !tool.success ||
      typeof value.color !== "string" || !/^#[0-9A-Fa-f]{6}$/.test(value.color) ||
      !Number.isInteger(value.width) || (value.width as number) < 1 || (value.width as number) > 64 ||
      !isCoordinateArray(value.points) ||
      value.points.length < 2 ||
      value.points.length > LIMITS.pointsPerOp * 2 ||
      value.points.length % 2 !== 0) return null;

  if (tool.data !== "pencil" && tool.data !== "eraser" && value.points.length !== 4) return null;
  return {
    ...base,
    kind: "draw",
    tool: tool.data,
    color: value.color,
    width: value.width as number,
    points: [...value.points]
  };
}

function parseStoredDocument(value: unknown): { document: BoardDoc; outbox: PendingStroke[] } | null {
  if (!isRecord(value) ||
      !Number.isSafeInteger(value.seq) || (value.seq as number) < 0 ||
      !Array.isArray(value.ops) ||
      !isRecord(value.redo) ||
      value.outbox !== undefined && !Array.isArray(value.outbox)) return null;

  const ops = new Map<string, Op>();
  for (const entry of value.ops) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string") return null;
    const op = parseOp(entry[1]);
    if (!op || entry[0] !== op.id || ops.has(op.id)) return null;
    if (op.seq > (value.seq as number) || (op.endSeq !== null && op.endSeq > (value.seq as number))) return null;
    ops.set(op.id, op);
  }

  const redo: Record<string, string[]> = {};
  for (const [participantId, ids] of Object.entries(value.redo)) {
    if (!isUuid(participantId) || !isStringArray(ids)) return null;
    if (ids.some((id) => {
      const op = ops.get(id);
      return !op || op.participantId !== participantId || op.status !== "undone";
    })) return null;
    redo[participantId] = [...ids];
  }
  const parsedOutbox = ((value.outbox ?? []) as unknown[]).map(parsePendingStroke);
  if (parsedOutbox.some((stroke) => !stroke) || parsedOutbox.length > LIMITS.opsPerRoom) return null;
  const outbox = parsedOutbox.filter((stroke): stroke is PendingStroke => stroke !== null);
  if (new Set(outbox.map((stroke) => stroke.opId)).size !== outbox.length ||
      outbox.some((stroke) => ops.has(stroke.opId)) ||
      outbox.reduce((total, stroke) => total + stroke.points.length / 2, 0) > LIMITS.totalPointsPerRoom) return null;
  return { document: { seq: value.seq as number, ops, redo }, outbox };
}

export function loadDocument(roomId: string): { document: BoardDoc; outbox: PendingStroke[]; error?: string } {
  try {
    const stored = localStorage.getItem(`duoboard:${roomId}`);
    if (!stored) return { document: createDocument(), outbox: [] };
    const document = parseStoredDocument(JSON.parse(stored) as unknown);
    if (!document) {
      return {
        document: createDocument(),
        outbox: [],
        error: "Saved local board data was invalid and has been ignored."
      };
    }
    return document;
  } catch (cause) {
    return {
      document: createDocument(),
      outbox: [],
      error: `Could not read saved board data: ${cause instanceof Error ? cause.message : String(cause)}`
    };
  }
}

export function saveDocument(roomId: string, document: BoardDoc, outbox: PendingStroke[] = []): string | null {
  try {
    localStorage.setItem(`duoboard:${roomId}`, JSON.stringify({
      ops: Array.from(document.ops.entries()),
      redo: document.redo,
      seq: document.seq,
      outbox
    }));
    return null;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}

function drawOperation(context: CanvasRenderingContext2D, op: DrawOp): void {
  if (op.points.length < 2) return;
  const firstX = op.points[0];
  const firstY = op.points[1];
  const lastX = op.points[op.points.length - 2];
  const lastY = op.points[op.points.length - 1];
  if (firstX === undefined || firstY === undefined || lastX === undefined || lastY === undefined) return;

  context.save();
  context.globalCompositeOperation = op.tool === "eraser" ? "destination-out" : "source-over";
  context.strokeStyle = op.color;
  context.lineWidth = op.width;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  if (op.tool === "line") {
    context.moveTo(firstX, firstY);
    context.lineTo(lastX, lastY);
  } else if (op.tool === "rect") {
    context.rect(firstX, firstY, lastX - firstX, lastY - firstY);
  } else if (op.tool === "circle") {
    const radius = Math.max(Math.hypot(lastX - firstX, lastY - firstY), 0.1);
    context.arc(firstX, firstY, radius, 0, Math.PI * 2);
  } else {
    context.moveTo(firstX, firstY);
    if (op.points.length === 2) context.lineTo(firstX, firstY);
    if (op.points.length > 2) {
      for (let index = 1; index < op.points.length / 2 - 1; index++) {
        const x = op.points[index * 2];
        const y = op.points[index * 2 + 1];
        const nextX = op.points[(index + 1) * 2];
        const nextY = op.points[(index + 1) * 2 + 1];
        if (x === undefined || y === undefined || nextX === undefined || nextY === undefined) continue;
        context.quadraticCurveTo(x, y, (x + nextX) / 2, (y + nextY) / 2);
      }
      context.lineTo(lastX, lastY);
    }
  }
  context.stroke();
  context.restore();
}

export function renderCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  zoom: number,
  x: number,
  y: number,
  pixelRatio: number,
  operations: readonly DrawOp[]
): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const dpr = Math.min(2, Math.max(1, pixelRatio));
  const targetWidth = Math.max(1, Math.round(width * dpr));
  const targetHeight = Math.max(1, Math.round(height * dpr));
  if (canvas.width !== targetWidth) canvas.width = targetWidth;
  if (canvas.height !== targetHeight) canvas.height = targetHeight;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.setTransform(dpr * zoom, 0, 0, dpr * zoom, -x * dpr * zoom, -y * dpr * zoom);
  operations.forEach((op) => drawOperation(context, op));
}
