import { describe, expect, it } from "vitest";
import {
  createDocument,
  isVisible,
  reduceDocument,
  sortedVisibleOps,
  type DrawOp,
  type Op
} from "./document.js";

const draw = (id: string, participantId: string, seq: number, endSeq: number | null = seq + 1): DrawOp => ({
  id,
  participantId,
  seq,
  endSeq,
  createdAt: seq,
  status: endSeq === null ? "active" : "committed",
  kind: "draw",
  tool: "pencil",
  color: "#000000",
  width: 2,
  points: [0, 0, 1, 1]
});

const clear = (id: string, participantId: string, seq: number, status: Op["status"] = "committed"): Op => ({
  id,
  participantId,
  seq,
  endSeq: seq + 1,
  createdAt: seq,
  status,
  kind: "clear"
});

describe("document reducer", () => {
  it("orders visible operations by their begin sequence", () => {
    let doc = createDocument();
    doc = reduceDocument(doc, { type: "upsert", op: draw("b", "p", 8) });
    doc = reduceDocument(doc, { type: "upsert", op: draw("a", "p", 2) });
    expect(sortedVisibleOps(doc).map((op) => op.id)).toEqual(["a", "b"]);
  });

  it("lets a stroke in progress survive a later clear", () => {
    let doc = createDocument();
    const active = draw("active", "a", 1, null);
    doc = reduceDocument(doc, { type: "upsert", op: active });
    doc = reduceDocument(doc, { type: "upsert", op: clear("clear", "b", 5) });
    expect(isVisible(doc, doc.ops.get("active")!)).toBe(true);
  });

  it("undoes only the participant's newest visible committed operation and can restore it", () => {
    let doc = createDocument();
    doc = reduceDocument(doc, { type: "upsert", op: draw("a1", "a", 1, 2) });
    doc = reduceDocument(doc, { type: "upsert", op: draw("b1", "b", 3, 4) });
    doc = reduceDocument(doc, { type: "upsert", op: draw("a2", "a", 5, 6) });
    doc = reduceDocument(doc, { type: "undo", participantId: "a" });
    expect(doc.ops.get("a2")?.status).toBe("undone");
    expect(doc.ops.get("b1")?.status).toBe("committed");
    doc = reduceDocument(doc, { type: "redo", participantId: "a" });
    expect(doc.ops.get("a2")?.status).toBe("committed");
  });

  it("undoes a clear and restores the content it hid", () => {
    let doc = createDocument();
    doc = reduceDocument(doc, { type: "upsert", op: draw("d", "a", 1, 2) });
    doc = reduceDocument(doc, { type: "upsert", op: clear("c", "a", 3) });
    expect(isVisible(doc, doc.ops.get("d")!)).toBe(false);
    doc = reduceDocument(doc, { type: "undo", participantId: "a" });
    expect(doc.ops.get("c")?.status).toBe("undone");
    expect(isVisible(doc, doc.ops.get("d")!)).toBe(true);
  });

  it("skips redo entries hidden by a later committed clear", () => {
    let doc = createDocument();
    doc = reduceDocument(doc, { type: "upsert", op: draw("d", "a", 1, 2) });
    doc = reduceDocument(doc, { type: "undo", participantId: "a" });
    doc = reduceDocument(doc, { type: "upsert", op: clear("c", "b", 3) });
    doc = reduceDocument(doc, { type: "redo", participantId: "a" });
    expect(doc.ops.get("d")?.status).toBe("undone");
    expect(doc.redo.a).toEqual([]);
  });

  it("clears redo on a new operation, deletes a cancelled operation, and is idempotent", () => {
    let doc = createDocument();
    const first = draw("a", "p", 1, 2);
    doc = reduceDocument(doc, { type: "upsert", op: first });
    doc = reduceDocument(doc, { type: "undo", participantId: "p" });
    const undone = doc;
    doc = reduceDocument(doc, { type: "redo", participantId: "p" });
    expect(doc.ops.get("a")?.status).toBe("committed");
    doc = reduceDocument(doc, { type: "undo", participantId: "p" });
    doc = reduceDocument(doc, { type: "upsert", op: draw("b", "p", 3, null) });
    expect(doc.redo.p).toBeUndefined();
    const same = reduceDocument(doc, { type: "upsert", op: draw("b", "p", 3, null) });
    expect(same).toBe(doc);
    const active = draw("active", "p", 8, null);
    const withActive = reduceDocument(undone, { type: "upsert", op: active });
    const cancelled = reduceDocument(withActive, { type: "cancel", opId: "active" });
    expect(cancelled.ops.has("active")).toBe(false);
    expect(reduceDocument(undone, { type: "cancel", opId: "a" })).toBe(undone);
  });

  it("upserts longer reconnect data without regressing server metadata or undone state", () => {
    let doc = createDocument();
    doc = reduceDocument(doc, { type: "upsert", op: draw("stroke", "p", 3, 5) });
    const longer: DrawOp = {
      ...draw("stroke", "p", 0, null),
      points: [0, 0, 1, 1, 2, 2]
    };
    doc = reduceDocument(doc, { type: "upsert", op: longer });
    expect(doc.ops.get("stroke")).toMatchObject({ seq: 3, endSeq: 5, points: longer.points, status: "committed" });
    doc = reduceDocument(doc, { type: "undo", participantId: "p" });
    doc = reduceDocument(doc, { type: "upsert", op: longer });
    expect(doc.ops.get("stroke")?.status).toBe("undone");
  });

  it("applies specific history broadcasts idempotently", () => {
    let doc = createDocument();
    doc = reduceDocument(doc, { type: "upsert", op: draw("first", "p", 1, 2) });
    doc = reduceDocument(doc, { type: "upsert", op: draw("second", "p", 3, 4) });
    const undo = { type: "undo", participantId: "p", opId: "second" } as const;
    doc = reduceDocument(doc, undo);
    const undone = doc;
    expect(reduceDocument(doc, undo)).toBe(doc);
    expect(doc.ops.get("first")?.status).toBe("committed");
    const redo = { type: "redo", participantId: "p", opId: "second" } as const;
    doc = reduceDocument(doc, redo);
    expect(reduceDocument(doc, redo)).toBe(doc);
    expect(undone.ops.get("second")?.status).toBe("undone");
  });
});
