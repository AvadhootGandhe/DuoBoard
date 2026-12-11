import { describe, expect, it } from "vitest";
import { DUOBOARD_VERSION } from "./index.js";

describe("shared package", () => {
  it("exports the protocol version", () => {
    expect(DUOBOARD_VERSION).toBe("1");
  });
});
