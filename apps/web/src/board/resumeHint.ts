const HINT_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const hintKey = (roomId: string) => `duoboard:resume:${roomId}`;

/**
 * Browser-wide record of the most recent seat token for a board. Per-tab sessionStorage stays the
 * primary token source; this only lets a *new* tab offer to take that seat over.
 */
export function saveResumeHint(roomId: string, token: string, now = Date.now()): void {
  try {
    localStorage.setItem(hintKey(roomId), JSON.stringify({ token, at: now }));
  } catch {
    // Storage can be blocked; switching tabs just won't be offered.
  }
}

export function readResumeHint(roomId: string, now = Date.now()): string | null {
  try {
    const raw = localStorage.getItem(hintKey(roomId));
    if (!raw) return null;
    const value = JSON.parse(raw) as { token?: unknown; at?: unknown };
    if (typeof value.token !== "string" || value.token.length === 0 ||
        typeof value.at !== "number" || now - value.at > HINT_MAX_AGE_MS || value.at > now + 60_000) {
      clearResumeHint(roomId);
      return null;
    }
    return value.token;
  } catch {
    return null;
  }
}

export function clearResumeHint(roomId: string): void {
  try {
    localStorage.removeItem(hintKey(roomId));
  } catch {
    // Ignore.
  }
}
