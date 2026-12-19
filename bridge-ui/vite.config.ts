/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  // The bridge's port (`naavik bridge --port`; 8790 by default).
  const port = loadEnv(mode, ".", "NAAVIK_").NAAVIK_BRIDGE_PORT ?? "8790";
  return {
    plugins: [react()],
    // Development: `npm run dev` serves the UI and passes /api/ to a running
    // bridge (open the dev server's address with the bridge's `#token=...`).
    server: { proxy: { "/api": { target: `http://127.0.0.1:${port}`, changeOrigin: true } } },
    // Built into the package, where `naavik bridge` serves it from.
    build: { outDir: "../src/naavik/bridge/web/static", emptyOutDir: true },
    test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"], setupFiles: ["src/test-setup.ts"] },
  };
});
