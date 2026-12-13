import { useCallback, useEffect, useState, type ReactNode } from "react";
import { apiEndpoint } from "../api/endpoints";
import { waitForBackend } from "../api/backendWake";
import { Logo } from "./Logo";

type GateState = "checking" | "waiting" | "ready" | "failed";

const SHOW_OVERLAY_AFTER_MS = 700;

export const BACKEND_STARTING_MESSAGE = "Backend is starting please wait, free tier issues :((";

function healthUrl(): string | null {
  // No separate backend configured (local dev via the Vite proxy): nothing to wake up.
  if (!import.meta.env.VITE_DUOBOARD_BACKEND_URL) return null;
  return apiEndpoint("/healthz");
}

export function BackendGate({ children }: { children: ReactNode }) {
  const [url] = useState(healthUrl);
  const [state, setState] = useState<GateState>(url ? "checking" : "ready");
  const [attempt, setAttempt] = useState(0);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const startedAt = Date.now();
    setState("checking");
    setElapsed(0);
    const overlayTimer = setTimeout(() => setState((s) => (s === "checking" ? "waiting" : s)), SHOW_OVERLAY_AFTER_MS);
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    void waitForBackend({ url, signal: controller.signal }).then((result) => {
      if (result === "ready") setState("ready");
      else if (result === "timeout") setState("failed");
    });
    return () => {
      controller.abort();
      clearTimeout(overlayTimer);
      clearInterval(tick);
    };
  }, [url, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (state === "ready") return <>{children}</>;
  if (state === "checking") return null;

  return (
    <div className="backend-gate">
      <div className="backend-card">
        <Logo />
        {state === "waiting" ? (
          <div role="status" aria-live="polite">
            <span className="backend-spinner" aria-hidden="true" />
            <p className="backend-message">{BACKEND_STARTING_MESSAGE}</p>
            <p className="backend-elapsed">{elapsed}s</p>
          </div>
        ) : (
          <div role="alert">
            <p className="backend-message">The server still isn't responding.</p>
            <p className="backend-elapsed">Check that the backend is running on Render, then try again.</p>
            <button type="button" className="tour-next backend-retry" onClick={retry}>Try again</button>
          </div>
        )}
      </div>
    </div>
  );
}
