// The renderer conformance page (lab/figures.html), built for the browser
// tests only: `npx vite build -c vite.lab.config.ts`. Never part of the
// control room's build.
import { defineConfig } from "vite";

export default defineConfig({
  root: "lab",
  base: "./",
  build: { outDir: "../.lab-build", emptyOutDir: true, rollupOptions: { input: "lab/figures.html" } },
});
