import { afterEach, describe, expect, it, vi } from "vitest";
import { hasSeenTour, markTourSeen, TOUR_STORAGE_KEY } from "./tourStorage";

describe("tour storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("remembers completion", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v)
    });
    expect(hasSeenTour()).toBe(false);
    markTourSeen();
    expect(store.get(TOUR_STORAGE_KEY)).toBe("1");
    expect(hasSeenTour()).toBe(true);
  });

  it("treats blocked storage as seen and does not throw", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); }
    });
    expect(hasSeenTour()).toBe(true);
    expect(() => markTourSeen()).not.toThrow();
  });
});
