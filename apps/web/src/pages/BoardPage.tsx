import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import type { Tool } from "@duoboard/shared";
import { BoardCanvas } from "../board/BoardCanvas";
import { BoardHeader } from "../board/BoardHeader";
import { BoardToolbar } from "../board/BoardToolbar";
import { useLocalBoard } from "../board/useLocalBoard";
import { COLORS } from "../board/config";
import { TakeoverDialog } from "../board/TakeoverDialog";
import { BoardTour } from "../tour/BoardTour";
import { hasSeenTour, markTourSeen } from "../tour/tourStorage";

export default function BoardPage() {
  const { roomId = "" } = useParams();
  const [tool, setTool] = useState<Tool>("pencil");
  const [color, setColor] = useState(COLORS[0] ?? "#20242c");
  const [width, setWidth] = useState(4);
  const board = useLocalBoard(roomId);
  const [tourOpen, setTourOpen] = useState(false);
  const boardReady = board.connection !== "connecting" && !board.takeover;

  useEffect(() => {
    if (boardReady && !hasSeenTour()) setTourOpen(true);
  }, [boardReady]);

  const closeTour = () => {
    markTourSeen();
    setTourOpen(false);
  };

  if (!/^[A-Za-z0-9_-]{22}$/.test(roomId)) return <Navigate to="/" replace />;

  return (
    <main className="board-app">
      <BoardHeader
        roomId={roomId}
        connection={board.connection}
        peerConnected={board.peerConnected}
        onShowTour={() => setTourOpen(true)}
      />
      <div className="board-workspace">
        <BoardToolbar
          tool={tool}
          setTool={setTool}
          color={color}
          setColor={setColor}
          width={width}
          setWidth={setWidth}
          canUndo={board.canUndo}
          canRedo={board.canRedo}
          canClear={board.connection === "connected"}
          undo={board.undo}
          redo={board.redo}
          clearBoard={board.clearBoard}
        />
        <BoardCanvas
          operations={board.operations}
          version={board.version}
          tool={tool}
          color={color}
          width={width}
          setTool={setTool}
          canDraw={board.canDraw}
          beginStroke={board.beginStroke}
          updateStroke={board.updateStroke}
          commitStroke={board.commitStroke}
          cancelStroke={board.cancelStroke}
          warnStrokeLimit={board.warnStrokeLimit}
          undo={board.undo}
          redo={board.redo}
          remoteCursor={board.remoteCursor}
          sendCursor={board.sendCursor}
          hideCursor={board.hideCursor}
        />
      </div>
      <div className={`board-status ${board.connection}`} data-tour="status">
        <span className="status-dot" aria-hidden="true" />
        <span role="status">
          {board.connection === "connected"
            ? board.peerConnected ? "Friend is connected" : "Connected · waiting for your friend"
            : board.connection === "connecting" ? "Connecting to shared board…"
              : board.connection === "error" ? "Could not join this board" : "Connection lost · reconnecting…"}
        </span>
        {board.pendingOutboxCount > 0 && (
          <>
            <span className="offline-strokes" role="status">
              {board.pendingOutboxCount} offline {board.pendingOutboxCount === 1 ? "stroke" : "strokes"} saved
            </span>
            {board.connection === "connected" && (
              <button className="retry-sync-button" type="button" onClick={board.retryOutbox}>
                Retry sync
              </button>
            )}
          </>
        )}
        {board.connection === "disconnected" && board.offlineCapacityReached && (
          <span className="board-error" role="alert">Reconnect and sync before adding more offline strokes.</span>
        )}
        {board.error && <span className="board-error" role="alert">{board.error}</span>}
      </div>
      {board.takeover && <TakeoverDialog reason={board.takeover} onSwitch={board.takeOver} />}
      {tourOpen && boardReady && !board.takeover && (
        <BoardTour roomId={roomId} peerConnected={board.peerConnected} onClose={closeTour} />
      )}
    </main>
  );
}
