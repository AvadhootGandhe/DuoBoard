import { describe, expect, it, vi } from "vitest";
import { waitForBackend } from "./backendWake";

const ok = () => new Response(JSON.stringify({ ok: true }), { status: 200 });

describe("waitForBackend", () => {
  it("resolves ready when the first probe succeeds", async () => {
    const fetchFn = vi.fn().mockResolvedValue(ok());
    await expect(waitForBackend({ url: "https://x/healthz", fetchFn, intervalMs: 1 })).resolves.toBe("ready");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("keeps retrying through network errors, 503s and ok:false until ready", async () => {
    const fetchFn = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response("loading", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: false }), { status: 200 }))
      .mockResolvedValueOnce(new Response("not json", { status: 200 }))
      .mockResolvedValueOnce(ok());
    await expect(waitForBackend({ url: "https://x/healthz", fetchFn, intervalMs: 1 })).resolves.toBe("ready");
    expect(fetchFn).toHaveBeenCalledTimes(5);
  });

  it("times out when the backend never comes up", async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(waitForBackend({ url: "https://x/healthz", fetchFn, intervalMs: 5, totalTimeoutMs: 30 }))
      .resolves.toBe("timeout");
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    const fetchFn = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    const result = waitForBackend({ url: "https://x/healthz", fetchFn, intervalMs: 1000, signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(result).resolves.toBe("aborted");
  });

  it("aborts a hung attempt after the per-attempt timeout", async () => {
    const fetchFn = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    await expect(waitForBackend({
      url: "https://x/healthz", fetchFn,
      intervalMs: 1, attemptTimeoutMs: 10, totalTimeoutMs: 40
    })).resolves.toBe("timeout");
  });
});
