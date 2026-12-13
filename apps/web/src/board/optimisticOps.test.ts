import { describe, expect, it } from "vitest";
import { optimisticDrawOps } from "./optimisticOps";

const stroke = (opId: string) => ({ opId, tool: "pencil" as const, color: "#000", width: 4, points: [1, 2, 3, 4] });

describe("optimisticDrawOps", () => {
  it("renders unconfirmed strokes after the current document sequence, in order", () => {
    const ops = optimisticDrawOps([stroke("a"), stroke("b")], new Set<string>(), "me", 10);
    expect(ops.map((op) => [op.id, op.seq, op.status])).toEqual([["a", 11, "committed"], ["b", 12, "committed"]]);
    expect(ops[0]?.participantId).toBe("me");
  });

  it("drops strokes the server has already confirmed", () => {
    const ops = optimisticDrawOps([stroke("a"), stroke("b")], new Set(["a"]), "me", 10);
    expect(ops.map((op) => op.id)).toEqual(["b"]);
  });
});
