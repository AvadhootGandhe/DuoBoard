import { describe, expect, it } from "vitest";
import {
  beginPayloadSchema,
  endPayloadSchema,
  joinPayloadSchema,
  putPayloadSchema,
  updatePayloadSchema
} from "./protocol.js";

describe("strict socket schemas", () => {
  it("rejects unknown keys and invalid coordinates", () => {
    expect(beginPayloadSchema.safeParse({
      opId: "7a2eb7de-981f-4efb-965e-b3db94970dbd",
      tool: "pencil",
      color: "#112233",
      width: 4,
      x: Number.NaN,
      y: 1
    }).success).toBe(false);
    expect(joinPayloadSchema.safeParse({ v: 1, roomId: "a".repeat(22), participantId: "spoof" }).success).toBe(false);
    expect(joinPayloadSchema.safeParse({ v: 2, roomId: "a".repeat(22) }).success).toBe(true);
  });

  it("requires a well-formed stroke or shape update", () => {
    const opId = "7a2eb7de-981f-4efb-965e-b3db94970dbd";
    expect(updatePayloadSchema.safeParse({ opId, from: 0, points: [1, 2, 3, 4] }).success).toBe(true);
    expect(updatePayloadSchema.safeParse({ opId, points: [1, 2], end: [3, 4] }).success).toBe(false);
    expect(updatePayloadSchema.safeParse({ opId, end: [1, 2] }).success).toBe(true);
    expect(endPayloadSchema.safeParse({ opId, total: 5_001 }).success).toBe(false);
    expect(putPayloadSchema.safeParse({
      opId,
      tool: "circle",
      color: "#112233",
      width: 4,
      points: [0, 0, 1, 1, 2, 2]
    }).success).toBe(false);
  });
});
