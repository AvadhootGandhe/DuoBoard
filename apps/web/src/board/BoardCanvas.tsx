import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { fitCamera, screenToWorld, worldToScreen, type Camera, type Op, type Point, type Tool } from "@duoboard/shared";
import { renderCanvas } from "./localDocument";
import { TOOLS, type ActivePointer, type ActiveStroke } from "./config";

export function BoardCanvas({
  operations, version, tool, color, width, setTool, canDraw, beginStroke, updateStroke, commitStroke, cancelStroke, warnStrokeLimit, undo, redo, remoteCursor, sendCursor, hideCursor
}: {
  operations: Op[];
  version: number;
  tool: Tool;
  color: string;
  width: number;
  setTool: (tool: Tool) => void;
  canDraw: boolean;
  beginStroke: (stroke: ActiveStroke) => void;
  updateStroke: (opId: string, points: number[]) => void;
  commitStroke: (stroke: ActiveStroke) => void;
  cancelStroke: (opId: string) => void;
  warnStrokeLimit: () => void;
  undo: () => void;
  redo: () => void;
  remoteCursor: { participantId: string; x: number; y: number; drawing: boolean } | null;
  sendCursor: (x: number, y: number, drawing: boolean) => void;
  hideCursor: () => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const activePointer = useRef<ActivePointer | null>(null);
  const updateFrame = useRef<number | null>(null);
  const lastUpdateAt = useRef(0);
  const strokeLimitWarned = useRef(false);
  const spaceDown = useRef(false);
  const touchPointers = useRef(new Map<number, { position: { x: number; y: number }; downAt: number }>());
  const penActive = useRef(false);
  const penLastUsedAt = useRef(-Infinity);
  const cameraRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 });
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [isSpaceDown, setIsSpaceDown] = useState(false);

  const changeCamera = useCallback((next: Camera) => {
    cameraRef.current = next;
    setCamera(next);
  }, []);

  const fitView = useCallback(() => {
    if (viewport.width && viewport.height) changeCamera(fitCamera(viewport.width, viewport.height));
  }, [changeCamera, viewport.height, viewport.width]);

  const adjustZoom = useCallback((factor: number, anchor?: Point) => {
    if (!viewport.width || !viewport.height) return;
    const screenPoint = anchor ?? { x: viewport.width / 2, y: viewport.height / 2 };
    const old = cameraRef.current;
    const worldX = screenPoint.x / old.zoom + old.x;
    const worldY = screenPoint.y / old.zoom + old.y;
    const zoom = Math.min(4, Math.max(0.25, old.zoom * factor));
    changeCamera({ x: worldX - screenPoint.x / zoom, y: worldY - screenPoint.y / zoom, zoom });
  }, [changeCamera, viewport.height, viewport.width]);

  const drawPreview = useCallback((stroke: ActiveStroke) => {
    const canvas = previewRef.current;
    if (!canvas) return;
    renderCanvas(canvas, viewport.width, viewport.height, cameraRef.current.zoom, cameraRef.current.x, cameraRef.current.y, window.devicePixelRatio || 1, [{
      id: "preview",
      participantId: "local",
      seq: 0,
      endSeq: 0,
      createdAt: 0,
      status: "committed",
      kind: "draw",
      tool: stroke.tool,
      color: stroke.color,
      width: stroke.width,
      points: stroke.points
    }]);
  }, [viewport.height, viewport.width]);

  const cancelQueuedUpdate = () => {
    if (updateFrame.current !== null) cancelAnimationFrame(updateFrame.current);
    updateFrame.current = null;
  };

  useEffect(() => {
    if (canDraw) return;
    const active = activePointer.current;
    if (active?.kind === "draw") cancelStroke(active.stroke.opId);
    activePointer.current = null;
    touchPointers.current.clear();
    penActive.current = false;
    penLastUsedAt.current = performance.now();
    cancelQueuedUpdate();
    if (previewRef.current) {
      renderCanvas(previewRef.current, viewport.width, viewport.height, cameraRef.current.zoom, cameraRef.current.x, cameraRef.current.y, window.devicePixelRatio || 1, []);
    }
  }, [canDraw, cancelStroke, viewport.height, viewport.width]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (viewport.width && viewport.height) changeCamera(fitCamera(viewport.width, viewport.height));
  }, [changeCamera, viewport.height, viewport.width]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !viewport.width || !viewport.height) return;
    const drawings = operations.filter((op): op is Extract<Op, { kind: "draw" }> => op.kind === "draw");
    renderCanvas(canvas, viewport.width, viewport.height, camera.zoom, camera.x, camera.y, Math.min(2, window.devicePixelRatio || 1), drawings);
    if (previewRef.current) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      previewRef.current.width = Math.max(1, Math.round(viewport.width * dpr));
      previewRef.current.height = Math.max(1, Math.round(viewport.height * dpr));
    }
  }, [camera, operations, version, viewport.height, viewport.width]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      if (event.code === "Space") {
        if (target instanceof HTMLElement && ["BUTTON", "A"].includes(target.tagName)) return;
        event.preventDefault();
        spaceDown.current = true;
        setIsSpaceDown(true);
        return;
      }
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
        return;
      }
      if (command && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (command || event.altKey) return;
      const key = event.key.toLowerCase();
      const selectedTool = TOOLS.find((item) => item.shortcut.toLowerCase() === key);
      if (selectedTool) setTool(selectedTool.id);
      else if (key === "+" || key === "=") adjustZoom(1.15);
      else if (key === "-" || key === "_") adjustZoom(1 / 1.15);
      else if (key === "0") fitView();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space") {
        spaceDown.current = false;
        setIsSpaceDown(false);
      }
    };
    const onBlur = () => { spaceDown.current = false; setIsSpaceDown(false); };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [adjustZoom, fitView, redo, setTool, undo]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.button !== 1) return;
    if (!canDraw && !spaceDown.current && event.button !== 1) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const position = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const now = performance.now();

    if (event.pointerType === "touch") {
      if (penActive.current || now - penLastUsedAt.current < 250) return;
      const firstTouch = touchPointers.current.size === 1 ? touchPointers.current.values().next().value : undefined;
      if (touchPointers.current.size > 0) {
        if (firstTouch && now - firstTouch.downAt <= 250) {
          event.currentTarget.setPointerCapture(event.pointerId);
          const firstPosition = firstTouch.position;
          const previousDistance = Math.max(1, Math.hypot(position.x - firstPosition.x, position.y - firstPosition.y));
          const previousCenter = { x: (position.x + firstPosition.x) / 2, y: (position.y + firstPosition.y) / 2 };
          const firstId = touchPointers.current.keys().next().value as number;
          touchPointers.current.set(event.pointerId, { position, downAt: now });
          const active = activePointer.current;
          if (active?.kind === "draw") cancelStroke(active.stroke.opId);
          cancelQueuedUpdate();
          if (previewRef.current) renderCanvas(previewRef.current, viewport.width, viewport.height, cameraRef.current.zoom, cameraRef.current.x, cameraRef.current.y, Math.min(2, window.devicePixelRatio || 1), []);
          activePointer.current = { kind: "pinch", pinch: { pointerIds: [firstId, event.pointerId], previousDistance, previousCenter } };
        }
        return;
      }
      touchPointers.current.set(event.pointerId, { position, downAt: now });
    } else if (event.pointerType === "pen") {
      penActive.current = true;
      penLastUsedAt.current = now;
    }

    event.currentTarget.setPointerCapture(event.pointerId);
    if (spaceDown.current || event.button === 1) {
      activePointer.current = { kind: "pan", pan: { pointerId: event.pointerId, previous: position } };
      const worldPosition = screenToWorld(position, cameraRef.current);
      sendCursor(worldPosition.x, worldPosition.y, false);
      return;
    }
    const point = screenToWorld(position, cameraRef.current);
    sendCursor(point.x, point.y, true);
    const points = [point.x, point.y];
    if (tool !== "pencil" && tool !== "eraser") points.push(point.x, point.y);
    const stroke = { pointerId: event.pointerId, opId: crypto.randomUUID(), tool, color, width, points };
    strokeLimitWarned.current = false;
    activePointer.current = { kind: "draw", stroke };
    beginStroke(stroke);
    drawPreview(stroke);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = activePointer.current;
    if (!active) {
      const rect = event.currentTarget.getBoundingClientRect();
      const point = screenToWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top }, cameraRef.current);
      sendCursor(point.x, point.y, false);
      return;
    }
    if (
      active.kind === "pan" && active.pan.pointerId !== event.pointerId ||
      active.kind === "draw" && active.stroke.pointerId !== event.pointerId ||
      active.kind === "pinch" && !active.pinch.pointerIds.includes(event.pointerId)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const position = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const worldPosition = screenToWorld(position, cameraRef.current);
    sendCursor(worldPosition.x, worldPosition.y, active.kind === "draw");
    if (active.kind === "pinch") {
      const stored = touchPointers.current.get(event.pointerId);
      if (stored) touchPointers.current.set(event.pointerId, { ...stored, position });
      const points = active.pinch.pointerIds.map((id) => touchPointers.current.get(id)?.position);
      if (points.length === 2 && points[0] && points[1]) {
        const distance = Math.max(1, Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y));
        const center = { x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 };
        const old = cameraRef.current;
        const worldX = active.pinch.previousCenter.x / old.zoom + old.x;
        const worldY = active.pinch.previousCenter.y / old.zoom + old.y;
        const zoom = Math.min(4, Math.max(0.25, old.zoom * distance / active.pinch.previousDistance));
        changeCamera({ x: worldX - center.x / zoom, y: worldY - center.y / zoom, zoom });
        active.pinch.previousDistance = distance;
        active.pinch.previousCenter = center;
      }
      return;
    }
    if (active.kind === "pan") {
      const dx = (position.x - active.pan.previous.x) / cameraRef.current.zoom;
      const dy = (position.y - active.pan.previous.y) / cameraRef.current.zoom;
      active.pan.previous = position;
      changeCamera({ ...cameraRef.current, x: cameraRef.current.x - dx, y: cameraRef.current.y - dy });
      return;
    }

    const nativeEvent = event.nativeEvent;
    const coalesced = typeof nativeEvent.getCoalescedEvents === "function"
      ? nativeEvent.getCoalescedEvents()
      : [];
    const samples = coalesced.length > 0 ? coalesced : [nativeEvent];
    for (const sample of samples) {
      const samplePosition = { x: sample.clientX - rect.left, y: sample.clientY - rect.top };
      const point = screenToWorld(samplePosition, cameraRef.current);
      if (active.stroke.tool === "pencil" || active.stroke.tool === "eraser") {
        const last = active.stroke.points;
        const lastWorld = last.length >= 2 ? { x: last[last.length - 2] as number, y: last[last.length - 1] as number } : null;
        const lastScreen = lastWorld ? worldToScreen(lastWorld, cameraRef.current) : null;
        if (lastScreen && Math.hypot(samplePosition.x - lastScreen.x, samplePosition.y - lastScreen.y) < 1) continue;
        if (active.stroke.points.length / 2 < 5000) active.stroke.points.push(point.x, point.y);
        else if (!strokeLimitWarned.current) {
          strokeLimitWarned.current = true;
          warnStrokeLimit();
        }
      } else {
        const startX = active.stroke.points[0] as number;
        const startY = active.stroke.points[1] as number;
        let endX = point.x;
        let endY = point.y;
        if (event.shiftKey && active.stroke.tool === "line") {
          const dx = endX - startX;
          const dy = endY - startY;
          const length = Math.hypot(dx, dy);
          const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          endX = startX + Math.cos(angle) * length;
          endY = startY + Math.sin(angle) * length;
        } else if (event.shiftKey && active.stroke.tool === "rect") {
          const dx = endX - startX;
          const dy = endY - startY;
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          endX = startX + Math.sign(dx || 1) * side;
          endY = startY + Math.sign(dy || 1) * side;
        }
        active.stroke.points[2] = endX;
        active.stroke.points[3] = endY;
      }
    }
    drawPreview(active.stroke);
    if (updateFrame.current === null) {
      const flushUpdate = (timestamp: number) => {
        if (timestamp - lastUpdateAt.current < 1000 / 30) {
          updateFrame.current = requestAnimationFrame(flushUpdate);
          return;
        }
        updateFrame.current = null;
        lastUpdateAt.current = timestamp;
        const current = activePointer.current;
        if (current?.kind === "draw" && current.stroke.opId === active.stroke.opId) {
          updateStroke(current.stroke.opId, current.stroke.points);
        }
      };
      updateFrame.current = requestAnimationFrame(flushUpdate);
    }
  };

  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const cursorPosition = screenToWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top }, cameraRef.current);
    sendCursor(cursorPosition.x, cursorPosition.y, false);
    if (event.pointerType === "touch") touchPointers.current.delete(event.pointerId);
    if (event.pointerType === "pen") {
      penActive.current = false;
      penLastUsedAt.current = performance.now();
    }
    const active = activePointer.current;
    if (!active) return;
    if (active.kind === "pinch" && active.pinch.pointerIds.includes(event.pointerId)) {
      touchPointers.current.delete(event.pointerId);
      if (touchPointers.current.size < 2) activePointer.current = null;
      return;
    }
    if (active.kind === "pan" && active.pan.pointerId === event.pointerId) {
      activePointer.current = null;
      return;
    }
    if (active.kind !== "draw" || active.stroke.pointerId !== event.pointerId) return;
    const strokeRect = event.currentTarget.getBoundingClientRect();
    const point = screenToWorld({ x: event.clientX - strokeRect.left, y: event.clientY - strokeRect.top }, cameraRef.current);
    if (active.stroke.tool === "pencil" || active.stroke.tool === "eraser") {
      const points = active.stroke.points;
      const lastWorld = points.length >= 2 ? { x: points[points.length - 2] as number, y: points[points.length - 1] as number } : null;
      const position = { x: event.clientX - strokeRect.left, y: event.clientY - strokeRect.top };
      const lastScreen = lastWorld ? worldToScreen(lastWorld, cameraRef.current) : null;
      if (!lastScreen || Math.hypot(position.x - lastScreen.x, position.y - lastScreen.y) >= 1) {
        if (points.length / 2 < 5000) points.push(point.x, point.y);
        else if (!strokeLimitWarned.current) {
          strokeLimitWarned.current = true;
          warnStrokeLimit();
        }
      }
    } else {
      const startX = active.stroke.points[0] as number;
      const startY = active.stroke.points[1] as number;
      let endX = point.x;
      let endY = point.y;
      if (event.shiftKey && active.stroke.tool === "line") {
        const dx = endX - startX;
        const dy = endY - startY;
        const length = Math.hypot(dx, dy);
        const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
        endX = startX + Math.cos(angle) * length;
        endY = startY + Math.sin(angle) * length;
      } else if (event.shiftKey && active.stroke.tool === "rect") {
        const dx = endX - startX;
        const dy = endY - startY;
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        endX = startX + Math.sign(dx || 1) * side;
        endY = startY + Math.sign(dy || 1) * side;
      }
      active.stroke.points[2] = endX;
      active.stroke.points[3] = endY;
    }
    cancelQueuedUpdate();
    updateStroke(active.stroke.opId, active.stroke.points);
    activePointer.current = null;
    if (event.pointerType === "touch") touchPointers.current.delete(event.pointerId);
    if (event.pointerType === "pen") {
      penActive.current = false;
      penLastUsedAt.current = performance.now();
    }
    if (previewRef.current) renderCanvas(previewRef.current, viewport.width, viewport.height, camera.zoom, camera.x, camera.y, Math.min(2, window.devicePixelRatio || 1), []);
    commitStroke(active.stroke);
  };

  const onPointerCancel = (event: PointerEvent<HTMLDivElement>) => {
    const active = activePointer.current;
    if (!active ||
      active.kind === "pan" && active.pan.pointerId !== event.pointerId ||
      active.kind === "draw" && active.stroke.pointerId !== event.pointerId ||
      active.kind === "pinch" && !active.pinch.pointerIds.includes(event.pointerId)) return;
    if (event.pointerType === "touch") touchPointers.current.delete(event.pointerId);
    if (event.pointerType === "pen") {
      penActive.current = false;
      penLastUsedAt.current = performance.now();
    }
    activePointer.current = null;
    cancelQueuedUpdate();
    if (active.kind === "draw") cancelStroke(active.stroke.opId);
    if (previewRef.current) renderCanvas(previewRef.current, viewport.width, viewport.height, camera.zoom, camera.x, camera.y, window.devicePixelRatio || 1, []);
  };

  const zoomPercent = Math.round(camera.zoom * 100);
  const hasDrawings = operations.some((op) => op.kind === "draw");
  const remoteCursorPosition = remoteCursor
    ? worldToScreen({ x: remoteCursor.x, y: remoteCursor.y }, camera)
    : null;

  return (
    <section className="canvas-area" aria-label="Board workspace">
      <div data-tour="canvas" className={`canvas-stage cursor-${isSpaceDown ? "pan" : tool}`} ref={stageRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerCancel} onPointerLeave={hideCursor} onWheel={(event) => {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        adjustZoom(event.deltaY < 0 ? 1.1 : 1 / 1.1, { x: event.clientX - rect.left, y: event.clientY - rect.top });
      }}>
        <canvas ref={canvasRef} className="drawing-layer" aria-hidden="true" />
        <canvas ref={previewRef} className="preview-layer" aria-hidden="true" />
        {remoteCursor && (
          <div
            className={`remote-cursor${remoteCursor.drawing ? " drawing" : ""}`}
            style={{ left: remoteCursorPosition?.x, top: remoteCursorPosition?.y }}
            aria-hidden="true"
          >
            <svg viewBox="0 0 16 20" focusable="false"><path d="M1 1v15l4-4 3 6 3-1.5-3-5.5h6z" /></svg>
            <span>Friend</span>
          </div>
        )}
        {!hasDrawings && <div className="canvas-hint"><span className="hint-spark">✳</span><strong>Every good idea starts somewhere.</strong><span>Pick a tool and make your first mark.</span></div>}
      </div>
      <div className="canvas-footer">
        <div className="canvas-tip"><span>TIP</span> Hold <kbd>Space</kbd> and drag to move around</div>
        <div className="zoom-controls">
          <button aria-label="Zoom out" title="Zoom out (−)" onClick={() => adjustZoom(1 / 1.15)}>−</button>
          <button className="zoom-value" aria-label={`Zoom level ${zoomPercent} percent`} onClick={fitView}>{zoomPercent}%</button>
          <button aria-label="Zoom in" title="Zoom in (+)" onClick={() => adjustZoom(1.15)}>+</button>
          <span className="zoom-divider" />
          <button className="fit-button" onClick={fitView}>Fit</button>
        </div>
      </div>
    </section>
  );
}
