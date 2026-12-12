import { describe, expect, it } from "vitest";
import { clampIndex, resolveSteps, TOUR_STEPS } from "./tourSteps";

describe("tour steps", () => {
  it("has unique ids and targets", () => {
    expect(new Set(TOUR_STEPS.map((s) => s.id)).size).toBe(TOUR_STEPS.length);
    expect(new Set(TOUR_STEPS.map((s) => s.target)).size).toBe(TOUR_STEPS.length);
  });

  it("skips steps whose target is missing", () => {
    const steps = resolveSteps(TOUR_STEPS, (target) => target !== "history");
    expect(steps.some((s) => s.target === "history")).toBe(false);
    expect(steps).toHaveLength(TOUR_STEPS.length - 1);
  });

  it("ends on the peer-connection step and offers the copy button on share", () => {
    expect(TOUR_STEPS.at(-1)?.waitForPeer).toBe(true);
    expect(TOUR_STEPS.find((s) => s.id === "share")?.copyLink).toBe(true);
  });

  it("clamps indices", () => {
    expect(clampIndex(-1, 3)).toBe(0);
    expect(clampIndex(5, 3)).toBe(2);
    expect(clampIndex(1, 0)).toBe(0);
  });
});
