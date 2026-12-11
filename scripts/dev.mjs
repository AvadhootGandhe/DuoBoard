import { spawn } from "node:child_process";
import { get } from "node:http";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const djangoDir = resolve(projectRoot, "apps/django");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const python = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const host = process.env.HOST ?? "127.0.0.1";
const port = process.env.PORT ?? "3000";
const backendUrl = process.env.DUOBOARD_BACKEND_URL ?? "http://127.0.0.1:3000";
const appOrigin = process.env.APP_ORIGIN ?? "http://127.0.0.1:5173";
const inheritedEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name !== "TRUST_PROXY")
);
const appHostname = new URL(appOrigin).hostname.replace(/^\[|\]$/g, "");
const allowedHosts = new Set(
  (process.env.DJANGO_ALLOWED_HOSTS ?? "localhost,127.0.0.1,testserver")
    .split(",")
    .map((allowedHost) => allowedHost.trim())
    .filter(Boolean)
);
allowedHosts.add(appHostname);
const env = {
  ...inheritedEnv,
  PORT: port,
  APP_ORIGIN: appOrigin,
  DJANGO_ALLOWED_HOSTS: [...allowedHosts].join(",")
};
const backendUrlForHealth = `http://127.0.0.1:${port}/healthz`;

function run(command, args, cwd, runEnv = env) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd,
      env: runEnv,
      stdio: "inherit",
      shell: process.platform === "win32" && command === npm
    });
    child.once("error", rejectRun);
    child.once("exit", (code) => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`${command} ${args.join(" ")} exited with ${code}`));
    });
  });
}

function waitForBackend(child) {
  const timeoutMs = 30_000;

  return new Promise((resolveReady, rejectReady) => {
    let settled = false;
    let retryTimer;
    const timeoutTimer = setTimeout(() => {
      finish(new Error(`Django backend did not become healthy at ${backendUrlForHealth} within ${timeoutMs}ms`));
    }, timeoutMs);

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(retryTimer);
      child.off("error", onError);
      child.off("exit", onExit);
      if (error) rejectReady(error);
      else resolveReady();
    }

    function onError(error) {
      finish(new Error(`Failed to start Daphne: ${error.message}`));
    }

    function onExit(code, signal) {
      finish(new Error(`Daphne exited before becoming healthy (code ${code ?? "none"}, signal ${signal ?? "none"})`));
    }

    async function probe() {
      if (settled) return;
      try {
        const healthy = await new Promise((resolveProbe) => {
          const request = get(backendUrlForHealth, (response) => {
            response.resume();
            resolveProbe(response.statusCode === 200);
          });
          request.setTimeout(1_000, () => {
            request.destroy();
            resolveProbe(false);
          });
          request.on("error", () => resolveProbe(false));
        });
        if (healthy) {
          finish();
          return;
        }
      } catch {
        // Daphne may still be starting; retry until the bounded startup timeout.
      }
      if (!settled) retryTimer = setTimeout(probe, 250);
    }

    child.once("error", onError);
    child.once("exit", onExit);
    void probe();
  });
}

await run(npm, ["run", "build", "--workspace=@duoboard/shared"], projectRoot);
await run(npm, ["run", "build", "--workspace=@duoboard/web"], projectRoot);
await run(python, ["manage.py", "migrate", "--noinput"], djangoDir);

const children = [
  spawn("daphne", ["-b", host, "-p", port, "duoboard.asgi:application"], {
    cwd: djangoDir,
    env,
    stdio: "inherit"
  })
];

let stopping = false;
let viteServer;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  void viteServer?.close();
  for (const child of children) child.kill(signal);
}

process.once("SIGINT", () => stop("SIGINT"));
process.once("SIGTERM", () => stop("SIGTERM"));

for (const child of children) {
  child.once("error", (error) => {
    process.stderr.write(`Backend process error: ${error.message}\n`);
    stop("SIGTERM");
    process.exitCode = 1;
  });
  child.once("exit", (code) => {
    if (!stopping) {
      process.exitCode = code ?? 1;
      stop("SIGTERM");
    }
  });
}

try {
  await waitForBackend(children[0]);
  const requireFromWeb = createRequire(resolve(projectRoot, "apps/web/package.json"));
  const { createServer } = requireFromWeb("vite");
  viteServer = await createServer({
    root: resolve(projectRoot, "apps/web"),
    server: {
      host,
      port: Number(process.env.VITE_PORT ?? "5173"),
      strictPort: true,
      proxy: {
        "/api": backendUrl,
        "/ws": { target: backendUrl, ws: true }
      }
    }
  });
  await viteServer.listen();
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
  stop("SIGTERM");
}
