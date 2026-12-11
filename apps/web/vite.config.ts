import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const backendTarget = process.env.DUOBOARD_BACKEND_URL ?? "http://localhost:3000";
const port = Number(process.env.VITE_PORT ?? 5173);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port,
    strictPort: true,
    proxy: {
      "/api": backendTarget,
      "/ws": {
        target: backendTarget,
        ws: true
      }
    }
  }
});
