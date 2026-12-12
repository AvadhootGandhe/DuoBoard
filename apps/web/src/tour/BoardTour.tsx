import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { copyBoardLink } from "../board/shareLink";
import { clampIndex, resolveSteps, TOUR_STEPS, type TourStep } from "./tourSteps";

interface Rect { top: number; left: number; width: number; height: number }

const PAD = 6;
const GAP = 14;
const CARD_WIDTH = 320;
const MOBILE_QUERY = "(max-width: 700px)";

function findTarget(target: string): HTMLElement | null {
  const el = document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
  if (!el) return null;
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 ? el : null;
}

function cardPosition(step: TourStep, rect: Rect, cardHeight: number) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) => Math.min(Math.max(x, 12), vw - CARD_WIDTH - 12);
  const clampY = (y: number) => Math.min(Math.max(y, 12), vh - cardHeight - 12);
  switch (step.placement) {
    case "right":
      return { left: clampX(rect.left + rect.width + GAP), top: clampY(rect.top) };
    case "below":
      return { left: clampX(rect.left + rect.width - CARD_WIDTH), top: clampY(rect.top + rect.height + GAP) };
    case "above":
      return { left: clampX(rect.left), top: clampY(rect.top - cardHeight - GAP) };
    default:
      return { left: clampX(rect.left + rect.width / 2 - CARD_WIDTH / 2), top: clampY(rect.top + rect.height / 2 - cardHeight / 2) };
  }
}

export function BoardTour({ roomId, peerConnected, onClose }: {
  roomId: string;
  peerConnected: boolean;
  onClose: () => void;
}) {
  const steps = useMemo(() => resolveSteps(TOUR_STEPS, (target) => findTarget(target) !== null), []);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const [cardHeight, setCardHeight] = useState(200);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const cardRef = useRef<HTMLDivElement>(null);
  const step = steps[clampIndex(index, steps.length)];
  const isLast = index >= steps.length - 1;
  const mobile = typeof window !== "undefined" && window.matchMedia(MOBILE_QUERY).matches;

  const measure = useCallback(() => {
    if (!step) return;
    const el = findTarget(step.target);
    if (!el) { setRect(null); return; }
    const box = el.getBoundingClientRect();
    setRect({ top: box.top - PAD, left: box.left - PAD, width: box.width + PAD * 2, height: box.height + PAD * 2 });
  }, [step]);

  useLayoutEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [measure]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
    cardRef.current?.focus();
  }, [index, peerConnected, copyState]);

  const next = useCallback(() => { if (isLast) onClose(); else setIndex((i) => i + 1); }, [isLast, onClose]);
  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); onClose(); }
      else if (event.key === "ArrowRight") { event.preventDefault(); next(); }
      else if (event.key === "ArrowLeft") { event.preventDefault(); back(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, back, onClose]);

  useEffect(() => {
    if (copyState === "idle") return;
    const timer = window.setTimeout(() => setCopyState("idle"), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  if (!step || !rect) return null;

  const position = mobile ? undefined : cardPosition(step, rect, cardHeight);
  const connected = step.waitForPeer && peerConnected;

  return (
    <div className="tour-root">
      <div className="tour-blocker" onClick={onClose} aria-hidden="true" />
      <div
        className="tour-spotlight"
        aria-hidden="true"
        style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
      />
      <div
        ref={cardRef}
        className={`tour-card${mobile ? " tour-card-docked" : ""}`}
        style={position ? { ...position, width: CARD_WIDTH } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        tabIndex={-1}
      >
        <div className="tour-progress">Step {index + 1} of {steps.length}</div>
        <h2 id="tour-title">{connected ? "It works! 🎉" : step.title}</h2>
        <p>
          {connected
            ? "Your friend is connected. Draw something: it shows up in both windows instantly."
            : step.body}
        </p>
        {step.copyLink && (
          <button
            type="button"
            className="tour-copy"
            onClick={() => void copyBoardLink(roomId).then((ok) => setCopyState(ok ? "copied" : "failed"))}
          >
            {copyState === "copied" ? "Link copied ✓" : copyState === "failed" ? "Copy failed, use the Share button" : "Copy board link"}
          </button>
        )}
        <div className="tour-actions">
          <button type="button" className="tour-skip" onClick={onClose}>{isLast ? "Close" : "Skip tour"}</button>
          <span className="tour-spacer" />
          {index > 0 && <button type="button" className="tour-back" onClick={back}>Back</button>}
          <button type="button" className="tour-next" onClick={next}>{isLast ? "Done" : "Next"}</button>
        </div>
      </div>
    </div>
  );
}
