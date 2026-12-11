const common = {
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  strokeWidth: 1.8
};

export function ToolIcon({ name }: { name: string }) {
  if (name === "pencil") return <svg viewBox="0 0 24 24" aria-hidden="true"><path {...common} d="m4 16.8-.8 4 4-.8L20 7.2 16.8 4 4 16.8Z" /><path {...common} d="m14.8 6 3.2 3.2" /></svg>;
  if (name === "line") return <svg viewBox="0 0 24 24" aria-hidden="true"><path {...common} d="M5 19 19 5" /><path {...common} d="M5 5v2M19 17v2" /></svg>;
  if (name === "rect") return <svg viewBox="0 0 24 24" aria-hidden="true"><rect {...common} x="4" y="5" width="16" height="14" rx="1" /></svg>;
  if (name === "circle") return <svg viewBox="0 0 24 24" aria-hidden="true"><circle {...common} cx="12" cy="12" r="7.5" /></svg>;
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path {...common} d="M7 8.5h10l-1 12H8l-1-12Z" /><path {...common} d="M5.5 6h13M10 6V4h4v2" /></svg>;
}
