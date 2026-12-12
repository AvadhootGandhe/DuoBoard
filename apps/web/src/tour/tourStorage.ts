export const TOUR_STORAGE_KEY = "duoboard:tour-done";

export function hasSeenTour(): boolean {
  try {
    return localStorage.getItem(TOUR_STORAGE_KEY) === "1";
  } catch {
    // Storage can be blocked; treat as seen so the tour never nags in that case.
    return true;
  }
}

export function markTourSeen(): void {
  try {
    localStorage.setItem(TOUR_STORAGE_KEY, "1");
  } catch {
    // Ignore storage failures.
  }
}
