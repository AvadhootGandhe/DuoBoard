import { afterEach, describe, expect, it, vi } from "vitest";
import { clearResumeHint, readResumeHint, saveResumeHint } from "./resumeHint";

function stubStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k)
  });
  return store;
}

describe("resume hint", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("round-trips a token per room", () => {
    stubStorage();
    saveResumeHint("room-a", "tok", 1000);
    expect(readResumeHint("room-a", 2000)).toBe("tok");
    expect(readResumeHint("room-b", 2000)).toBeNull();
  });

  it("expires old hints and removes them", () => {
    const store = stubStorage();
    saveResumeHint("room-a", "tok", 0);
    expect(readResumeHint("room-a", 7 * 60 * 60 * 1000)).toBeNull();
    expect(store.size).toBe(0);
  });

  it("ignores corrupt data and can be cleared", () => {
    const store = stubStorage();
    store.set("duoboard:resume:room-a", "{not json");
    expect(readResumeHint("room-a")).toBeNull();
    saveResumeHint("room-a", "tok");
    clearResumeHint("room-a");
    expect(readResumeHint("room-a")).toBeNull();
  });

  it("does not throw when storage is blocked", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); }
    });
    expect(() => saveResumeHint("r", "t")).not.toThrow();
    expect(readResumeHint("r")).toBeNull();
    expect(() => clearResumeHint("r")).not.toThrow();
  });
});
