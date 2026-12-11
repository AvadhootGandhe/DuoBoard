import type { Tool } from "@duoboard/shared";

export const COLORS = ["#20242c", "#e75454", "#3676e8", "#24a17b", "#f0a52b", "#9558d4"];
export const TOOLS: { id: Tool; label: string; shortcut: string; icon: string }[] = [
  { id: "pencil", label: "Pencil", shortcut: "P", icon: "pencil" },
  { id: "line", label: "Line", shortcut: "L", icon: "line" },
  { id: "rect", label: "Rectangle", shortcut: "R", icon: "rect" },
  { id: "circle", label: "Circle", shortcut: "O", icon: "circle" },
  { id: "eraser", label: "Eraser", shortcut: "E", icon: "eraser" }
];

export interface ActiveStroke {
  pointerId: number;
  opId: string;
  tool: Tool;
  color: string;
  width: number;
  points: number[];
}

export type ActivePointer =
  | { kind: "draw"; stroke: ActiveStroke }
  | { kind: "pan"; pan: { pointerId: number; previous: { x: number; y: number } } }
  | { kind: "pinch"; pinch: { pointerIds: [number, number]; previousDistance: number; previousCenter: { x: number; y: number } } };
