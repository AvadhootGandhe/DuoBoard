import { describe, expect, it } from "vitest";
import { quantise, screenToWorld, worldToScreen } from "./geometry.js";

describe("geometry", () => {
  it("round-trips through the camera transform", () => {
    const camera = { x: -40, y: 23, zoom: 1.5 };
    const point = { x: 8.3, y: -3.2 };
    const result = screenToWorld(worldToScreen(point, camera), camera);
    expect(result.x).toBeCloseTo(point.x);
    expect(result.y).toBeCloseTo(point.y);
  });

  it("bounds and quantises finite coordinates", () => {
    expect(quantise(1.26)).toBe(1.3);
    expect(quantise(200_000)).toBe(100_000);
    expect(() => quantise(Infinity)).toThrow();
  });
});
