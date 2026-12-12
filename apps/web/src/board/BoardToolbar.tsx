import type { CSSProperties } from "react";
import type { Tool } from "@duoboard/shared";
import { COLORS, TOOLS } from "./config";
import { ToolIcon } from "./ToolIcon";

function ToolButton({ tool, selected, onSelect }: {
  tool: (typeof TOOLS)[number];
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={`tool-button${selected ? " selected" : ""}`}
      aria-label={`${tool.label} (${tool.shortcut})`}
      aria-pressed={selected}
      title={`${tool.label} · ${tool.shortcut}`}
      onClick={onSelect}
    >
      <ToolIcon name={tool.icon} /><span className="tool-name">{tool.label}</span>
    </button>
  );
}

export function BoardToolbar({
  tool, setTool, color, setColor, width, setWidth, canUndo, canRedo, canClear, undo, redo, clearBoard
}: {
  tool: Tool;
  setTool: (tool: Tool) => void;
  color: string;
  setColor: (color: string) => void;
  width: number;
  setWidth: (width: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  canClear: boolean;
  undo: () => void;
  redo: () => void;
  clearBoard: () => void;
}) {
  return (
    <div className="toolbar" role="toolbar" aria-label="Drawing tools">
      <div className="toolbar-group" data-tour="tools">
        {TOOLS.map((item) => <ToolButton key={item.id} tool={item} selected={tool === item.id} onSelect={() => setTool(item.id)} />)}
      </div>
      <div className="toolbar-separator" />
      <div className="toolbar-group undo-redo-tools" data-tour="history">
        <button className="icon-button" aria-label="Undo (Control or Command + Z)" title="Undo · Ctrl/⌘ Z" disabled={!canUndo} onClick={undo}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 8 5 12l4 4M5 12h8a6 6 0 0 1 6 6" /></svg></button>
        <button className="icon-button" aria-label="Redo (Control or Command + Shift + Z)" title="Redo · Ctrl/⌘ Shift Z" disabled={!canRedo} onClick={redo}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 8 4 4-4 4m4-4h-8a6 6 0 0 0-6 6" /></svg></button>
      </div>
      <div className="toolbar-separator" />
      <button className="icon-button clear-button" aria-label="Clear board" title="Clear board" disabled={!canClear} onClick={() => {
        if (window.confirm("Clear everything on this board? You can undo this action.")) clearBoard();
      }}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg></button>
      <div className="toolbar-bottom" data-tour="style">
        <span className="color-label">COLOR</span>
        <div className="color-palette" role="radiogroup" aria-label="Stroke color">
          {COLORS.map((swatch) => <button key={swatch} type="button" className={`color-swatch${color === swatch ? " active" : ""}`} style={{ "--swatch": swatch } as CSSProperties} aria-label={`Color ${swatch}`} aria-checked={color === swatch} role="radio" onClick={() => setColor(swatch)} />)}
        </div>
        <label className="width-label" htmlFor="stroke-width">WIDTH <span>{width}px</span></label>
        <input id="stroke-width" className="width-slider" type="range" min="1" max="24" value={width} aria-label="Stroke width" onChange={(event) => setWidth(Number(event.target.value))} />
      </div>
    </div>
  );
}
