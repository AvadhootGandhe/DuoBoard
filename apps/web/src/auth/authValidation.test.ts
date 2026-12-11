import { describe, expect, it } from "vitest";
import { validateSignup } from "./authValidation";

describe("validateSignup", () => {
  it("accepts a normalized username and a matching sufficiently long password", () => {
    expect(validateSignup(" sketch_user ", "correct-horse", "correct-horse")).toBe("");
  });

  it("rejects usernames outside the profile constraints", () => {
    expect(validateSignup("ab", "correct-horse", "correct-horse")).toContain("Username");
    expect(validateSignup("bad name", "correct-horse", "correct-horse")).toContain("Username");
  });

  it("rejects short passwords and mismatched confirmation", () => {
    expect(validateSignup("sketch_user", "short", "short")).toContain("at least 8");
    expect(validateSignup("sketch_user", "correct-horse", "different")).toContain("do not match");
  });
});
