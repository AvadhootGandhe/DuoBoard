import { useState } from "react";
import { Logo } from "../components/Logo";

export function BoardHeader({ roomId, connection, peerConnected }: {
  roomId: string;
  connection: "connecting" | "connected" | "disconnected" | "error";
  peerConnected: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const copyRoomLink = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/b/${roomId}`);
      setCopied(true);
      setCopyFailed(false);
      window.setTimeout(() => { setCopied(false); setCopyFailed(false); }, 1800);
    } catch {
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
        <button className="share-button" onClick={() => void copyRoomLink()}>{copied ? "Copied!" : copyFailed ? "Copy failed" : "Share board"} <span aria-hidden="true">↗</span></button>
      </div>
    </header>
  );
}
