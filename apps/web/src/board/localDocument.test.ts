import { afterEach, describe, expect, it, vi } from "vitest";
import { createDocument, type BoardDoc, type DrawOp } from "@duoboard/shared";
import { loadDocument, saveDocument } from "./localDocument";

const opId = "6a6843f8-893c-4c48-b730-e3a12f2c2d5a";
const drawOp: DrawOp = {
  id: opId,
  participantId: "da4fedaa-26ee-48fb-b6cc-7fbfa1a8da4a",
  kind: "draw",
  tool: "pencil",
  color: "#20242c",
  width: 4,
  points: [1, 2, 3, 4],
  seq: 1,
  endSeq: 2,
  createdAt: 123,
  status: "committed"
};

describe("local board persistence", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips validated board operations and queued offline strokes", () => {
    let stored: string | null = null;
    vi.stubGlobal("localStorage", {
      getItem: () => stored,
      setItem: (_key: string, value: string) => { stored = value; }
    });
    const document: BoardDoc = { ...createDocument(), seq: 2, ops: new Map([[opId, drawOp]]) };
    const outbox = [{
      opId: "9917b225-b27d-45a2-a866-0026dd4e513e",
      tool: "line" as const,
      color: "#3676e8",
      width: 3,
      points: [5, 6, 9, 10]
    }];

    expect(saveDocument("room", document, outbox)).toBeNull();
    const loaded = loadDocument("room");
    expect(loaded.error).toBeUndefined();
    expect(loaded.document.ops.get(opId)).toEqual(drawOp);
    expect(loaded.outbox).toEqual(outbox);
  });

  it("rejects malformed operations instead of trusting local storage", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({
        seq: 2,
        ops: [[opId, { ...drawOp, points: [1, null] }]],
        redo: {}
      })
    });

    const loaded = loadDocument("room");
    expect(loaded.document).toEqual(createDocument());
    expect(loaded.error).toMatch(/invalid and has been ignored/i);
  });

  it("reports storage access errors", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("storage blocked"); }
    });

    expect(loadDocument("room").error).toContain("storage blocked");
  });
});
