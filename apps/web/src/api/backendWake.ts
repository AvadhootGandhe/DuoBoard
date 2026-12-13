export interface WaitForBackendOptions {
  url: string;
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
  intervalMs?: number;
  attemptTimeoutMs?: number;
  totalTimeoutMs?: number;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

async function probe(url: string, fetchFn: typeof fetch, attemptTimeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetchFn(url, { cache: "no-store", signal: controller.signal });
    if (!response.ok) return false;
    const body = (await response.json()) as { ok?: unknown };
    return body.ok === true;
  } catch {
    // Cold Render instances answer without CORS headers or drop the connection: not ready yet.
    return false;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Polls a health endpoint until it reports ok. Resolves "aborted" if the signal fires first. */
export async function waitForBackend({
  url,
  fetchFn = fetch,
  signal,
  intervalMs = 3000,
  attemptTimeoutMs = 8000,
  totalTimeoutMs = 180_000
}: WaitForBackendOptions): Promise<"ready" | "timeout" | "aborted"> {
  const startedAt = Date.now();
  while (!signal?.aborted) {
    if (await probe(url, fetchFn, attemptTimeoutMs, signal)) return "ready";
    if (signal?.aborted) break;
    if (Date.now() - startedAt >= totalTimeoutMs) return "timeout";
    await sleep(intervalMs, signal);
  }
  return "aborted";
}
