import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";

// Configure web workers for Monaco in Vite using relative path to node_modules
(window as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    if (label === "json") {
      return new Worker(
        new URL(
          "../../node_modules/monaco-editor/esm/vs/language/json/json.worker.js",
          import.meta.url,
        ),
        { type: "module" },
      );
    }
    if (label === "css" || label === "scss" || label === "less") {
      return new Worker(
        new URL(
          "../../node_modules/monaco-editor/esm/vs/language/css/css.worker.js",
          import.meta.url,
        ),
        { type: "module" },
      );
    }
    if (label === "html" || label === "handlebars" || label === "razor") {
      return new Worker(
        new URL(
          "../../node_modules/monaco-editor/esm/vs/language/html/html.worker.js",
          import.meta.url,
        ),
        { type: "module" },
      );
    }
    if (label === "typescript" || label === "javascript") {
      return new Worker(
        new URL(
          "../../node_modules/monaco-editor/esm/vs/language/typescript/ts.worker.js",
          import.meta.url,
        ),
        { type: "module" },
      );
    }
    return new Worker(
      new URL(
        "../../node_modules/monaco-editor/esm/vs/editor/editor.worker.js",
        import.meta.url,
      ),
      { type: "module" },
    );
  },
};

loader.config({ monaco });

// Suppress internal Monaco disposal race errors and asynchronous diff worker cancellation errors
(monaco.editor as unknown as { onUnexpectedError: (err: unknown) => void }).onUnexpectedError = (err: unknown) => {
  const msg = (err instanceof Error ? err.message : String(err)) || "";
  if (
    msg.includes("disposed") ||
    msg.includes("AbstractContextKeyService") ||
    msg.includes("Illegal value for lineNumber") ||
    msg.includes("_BugIndicatingError") ||
    msg.includes("TextModel got disposed") ||
    msg.includes("no diff result available") ||
    msg.includes("Canceled")
  ) {
    return;
  }
  console.warn("Monaco unexpected error:", err);
};

if (typeof window !== "undefined") {
  window.addEventListener(
    "error",
    (event) => {
      const msg = event.message || "";
      if (
        msg.includes("AbstractContextKeyService") ||
        msg.includes("Illegal value for lineNumber") ||
        msg.includes("_BugIndicatingError") ||
        msg.includes("TextModel got disposed") ||
        msg.includes("no diff result available") ||
        msg.includes("Canceled") ||
        (msg.includes("disposed") && (event.filename?.includes("monaco") || !event.filename))
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );
  window.addEventListener(
    "unhandledrejection",
    (event) => {
      const msg = event.reason?.message || String(event.reason || "");
      if (
        msg.includes("AbstractContextKeyService") ||
        msg.includes("Illegal value for lineNumber") ||
        msg.includes("_BugIndicatingError") ||
        msg.includes("TextModel got disposed") ||
        msg.includes("no diff result available") ||
        msg.includes("Canceled") ||
        msg.includes("disposed")
      ) {
        event.preventDefault();
      }
    },
    true,
  );
}

export { monaco };
