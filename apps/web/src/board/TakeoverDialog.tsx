import { useEffect, useRef } from "react";

export type TakeoverReason = "seat-taken" | "duplicate" | "moved";

const COPY: Record<TakeoverReason, { title: string; body: string }> = {
  "seat-taken": {
    title: "Already open in another tab",
    body: "You're already on this board in another tab. Switch to this tab and the other one will be disconnected."
  },
  duplicate: {
    title: "Already open in another tab",
    body: "This board is open in another copy of this tab. Switch to this tab and the other one will be disconnected."
  },
  moved: {
    title: "Board moved to another tab",
    body: "You opened this board in another tab, so this one was disconnected. Use this tab again to move it back."
  }
};

export function TakeoverDialog({ reason, onSwitch }: { reason: TakeoverReason; onSwitch: () => void }) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const copy = COPY[reason];

  useEffect(() => { buttonRef.current?.focus(); }, [reason]);

  return (
    <div className="tour-root takeover-root">
      <div className="tour-blocker takeover-blocker" aria-hidden="true" />
      <div className="tour-card takeover-card" role="alertdialog" aria-modal="true" aria-labelledby="takeover-title" aria-describedby="takeover-body">
        <h2 id="takeover-title">{copy.title}</h2>
        <p id="takeover-body">{copy.body}</p>
        <div className="tour-actions">
          <a className="tour-skip takeover-leave" href="/">Leave</a>
          <span className="tour-spacer" />
          <button ref={buttonRef} type="button" className="tour-next" onClick={onSwitch}>Switch to this tab</button>
        </div>
      </div>
    </div>
  );
}
