import { LIMITS } from "./limits.js";

export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function quantise(value: number): number {
  if (!Number.isFinite(value)) throw new Error("Coordinate must be finite");
  const clamped = Math.max(-LIMITS.coordinateRange, Math.min(LIMITS.coordinateRange, value));
  return Math.round(clamped * 10) / 10;
}

export function worldToScreen(world: Point, camera: Camera): Point {
  return {
    x: (world.x - camera.x) * camera.zoom,
    y: (world.y - camera.y) * camera.zoom
  };
}

export function screenToWorld(screen: Point, camera: Camera): Point {
  return {
    x: quantise(screen.x / camera.zoom + camera.x),
    y: quantise(screen.y / camera.zoom + camera.y)
  };
}

export function boundsFromPoints(points: readonly number[]): Bounds | null {
  if (points.length < 2) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    if (x === undefined || y === undefined) break;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { minX, minY, maxX, maxY };
}

export function shapeBounds(points: readonly number[]): Bounds | null {
  if (points.length !== 4) return null;
  const [x1, y1, x2, y2] = points;
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) return null;
  return {
    minX: Math.min(x1, x2),
    minY: Math.min(y1, y2),
    maxX: Math.max(x1, x2),
    maxY: Math.max(y1, y2)
  };
}

export function fitCamera(viewportWidth: number, viewportHeight: number): Camera {
  if (viewportWidth <= 0 || viewportHeight <= 0) throw new Error("Viewport must be positive");
  return { x: 0, y: 0, zoom: Math.max(0.25, Math.min(4, Math.min(viewportWidth / 1600, viewportHeight / 1000))) };
}
