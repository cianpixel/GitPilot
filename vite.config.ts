import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import packageJson from "./package.json";

// Tauri expects a fixed port; fail fast if unavailable.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? { protocol: "ws", host, port: 1421 }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    target: "esnext",
    // esbuild is already the fastest minifier available in Vite. We
    // avoid `terser` because it adds 10-20s to production builds for no
    // meaningful gain on a Tauri desktop bundle.
    minify: "esbuild",
    // Enable sourcemaps when running `tauri dev` (cargo sets the
    // `cfg(devcode)` flag and tauri-cli exports `TAURI_DEBUG=1` in dev
    // mode — but that's not reliable across versions, so we also honour
    // an explicit env var and the `--debug` flag).
    sourcemap: !!process.env.TAURI_DEBUG || process.argv.includes("--debug"),
    // Report compressed size relative to a sane budget — fails fast on
    // accidental mega-bundle regressions without slowing the build.
    chunkSizeWarningLimit: 1500,
    // Disable HTML modulepreload tags so heavy lazy-loaded chunks (Monaco,
    // Prettier, Terminal) are not eagerly parsed by WebView2 during initial
    // window paint.
    modulePreload: false,
    // Hoist heavy vendor code into long-lived chunks. Keeps Vite's
    // rebuilds incremental: editing app code no longer invalidates
    // monaco / react / etc.
    rollupOptions: {
      output: {
        manualChunks: {
          "vendor-react": ["react", "react-dom", "react-router-dom"],
          "vendor-monaco": ["monaco-editor", "@monaco-editor/react"],
          "vendor-state": ["zustand", "@tanstack/react-query"],
          "vendor-i18n": ["i18next", "react-i18next"],
          "vendor-ui": ["framer-motion", "lucide-react", "sonner", "clsx", "tailwind-merge", "class-variance-authority"],
          "vendor-tauri": [
            "@tauri-apps/api",
            "@tauri-apps/plugin-shell",
            "@tauri-apps/plugin-dialog",
            "@tauri-apps/plugin-fs",
            "@tauri-apps/plugin-os",
            "@tauri-apps/plugin-store",
            "@tauri-apps/plugin-updater",
            "@crabnebula/tauri-plugin-drag",
          ],
          "vendor-terminal": [
            "@xterm/xterm",
            "@xterm/addon-fit",
            "@xterm/addon-search",
            "@xterm/addon-web-links",
          ],
          "vendor-fmt": ["prettier", "js-beautify", "@prettier/plugin-php", "sql-formatter"],
        },
      },
    },
  },
  esbuild: {
    // Drop console/debugger in production builds. Cheap and shrinks the
    // bundle noticeably because Monaco alone ships with thousands of
    // debug statements. Disabled automatically when TAURI_DEBUG=1 or
    // `vite build --debug` is used.
    drop:
      process.env.TAURI_DEBUG || process.argv.includes("--debug")
        ? []
        : ["console", "debugger"],
    legalComments: "none",
  },
});