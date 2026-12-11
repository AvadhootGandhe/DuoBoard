import { defineConfig, devices } from "@playwright/test";

const webPort = process.env.VITE_PORT ?? "5173";
const backendPort = process.env.PORT ?? "3000";
const appOrigin = process.env.APP_ORIGIN ?? `http://127.0.0.1:${webPort}`;
const backendOrigin = process.env.DUOBOARD_BACKEND_URL ?? `http://127.0.0.1:${backendPort}`;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: {
    baseURL: appOrigin,
    trace: "retain-on-failure"
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    {
      name: "webkit",
      use: {
        ...devices["Desktop Safari"],
        deviceScaleFactor: 1
      }
    }
  ],
  webServer: {
    command: "npm run dev",
    url: appOrigin,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      PORT: backendPort,
      VITE_PORT: webPort,
      APP_ORIGIN: appOrigin,
      DUOBOARD_BACKEND_URL: backendOrigin
    }
  }
});
