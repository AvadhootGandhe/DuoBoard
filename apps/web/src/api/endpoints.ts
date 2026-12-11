export function apiEndpoint(
  path: string,
  backendUrl = import.meta.env.VITE_DUOBOARD_BACKEND_URL
) {
  if (!backendUrl) return path;
  try {
    const target = new URL(backendUrl.trim());
    if (target.protocol !== "https:" && target.protocol !== "http:") {
      throw new Error("unsupported protocol");
    }
    return new URL(path, target).toString();
  } catch {
    throw new Error("VITE_DUOBOARD_BACKEND_URL is invalid. Use an HTTP(S) Render backend URL without a trailing slash.");
  }
}

export function webSocketEndpoint(
  path: string,
  backendUrl: string | undefined,
  pageOrigin: string
) {
  let target: URL;
  try {
    target = new URL((backendUrl || pageOrigin).trim());
  } catch {
    throw new Error("The configured backend URL is invalid.");
  }
  let page: URL;
  try {
    page = new URL(pageOrigin);
  } catch {
    throw new Error("The page origin is invalid.");
  }
  const protocol = target.protocol === "https:" || page.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${target.host}${path}`;
}
