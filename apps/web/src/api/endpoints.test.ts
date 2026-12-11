import { describe, expect, it } from "vitest";
import { apiEndpoint, webSocketEndpoint } from "./endpoints";

describe("API endpoint configuration", () => {
  it("uses relative API paths when no backend URL is configured", () => {
    expect(apiEndpoint("/api/rooms", "")).toBe("/api/rooms");
  });

  it("targets a separately hosted backend for HTTP and WebSocket requests", () => {
    const backendUrl = "https://duoboard-api.onrender.com";
    expect(apiEndpoint("/api/rooms", backendUrl))
      .toBe("https://duoboard-api.onrender.com/api/rooms");
    expect(webSocketEndpoint("/ws/rooms/abc/", backendUrl, "https://board.vercel.app"))
      .toBe("wss://duoboard-api.onrender.com/ws/rooms/abc/");
  });

  it("uses secure WebSockets when the page is HTTPS", () => {
    expect(webSocketEndpoint("/ws/rooms/abc/", "", "https://board.example"))
      .toBe("wss://board.example/ws/rooms/abc/");
  });

  it("rejects malformed backend configuration clearly", () => {
    expect(() => apiEndpoint("/api/rooms", "not a url"))
      .toThrow("VITE_DUOBOARD_BACKEND_URL is invalid");
  });
});
