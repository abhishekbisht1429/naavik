// The control room end to end, in a browser, against a real bridge: run by
// src/tests/bridge/test_bridge_e2e.py, which launches a mission on a local
// host, starts `naavik bridge` and gives its address (BRIDGE_URL).
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: { browserName: "chromium", headless: true },
});
