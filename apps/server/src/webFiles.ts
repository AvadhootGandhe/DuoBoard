import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, resolve, sep } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

const contentTypes: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp"
};

export function registerWebFiles(app: FastifyInstance, directory: string): boolean {
  const root = resolve(directory);
  const index = resolve(root, "index.html");
  if (!existsSync(index)) return false;

  const serve = (request: FastifyRequest, reply: FastifyReply) => {
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    } catch {
      return reply.code(400).send({ ok: false, code: "BAD_PATH" });
    }

    const candidate = resolve(root, `.${pathname}`);
    const safePath = candidate.startsWith(`${root}${sep}`) && existsSync(candidate) && statSync(candidate).isFile()
      ? candidate
      : index;
    const type = contentTypes[extname(safePath)] ?? "application/octet-stream";
    return reply.type(type).send(createReadStream(safePath));
  };

  app.get("/", serve);
  app.get("/*", serve);
  return true;
}
