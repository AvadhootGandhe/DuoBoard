import type { Tool } from "./protocol.js";

export interface BaseOp {
  id: string;
  participantId: string;
  seq: number;
  endSeq: number | null;
  createdAt: number;
  status: "active" | "committed" | "undone";
}

export interface DrawOp extends BaseOp {
  kind: "draw";
  tool: Tool;
  color: string;
  width: number;
  points: number[];
}

export interface ClearOp extends BaseOp {
  kind: "clear";
}

export type Op = DrawOp | ClearOp;

export interface BoardDoc {
  ops: Map<string, Op>;
  redo: Record<string, string[]>;
  seq: number;
}

export type DocumentAction =
  | { type: "upsert"; op: Op }
  | { type: "status"; opId: string; status: Op["status"] }
  | { type: "undo"; participantId: string; opId?: string }
  | { type: "redo"; participantId: string; opId?: string }
  | { type: "cancel"; opId: string }
  | { type: "clearRedo"; participantId: string };

export function createDocument(): BoardDoc {
  return { ops: new Map(), redo: {}, seq: 0 };
}

export function cloneDocument(doc: BoardDoc): BoardDoc {
  return {
    ops: new Map(Array.from(doc.ops, ([id, op]) => [
      id,
      op.kind === "draw" ? { ...op, points: [...op.points] } : { ...op }
    ])),
    redo: Object.fromEntries(Object.entries(doc.redo).map(([id, ids]) => [id, [...ids]])),
    seq: doc.seq
  };
}

export function isVisible(doc: BoardDoc, op: Op): boolean {
  if (op.status === "undone") return false;
  if (op.endSeq === null) return op.status === "active";
  return !Array.from(doc.ops.values()).some((candidate) =>
    candidate.kind === "clear" &&
    candidate.status === "committed" &&
    candidate.seq > op.endSeq!
  );
}

export function sortedVisibleOps(doc: BoardDoc): Op[] {
  return Array.from(doc.ops.values())
    .filter((op) => isVisible(doc, op))
    .sort((a, b) => a.seq - b.seq);
}

export function reduceDocument(doc: BoardDoc, action: DocumentAction): BoardDoc {
  if (action.type === "upsert") {
    const existing = doc.ops.get(action.op.id);
    if (existing?.status === "undone") return doc;
    if (existing && (existing.participantId !== action.op.participantId || existing.kind !== action.op.kind)) return doc;
    const op = existing
      ? mergeOp(existing, action.op)
      : action.op;
    if (existing && JSON.stringify(existing) === JSON.stringify(op)) return doc;
    const next = cloneDocument(doc);
    next.ops.set(op.id, op);
    next.seq = Math.max(next.seq, op.seq, op.endSeq ?? 0);
    if (!existing) delete next.redo[op.participantId];
    return next;
  }

  if (action.type === "status") {
    const op = doc.ops.get(action.opId);
    if (!op || op.status === action.status) return doc;
    const next = cloneDocument(doc);
    next.ops.set(action.opId, { ...op, status: action.status });
    return next;
  }

  if (action.type === "cancel") {
    const op = doc.ops.get(action.opId);
    if (!op || op.status !== "active") return doc;
    const next = cloneDocument(doc);
    next.ops.delete(action.opId);
    return next;
  }

  if (action.type === "clearRedo") {
    if (!doc.redo[action.participantId]?.length) return doc;
    const next = cloneDocument(doc);
    delete next.redo[action.participantId];
    return next;
  }

  if (action.type === "undo") {
    const target = action.opId
      ? doc.ops.get(action.opId)
      : sortedVisibleOps(doc)
        .filter((op) => op.participantId === action.participantId && op.status === "committed")
        .sort((a, b) => (b.endSeq ?? b.seq) - (a.endSeq ?? a.seq))[0];
    if (target?.participantId !== action.participantId ||
        target.status !== "committed" ||
        !isVisible(doc, target)) return doc;
    const next = cloneDocument(doc);
    next.ops.set(target.id, { ...target, status: "undone" });
    next.redo[action.participantId] = [...(next.redo[action.participantId] ?? []), target.id];
    return next;
  }

  const stack = doc.redo[action.participantId] ?? [];
  if (!stack.length) return doc;
  if (action.opId && stack.at(-1) !== action.opId) return doc;
  const next = cloneDocument(doc);
  const ids = [...stack];
  let restored = false;
  while (ids.length) {
    const opId = ids.pop();
    if (!opId) break;
    const op = next.ops.get(opId);
    if (!op) continue;
    const laterClearHides = op.endSeq !== null && op.status === "undone"
      && Array.from(next.ops.values()).some((candidate) =>
        candidate.kind === "clear" &&
        candidate.status === "committed" &&
        candidate.seq > op.endSeq!
      );
    if (laterClearHides) continue;
    next.ops.set(opId, { ...op, status: "committed" });
    restored = true;
    break;
  }
  next.redo[action.participantId] = ids;
  return restored || ids.length !== stack.length ? next : doc;
}

function mergeOp(existing: Op, incoming: Op): Op {
  const seq = Math.max(existing.seq, incoming.seq);
  const endSeq = Math.max(existing.endSeq ?? 0, incoming.endSeq ?? 0) || null;
  const createdAt = existing.createdAt || incoming.createdAt;
  if (existing.kind === "clear" || incoming.kind === "clear") {
    if (existing.kind !== incoming.kind) return existing;
    return {
      ...incoming,
      seq,
      endSeq,
      createdAt,
      status: existing.status === "committed" && incoming.status === "active" ? "committed" : incoming.status,
    };
  }
  const points = incoming.points.length >= existing.points.length ? incoming.points : existing.points;
  return {
    ...incoming,
    seq,
    createdAt,
    points: [...points],
    status: existing.status === "committed" && incoming.status === "active" ? "committed" : incoming.status,
    endSeq
  };
}
