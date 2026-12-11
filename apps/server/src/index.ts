import { pathToFileURL } from "node:url";
import { buildServer } from "./server.js";
import { loadConfig } from "./config.js";

export { buildServer, RoomManager } from "./server.js";

const start = async (): Promise<void> => {
  const config = loadConfig();
  const { app } = buildServer({ config });
  await app.listen({ port: config.PORT, host: "0.0.0.0" });

  const shutdown = async (): Promise<void> => {
    await app.close();
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void start().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
