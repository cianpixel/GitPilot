import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import packageJson from "./package.json" with { type: "json" };

// Tauri expects a fixed port; fail fast if unavailable.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(({ mode }) => {
  const fastBuild = mode === "fast";
  const debugBuild =
    fastBuild ||
    process.env.TAURI_DEBUG === "1" ||
    process.env.TAURI_DEBUG === "true" ||
    process.argv.includes("--debug");
  return {
    define: {
      __APP_VERSION__: JSON.stringify(packageJson.version),
    },
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "./src"),
      },
    },
    clearScreen: false,
    server: {
      port: 1420,
      strictPort: true,
      host: host || false,
      hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
      watch: {
        ignored: ["**/src-tauri/**"],
      },
    },
    build: {
      target: "esnext",
      // Local executable builds favor turnaround; release builds stay minified.
      minify: fastBuild ? false : "oxc",
      // Desktop assets are embedded locally; gzip statistics are not distributed.
      reportCompressedSize: false,
      // Enable sourcemaps when running `tauri dev` (cargo sets the
      // `cfg(devcode)` flag and tauri-cli exports `TAURI_DEBUG=1` in dev
      // mode — but that's not reliable across versions, so we also honour
      // an explicit env var and the `--debug` flag).
      sourcemap: !fastBuild && debugBuild,
      // Warn about unexpectedly large chunks.
      chunkSizeWarningLimit: 1500,
      // Disable HTML modulepreload tags so heavy lazy-loaded chunks (Monaco,
      // Prettier, Terminal) are not eagerly parsed by WebView2 during initial
      // window paint.
      modulePreload: false,
      rolldownOptions: {
        output: {
          minify: fastBuild ? false : {
            compress: { dropConsole: !debugBuild, dropDebugger: !debugBuild },
          },
        },
      },
    },
  };
});
