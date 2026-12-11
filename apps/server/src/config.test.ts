import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

describe("server configuration", () => {
  it("normalizes the application origin and defaults safe development values", () => {
    expect(loadConfig({ APP_ORIGIN: "http://localhost:5173/path" })).toMatchObject({
      APP_ORIGIN: "http://localhost:5173",
      PORT: 3000,
      TRUST_PROXY: false
    });
  });

  it("fails fast for invalid environment values", () => {
    expect(() => loadConfig({ PORT: "0" })).toThrow();
    expect(() => loadConfig({ TRUST_PROXY: "yes" })).toThrow();
  });
});
