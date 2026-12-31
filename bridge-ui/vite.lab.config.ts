// The renderer conformance pages (lab/figures.html, lab/graphs.html), running curves
// (lab/curves.html) and long menus (lab/menus.html), built for the browser tests only: `npx vite build -c vite.lab.config.ts`. Never part of the
// control room's build.
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "lab",
  plugins: [react()],
  base: "./",
  build: { outDir: "../.lab-build", emptyOutDir: true, rollupOptions: { input: ["lab/figures.html", "lab/curves.html", "lab/graphs.html", "lab/menus.html"] } },
});
