import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { registerWebFiles } from "./webFiles.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("web static files", () => {
  it("serves assets and falls back to the application entry without path traversal", async () => {
    const directory = mkdtempSync(join(tmpdir(), "duoboard-web-"));
    temporaryDirectories.push(directory);
    writeFileSync(join(directory, "index.html"), "<main>board</main>");
    writeFileSync(join(directory, "app.js"), "export {};");
    const app = Fastify();
    expect(registerWebFiles(app, directory)).toBe(true);

    expect((await app.inject("/")).body).toBe("<main>board</main>");
    expect((await app.inject("/b/room-code")).body).toBe("<main>board</main>");
    expect((await app.inject("/app.js")).headers["content-type"]).toContain("text/javascript");
    expect((await app.inject("/../secret")).body).toBe("<main>board</main>");
    await app.close();
  });
});
