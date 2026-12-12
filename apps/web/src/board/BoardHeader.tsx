import { useState } from "react";
import { Logo } from "../components/Logo";
import { copyBoardLink } from "./shareLink";

export function BoardHeader({ roomId, connection, peerConnected, onShowTour }: {
  roomId: string;
  onShowTour: () => void;
  connection: "connecting" | "connected" | "disconnected" | "error";
  peerConnected: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const copyRoomLink = async () => {
    if (await copyBoardLink(roomId)) {
      setCopied(true);
      setCopyFailed(false);
      window.setTimeout(() => { setCopied(false); setCopyFailed(false); }, 1800);
    } else {
      setCopied(false);
      setCopyFailed(true);
      window.setTimeout(() => setCopyFailed(false), 1800);
    }
  };

  return (
    <header className="board-header">
      <a className="brand board-brand" href="/" aria-label="DuoBoard home"><Logo small /><span>DuoBoard</span></a>
      <div className="board-title"><span className={`board-title-dot ${connection}`} /><span>Untitled board</span><span className="local-only-tag">{connection === "connected" ? peerConnected ? "PEER HERE" : "WAITING" : connection.toUpperCase()}</span></div>
      <div className="board-actions">
        <div className="room-code"><span>BOARD CODE</span><code>{roomId}</code></div>
        <button className="tour-replay" type="button" aria-label="Take the tour" title="Take the tour" onClick={onShowTour}>?</button>
        <button className="share-button" data-tour="share" onClick={() => void copyRoomLink()}>{copied ? "Copied!" : copyFailed ? "Copy failed" : "Share board"} <span aria-hidden="true">↗</span></button>
      </div>
    </header>
  );
}
