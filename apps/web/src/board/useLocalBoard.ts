import { useCallback, useEffect, useRef, useState } from "react";
import {
  LIMITS,
  reduceDocument,
  sortedVisibleOps,
  type BoardDoc,
  type Op
} from "@duoboard/shared";
import type { ActiveStroke } from "./config";
import { loadDocument, saveDocument, type PendingStroke } from "./localDocument";
import { RealtimeSocket } from "./realtimeSocket";
import { optimisticDrawOps } from "./optimisticOps";
import { clearResumeHint, readResumeHint, saveResumeHint } from "./resumeHint";
import type { TakeoverReason } from "./TakeoverDialog";

type ConnectionState = "connecting" | "connected" | "disconnected" | "error";
export interface RemoteCursor {
  participantId: string;
  x: number;
  y: number;
  drawing: boolean;
}
type ServerAck = { ok: true; participantId?: string; token?: string | null; doc?: SerializedDoc; peerConnected?: boolean; seq?: number }
  | { ok: false; code: string };
interface SerializedDoc {
  seq: number;
  ops: Op[];
  redo: Record<string, string[]>;
}

const tokenStorageKey = (roomId: string) => `duoboard:token:${roomId}`;
const tabIdentityKey = "duoboard:tab-identity";

interface TabLockLease {
  users: number;
  acquired: Promise<boolean>;
  releaseHeld: () => void;
  request: Promise<void>;
  releaseTimer?: ReturnType<typeof setTimeout>;
}

const tabLockLeases = new Map<string, TabLockLease>();

function acquireTabLock(name: string): { acquired: Promise<boolean>; release: () => void } {
  let lease = tabLockLeases.get(name);
  if (!lease) {
    let releaseHeld = () => {};
    const held = new Promise<void>((resolve) => { releaseHeld = resolve; });
    let resolveAcquired!: (value: boolean) => void;
    let rejectAcquired!: (cause: unknown) => void;
    const acquired = new Promise<boolean>((resolve, reject) => {
      resolveAcquired = resolve;
      rejectAcquired = reject;
    });
    const request = navigator.locks.request(name, { mode: "exclusive", ifAvailable: true }, async (lock) => {
      if (!lock) {
        resolveAcquired(false);
        return;
      }
      resolveAcquired(true);
      await held;
    });
    const requestComplete: Promise<void> = request.then(() => {}, (cause: unknown) => {
      rejectAcquired(cause);
    });
    const createdLease: TabLockLease = { users: 0, acquired, releaseHeld, request: requestComplete };
    tabLockLeases.set(name, createdLease);
    lease = createdLease;
  }
  const activeLease = lease;
  activeLease.users += 1;
  if (activeLease.releaseTimer) clearTimeout(activeLease.releaseTimer);

  return {
    acquired: activeLease.acquired,
    release: () => {
      const current = tabLockLeases.get(name);
      if (current !== activeLease) return;
      activeLease.users -= 1;
      if (activeLease.users !== 0) return;
      activeLease.releaseTimer = setTimeout(() => {
        if (activeLease.users !== 0) return;
        activeLease.releaseHeld();
        void activeLease.request.then(() => {
          if (activeLease.users === 0 && tabLockLeases.get(name) === activeLease) tabLockLeases.delete(name);
        });
      }, 0);
    }
  };
}

function documentFromServer(value: SerializedDoc): BoardDoc {
  return {
    seq: value.seq,
    ops: new Map(value.ops.map((op) => [op.id, op])),
    redo: value.redo ?? {}
  };
}

function countDocumentPoints(document: BoardDoc): number {
  return Array.from(document.ops.values()).reduce((count, op) =>
    count + (op.kind === "draw" ? op.points.length / 2 : 0), 0);
}

export function persistRoomToken(roomId: string, token: string): void {
  sessionStorage.setItem(tokenStorageKey(roomId), token);
}

export function useLocalBoard(roomId: string) {
  const [loadedDocument] = useState(() => loadDocument(roomId));
  const initialDocument = loadedDocument.document;
  const documentRef = useRef<BoardDoc>(initialDocument);
  const pendingOutbox = useRef<PendingStroke[]>(loadedDocument.outbox);
  const [version, setVersion] = useState(0);
  const [outboxVersion, setOutboxVersion] = useState(0);
  const [connection, setConnection] = useState<ConnectionState>("connecting");
  const [peerConnected, setPeerConnected] = useState(false);
  const [remoteCursor, setRemoteCursor] = useState<RemoteCursor | null>(null);
  const [error, setError] = useState(loadedDocument.error ?? "");
  const [tabReady, setTabReady] = useState(false);
  const [takeover, setTakeover] = useState<TakeoverReason | null>(null);
  const takeoverActionRef = useRef<(() => void) | null>(null);
  const [hasJoined, setHasJoined] = useState(false);
  const participantRef = useRef("");
  const hasJoinedRef = useRef(false);
  const socketRef = useRef<RealtimeSocket | null>(null);
  const activeStrokeIds = useRef(new Set<string>());
  const pendingCancelIds = useRef(new Set<string>());
  const sentPointCounts = useRef(new Map<string, number>());
  const shapeStrokeIds = useRef(new Set<string>());
  const outboxReplayActive = useRef(false);
  // Finished by me, not yet confirmed by the server: keep showing them so they never blink out.
  const optimisticStrokes = useRef(new Map<string, PendingStroke>());
  const lastCursorSentAt = useRef(-Infinity);

  const sendCursor = useCallback((x: number, y: number, drawing: boolean) => {
    const socket = socketRef.current;
    const now = performance.now();
    if (!socket?.connected || connection !== "connected" || now - lastCursorSentAt.current < 1000 / LIMITS.cursorRatePerSecond) return;
    lastCursorSentAt.current = now;
    socket.emit("cursor:move", { x, y, drawing });
  }, [connection]);

  const hideCursor = useCallback(() => {
    const socket = socketRef.current;
    if (socket?.connected && connection === "connected") socket.emit("cursor:hide", {});
  }, [connection]);

  const replayOutbox = useCallback(() => {
    const socket = socketRef.current;
    if (!socket?.connected || outboxReplayActive.current) return;
    outboxReplayActive.current = true;
    const sendNext = () => {
      const stroke = pendingOutbox.current[0];
      if (!stroke) {
        outboxReplayActive.current = false;
        setError((current) => current.startsWith("Could not sync offline strokes:") ? "" : current);
        return;
      }
      socket.timeout(5000).emit("drawing:put", { ...stroke, offlineReplay: true }, (timeoutError: Error | null, ack?: ServerAck) => {
        if (timeoutError || !ack?.ok) {
          outboxReplayActive.current = false;
          const reason = timeoutError ? "request timed out" : ack && !ack.ok ? ack.code : "no response";
          setError(`Could not sync offline strokes: ${reason}. Your saved stroke will be retried.`);
          return;
        }
        pendingOutbox.current = pendingOutbox.current.filter((item) => item.opId !== stroke.opId);
        setOutboxVersion((current) => current + 1);
        sendNext();
      });
    };
    sendNext();
  }, []);

  const apply = useCallback((action: Parameters<typeof reduceDocument>[1]) => {
    const next = reduceDocument(documentRef.current, action);
    if (next === documentRef.current) return;
    documentRef.current = next;
    setVersion((current) => current + 1);
  }, []);

  const reportAck = useCallback((ack: ServerAck | undefined, event: string) => {
    if (!ack) {
      setError(`No response received for ${event}. Reconnect and try again.`);
      return false;
    }
    if (!ack.ok) {
      setError(`${event} failed (${ack.code}).`);
      return false;
    }
    setError((current) =>
      current.startsWith("This stroke reached the 5,000-point server limit") ||
      current.startsWith("Could not sync offline strokes:")
        ? current
        : ""
    );
    return true;
  }, []);

  const emit = useCallback((event: string, payload: unknown, onResult?: (ack: ServerAck | undefined) => void) => {
    const socket = socketRef.current;
    if (!socket?.connected) {
      setError("You are offline. Reconnect before editing the board.");
      onResult?.(undefined);
      return;
    }
    socket.timeout(5000).emit(event, payload, (timeoutError: Error | null, result?: ServerAck) => {
      if (timeoutError) {
        setError(`No response received for ${event}. Reconnect and try again.`);
        onResult?.(undefined);
        return;
      }
      reportAck(result, event);
      onResult?.(result);
    });
  }, [reportAck]);

  useEffect(() => {
    const socket = new RealtimeSocket(roomId);
    socketRef.current = socket;
    let cancelled = false;
    let releaseTabLock: (() => void) | null = null;
    let releaseStolenLock: (() => void) | null = null;
    let lockName = "";

    const sync = (doc: SerializedDoc) => {
      if (!doc || !Array.isArray(doc.ops) || typeof doc.seq !== "number") {
        setError("The server sent an invalid board document.");
        return;
      }
      documentRef.current = documentFromServer(doc);
      // A fresh snapshot is authoritative: nothing the server doesn't know about stays on screen.
      optimisticStrokes.current.clear();
      setVersion((current) => current + 1);
    };

    socket.on("connect", () => {
      setConnection("connecting");
      setPeerConnected(false);
      let token: string | undefined;
      try {
        token = sessionStorage.getItem(tokenStorageKey(roomId)) ?? undefined;
        if (!token) {
          token = localStorage.getItem(tokenStorageKey(roomId)) ?? undefined;
          if (token) {
            sessionStorage.setItem(tokenStorageKey(roomId), token);
            localStorage.removeItem(tokenStorageKey(roomId));
          }
        }
      } catch (cause) {
        setError(`Could not read the room access token: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
      socket.timeout(5000).emit("room:join", { v: 1, roomId, ...(token ? { token } : {}) },
        (timeoutError: Error | null, ack?: ServerAck) => {
          if (timeoutError || !ack) {
            setConnection("error");
            setError("Joining the board timed out. Check your connection and reload to retry.");
            return;
          }
          if (!ack.ok) {
            setConnection("error");
            const hint = ack.code === "ROOM_FULL" && !token ? readResumeHint(roomId) : null;
            if (hint) {
              // Probably the same person in another tab: offer to move the seat here.
              socket.disconnect();
              takeoverActionRef.current = () => {
                try {
                  persistRoomToken(roomId, hint);
                } catch (cause) {
                  setError(`Could not save your room access token: ${cause instanceof Error ? cause.message : String(cause)}`);
                  return;
                }
                setTakeover(null);
                setError("");
                setConnection("connecting");
                socket.connect();
              };
              setTakeover("seat-taken");
              return;
            }
            if (ack.code === "INVALID_ROOM") clearResumeHint(roomId);
            setError(ack.code === "ROOM_FULL"
              ? "This board already has two people."
              : `Could not join this board (${ack.code}).`);
            return;
          }
          if (!ack.participantId || !ack.doc) {
            setConnection("error");
            setError("The server returned an incomplete room invitation.");
            return;
          }
          participantRef.current = ack.participantId;
          hasJoinedRef.current = true;
          setHasJoined(true);
          setError(loadedDocument.error && ack.doc.ops.length === 0 ? loadedDocument.error : "");
          setTakeover(null);
          const activeToken = ack.token ?? token;
          if (activeToken) saveResumeHint(roomId, activeToken);
          if (ack.token) {
            try {
              persistRoomToken(roomId, ack.token);
            } catch (cause) {
              setError(`Could not save your room access token: ${cause instanceof Error ? cause.message : String(cause)}`);
            }
          }
          const cachedVisibleDrawings = sortedVisibleOps(initialDocument)
            .filter((op): op is Extract<Op, { kind: "draw" }> => op.kind === "draw" && op.status === "committed");
          sync(ack.doc);
          if (ack.doc.ops.length === 0 && cachedVisibleDrawings.length > 0) {
            const restoreNext = (index: number) => {
              const op = cachedVisibleDrawings[index];
              if (!op) return;
              if (op.points.length / 2 > 5000) {
                setError("A saved local stroke is too large to restore to the shared board.");
                return;
              }
              socket.timeout(5000).emit("drawing:put", {
                opId: crypto.randomUUID(),
                tool: op.tool,
                color: op.color,
                width: op.width,
                points: op.points
              }, (timeoutError: Error | null, migrationAck?: ServerAck) => {
                if (timeoutError) {
                  setError("Restoring a saved local stroke timed out.");
                } else if (!migrationAck) {
                  setError("The server did not acknowledge a saved local stroke.");
                } else if (!migrationAck.ok) {
                  setError(`Could not restore a saved local stroke (${migrationAck.code}).`);
                } else restoreNext(index + 1);
              });
            };
            restoreNext(0);
          }
          setPeerConnected(Boolean(ack.peerConnected));
          setConnection("connected");
          replayOutbox();
          for (const opId of pendingCancelIds.current) {
            socket.timeout(5000).emit("drawing:cancel", { opId }, (timeoutError: Error | null, cancelAck?: ServerAck) => {
              if (!timeoutError && (cancelAck?.ok || cancelAck?.code === "NOTHING_TO_DO")) {
                pendingCancelIds.current.delete(opId);
              } else {
                const reason = timeoutError ? "timeout"
                  : cancelAck && !cancelAck.ok ? cancelAck.code
                    : "no response";
                setError(`Could not cancel an interrupted stroke (${reason}).`);
              }
            });
          }
        });
    });
    socket.on("disconnect", () => {
      optimisticStrokes.current.clear();
      setConnection("disconnected");
      setPeerConnected(false);
      setRemoteCursor(null);
      for (const opId of activeStrokeIds.current) pendingCancelIds.current.add(opId);
      activeStrokeIds.current.clear();
      sentPointCounts.current.clear();
      shapeStrokeIds.current.clear();
    });
    socket.on("connect_error", (cause: Error) => {
      setConnection("disconnected");
      setError(`Connection failed: ${cause.message}`);
    });
    socket.on("session:replaced", () => {
      setConnection("error");
      setPeerConnected(false);
      setRemoteCursor(null);
      socket.disconnect();
      takeoverActionRef.current = () => {
        setTakeover(null);
        setError("");
        setConnection("connecting");
        socket.connect();
      };
      setTakeover("moved");
    });
    const handleOffline = () => {
      if (!hasJoinedRef.current) return;
      setConnection("disconnected");
      setPeerConnected(false);
      setRemoteCursor(null);
    };
    const handleOnline = () => {
      if (!hasJoinedRef.current) return;
      if (socket.connected) {
        setConnection("connected");
        replayOutbox();
      } else {
        setConnection("connecting");
        socket.connect();
      }
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    socket.on("canvas:sync", sync);
    socket.on("room:peer", (peer: unknown) => {
      if (!peer || typeof peer !== "object" || !("connected" in peer) || typeof peer.connected !== "boolean") return;
      setPeerConnected(peer.connected);
      if (!peer.connected) setRemoteCursor(null);
    });
    socket.on("cursor:move", (payload: unknown) => {
      if (payload && typeof payload === "object" && "participantId" in payload &&
          "x" in payload && "y" in payload && "drawing" in payload &&
          typeof payload.participantId === "string" &&
          typeof payload.x === "number" && Number.isFinite(payload.x) &&
          typeof payload.y === "number" && Number.isFinite(payload.y) &&
          typeof payload.drawing === "boolean") {
        setRemoteCursor({
          participantId: payload.participantId,
          x: payload.x,
          y: payload.y,
          drawing: payload.drawing
        });
      }
    });
    socket.on("cursor:hide", (payload: unknown) => {
      if (!payload || typeof payload !== "object" || !("participantId" in payload) ||
          typeof payload.participantId !== "string") return;
      setRemoteCursor((current) => current?.participantId === payload.participantId ? null : current);
    });

    const applyDrawing = (op: Op) => {
      if (!op || typeof op.id !== "string") {
        setError("The server sent an invalid drawing operation.");
        return;
      }
      if (op.participantId === participantRef.current) {
        if (op.status === "active") return;
        activeStrokeIds.current.delete(op.id);
        sentPointCounts.current.delete(op.id);
        shapeStrokeIds.current.delete(op.id);
        optimisticStrokes.current.delete(op.id);
      }
      apply({ type: "upsert", op });
    };
    socket.on("drawing:begin", applyDrawing);
    socket.on("drawing:update", applyDrawing);
    socket.on("drawing:end", applyDrawing);
    socket.on("drawing:put", applyDrawing);
    socket.on("canvas:clear", applyDrawing);
    socket.on("drawing:cancel", ({ opId }: { opId: string }) => apply({ type: "cancel", opId }));
    socket.on("drawing:undo", ({ opId }: { opId: string; status: "undone" }) => {
      const op = documentRef.current.ops.get(opId);
      if (op) apply({ type: "undo", participantId: op.participantId, opId });
    });
    socket.on("drawing:redo", ({ opId }: { opId: string; status: "committed" }) => {
      const op = documentRef.current.ops.get(opId);
      if (op) apply({ type: "redo", participantId: op.participantId, opId });
    });
    if (!navigator.locks) {
      setConnection("error");
      setError("This browser does not support safe multi-tab board access. Update your browser to continue.");
    } else {
      try {
        let tabIdentity = sessionStorage.getItem(tabIdentityKey);
        if (!tabIdentity) {
          tabIdentity = crypto.randomUUID();
          sessionStorage.setItem(tabIdentityKey, tabIdentity);
        }
        lockName = `duoboard-room:${roomId}:${tabIdentity}`;
        const tabLock = acquireTabLock(lockName);
        releaseTabLock = tabLock.release;
        void tabLock.acquired.then((lockAcquired) => {
          if (cancelled) return;
          if (!lockAcquired) {
            setConnection("error");
            takeoverActionRef.current = () => {
              void navigator.locks.request(lockName, { mode: "exclusive", steal: true }, async () => {
                if (cancelled) return;
                setTabReady(true);
                setTakeover(null);
                setError("");
                setConnection("connecting");
                socket.connect();
                await new Promise<void>((resolve) => { releaseStolenLock = resolve; });
              }).catch(() => {
                // Another tab stole the lock back; it will be told via session:replaced.
              });
            };
            setTakeover("duplicate");
            return;
          }
          setTabReady(true);
          socket.connect();
        }).catch((cause: unknown) => {
          if (cancelled) return;
          setConnection("error");
          setError(`Could not secure this board tab: ${cause instanceof Error ? cause.message : String(cause)}`);
        });
      } catch (cause) {
        setConnection("error");
        setError(`Could not secure this board tab: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    return () => {
      cancelled = true;
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      socket.removeAllListeners();
      socket.disconnect();
      releaseTabLock?.();
      releaseStolenLock?.();
      takeoverActionRef.current = null;
      outboxReplayActive.current = false;
      socketRef.current = null;
    };
  }, [apply, emit, initialDocument, loadedDocument.error, replayOutbox, roomId]);

  useEffect(() => {
    const failure = saveDocument(roomId, documentRef.current, pendingOutbox.current);
    if (failure) {
      setError(`Could not save this board in this browser: ${failure}`);
    } else {
      setError((current) => current.startsWith("Could not save this board in this browser:") ? "" : current);
    }
  }, [outboxVersion, roomId, version]);

  const beginStroke = useCallback((stroke: ActiveStroke) => {
    if (connection !== "connected" && !hasJoinedRef.current) return;
    if (connection !== "connected") return;
    activeStrokeIds.current.add(stroke.opId);
    sentPointCounts.current.set(stroke.opId, 1);
    if (stroke.tool !== "pencil" && stroke.tool !== "eraser") shapeStrokeIds.current.add(stroke.opId);
    emit("drawing:begin", {
      opId: stroke.opId,
      tool: stroke.tool,
      color: stroke.color,
      width: stroke.width,
      x: stroke.points[0],
      y: stroke.points[1]
    }, (ack) => {
      if (!ack?.ok) {
        activeStrokeIds.current.delete(stroke.opId);
        sentPointCounts.current.delete(stroke.opId);
        shapeStrokeIds.current.delete(stroke.opId);
      }
    });
  }, [connection, emit]);

  const updateStroke = useCallback((opId: string, points: number[]) => {
    if (connection !== "connected") return;
    const pointCount = sentPointCounts.current.get(opId) ?? 1;
    if (points.length <= 2) return;
    if (shapeStrokeIds.current.has(opId)) {
      emit("drawing:update", { opId, end: [points[2], points[3]] });
      return;
    }
    if (points.length / 2 <= pointCount) return;
    const newPointCount = points.length / 2;
    for (let from = pointCount; from < newPointCount; from += 64) {
      const end = Math.min(newPointCount, from + 64);
      emit("drawing:update", { opId, from, points: points.slice(from * 2, end * 2) });
      sentPointCounts.current.set(opId, end);
    }
  }, [connection, emit]);

  const commitStroke = useCallback((stroke: ActiveStroke) => {
    if (connection === "connected") {
      updateStroke(stroke.opId, stroke.points);
      optimisticStrokes.current.set(stroke.opId, {
        opId: stroke.opId,
        tool: stroke.tool,
        color: stroke.color,
        width: stroke.width,
        points: [...stroke.points]
      });
      setVersion((current) => current + 1);
      emit("drawing:end", { opId: stroke.opId, total: stroke.points.length / 2 }, (ack) => {
        // Only an explicit rejection removes it; a timeout may still land, so keep showing it.
        if (ack && !ack.ok && optimisticStrokes.current.delete(stroke.opId)) setVersion((current) => current + 1);
      });
      return;
    }
    if (!hasJoinedRef.current) return;
    const queuedPoints = pendingOutbox.current.reduce((count, pending) => count + pending.points.length / 2, 0);
    if (pendingOutbox.current.length >= LIMITS.opsPerRoom ||
        countDocumentPoints(documentRef.current) + queuedPoints + stroke.points.length / 2 > LIMITS.totalPointsPerRoom) {
      setError("The offline stroke queue reached this board's limits. Reconnect and sync before drawing more.");
      return;
    }
    pendingOutbox.current = [...pendingOutbox.current, {
      opId: stroke.opId,
      tool: stroke.tool,
      color: stroke.color,
      width: stroke.width,
      points: [...stroke.points]
    }];
    setOutboxVersion((current) => current + 1);
  }, [connection, emit, updateStroke]);

  const cancelStroke = useCallback((opId: string) => {
    activeStrokeIds.current.delete(opId);
    sentPointCounts.current.delete(opId);
    shapeStrokeIds.current.delete(opId);
    pendingCancelIds.current.add(opId);
    if (optimisticStrokes.current.delete(opId)) setVersion((current) => current + 1);
    if (connection !== "connected") return;
    emit("drawing:cancel", { opId }, (ack) => {
      if (ack?.ok || ack?.code === "NOTHING_TO_DO") pendingCancelIds.current.delete(opId);
    });
  }, [connection, emit]);

  const warnStrokeLimit = useCallback(() => {
    setError("This stroke reached the 5,000-point server limit; the rest of the gesture was clipped.");
  }, []);

  const clearBoard = useCallback(() => {
    if (connection === "connected") emit("canvas:clear", { opId: crypto.randomUUID() });
  }, [connection, emit]);

  const undo = useCallback(() => {
    if (connection !== "connected") return;
    const target = sortedVisibleOps(documentRef.current)
      .filter((op) => op.participantId === participantRef.current && op.status === "committed")
      .sort((a, b) => (b.endSeq ?? b.seq) - (a.endSeq ?? a.seq))[0];
    if (target) emit("drawing:undo", { opId: target.id });
  }, [connection, emit]);

  const redo = useCallback(() => {
    if (connection !== "connected") return;
    const ids = documentRef.current.redo[participantRef.current] ?? [];
    const opId = ids.at(-1);
    if (opId) emit("drawing:redo", { opId });
  }, [connection, emit]);

  const document = documentRef.current;
  const queuedPointCount = pendingOutbox.current.reduce((count, stroke) => count + stroke.points.length / 2, 0);
  const offlineCapacityReached = pendingOutbox.current.length >= LIMITS.opsPerRoom ||
    countDocumentPoints(document) + queuedPointCount + LIMITS.pointsPerOp > LIMITS.totalPointsPerRoom;
  const visibleOperations = sortedVisibleOps(document);
  const visibleIds = new Set(document.ops.keys());
  const queuedOperations: Op[] = pendingOutbox.current
    .filter((stroke) => !visibleIds.has(stroke.opId))
    .map((stroke, index) => {
      const seq = document.seq + index + 1;
      return {
        id: stroke.opId,
        participantId: participantRef.current || "offline",
        kind: "draw",
        tool: stroke.tool,
        color: stroke.color,
        width: stroke.width,
        points: stroke.points,
        seq,
        endSeq: seq,
        createdAt: 0,
        status: "committed"
      };
    });
  const confirmedOperations = [...visibleOperations, ...queuedOperations];
  const optimisticOperations = optimisticDrawOps(
    optimisticStrokes.current.values(),
    new Set([...visibleIds, ...queuedOperations.map((op) => op.id)]),
    participantRef.current,
    document.seq + queuedOperations.length
  );
  const operations = [...confirmedOperations, ...optimisticOperations].sort((a, b) => a.seq - b.seq);
  return {
    document,
    version,
    operations,
    beginStroke,
    updateStroke,
    commitStroke,
    cancelStroke,
    warnStrokeLimit,
    clearBoard,
    undo,
    redo,
    connection,
    canDraw: tabReady && (connection === "connected" || hasJoined && !offlineCapacityReached),
    pendingOutboxCount: pendingOutbox.current.length,
    offlineCapacityReached,
    retryOutbox: replayOutbox,
    remoteCursor,
    sendCursor,
    hideCursor,
    peerConnected,
    error,
    takeover,
    takeOver: () => takeoverActionRef.current?.(),
    canUndo: connection === "connected" && confirmedOperations.some((op) => op.participantId === participantRef.current && op.status === "committed"),
    canRedo: connection === "connected" && (document.redo[participantRef.current]?.length ?? 0) > 0
  };
}
