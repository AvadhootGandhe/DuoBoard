export type TourPlacement = "right" | "below" | "above" | "center";

export interface TourStep {
  id: string;
  /** Value of the `data-tour` attribute on the element to highlight. */
  target: string;
  title: string;
  body: string;
  placement: TourPlacement;
  /** Show a "Copy link" button in the card. */
  copyLink?: boolean;
  /** Final step that reacts to the second participant joining. */
  waitForPeer?: boolean;
}

export const TOUR_STEPS: TourStep[] = [
  {
    id: "tools",
    target: "tools",
    title: "Pick a tool",
    body: "Pencil, line, rectangle, circle and eraser. Each has a keyboard shortcut (P, L, R, O, E).",
    placement: "right"
  },
  {
    id: "style",
    target: "style",
    title: "Color and thickness",
    body: "Choose a color and drag the slider to change how thick your strokes are.",
    placement: "right"
  },
  {
    id: "history",
    target: "history",
    title: "Undo and redo",
    body: "Undo only removes your own strokes, so you never erase your friend's work by accident.",
    placement: "right"
  },
  {
    id: "canvas",
    target: "canvas",
    title: "Draw here",
    body: "Click and drag to draw. Hold Space and drag to move around, and scroll to zoom.",
    placement: "center"
  },
  {
    id: "share",
    target: "share",
    title: "Invite a friend",
    body: "Copy the board link, open a new browser window (a private window works too) and paste the link into its address bar.",
    placement: "below",
    copyLink: true
  },
  {
    id: "status",
    target: "status",
    title: "Watch it connect",
    body: "When the second window opens the link, this bar switches to “Friend is connected” and strokes and cursors show up in both windows.",
    placement: "above",
    waitForPeer: true
  }
];

/** Keeps only the steps whose target element currently exists. */
export function resolveSteps(steps: TourStep[], hasTarget: (target: string) => boolean): TourStep[] {
  return steps.filter((step) => hasTarget(step.target));
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}
