import type { DrawOp } from "@duoboard/shared";
import type { PendingStroke } from "./localDocument";

/**
 * Strokes the local user has finished drawing but the server has not confirmed yet are shown from
 * this list so they never disappear while the round-trip completes. Once the document holds the
 * confirmed op with the same id, the confirmed copy wins and the optimistic one is ignored.
 */
export function optimisticDrawOps(
  optimistic: Iterable<PendingStroke>,
  knownIds: { has(id: string): boolean },
  participantId: string,
  seqBase: number
): DrawOp[] {
  const result: DrawOp[] = [];
  for (const stroke of optimistic) {
    if (knownIds.has(stroke.opId)) continue;
    const seq = seqBase + result.length + 1;
    result.push({
      id: stroke.opId,
      participantId: participantId || "local",
      kind: "draw",
      tool: stroke.tool,
      color: stroke.color,
      width: stroke.width,
      points: stroke.points,
      seq,
      endSeq: seq,
      createdAt: 0,
      status: "committed"
    });
  }
  return result;
}
