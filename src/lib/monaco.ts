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

// Define custom GitPilot dark theme matching the app's refined slate dark palette
monaco.editor.defineTheme("gitpilot-dark", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: {
    "editor.background": "#161618",
    "editorGutter.background": "#161618",
    "editorLineNumber.foreground": "#5c5c66",
    "editorLineNumber.activeForeground": "#f2f2f2",
    "editor.lineHighlightBackground": "#202024",
    "editor.lineHighlightBorder": "#00000000",
    "editor.selectionBackground": "#ffffff1f",
    "editorCursor.foreground": "#f2f2f2",
    "editorWhitespace.foreground": "#2c2c33",
    "editorIndentGuide.background": "#242429",
    "editorIndentGuide.activeBackground": "#3b3b44",
    "diffEditor.insertedTextBackground": "#22c55e1a",
    "diffEditor.removedTextBackground": "#ef44441a",
  },
});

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

if (typeof window !== "undefined") {
  (window as unknown as { monaco: typeof monaco }).monaco = monaco;
}

export { monaco };

/**
 * Safely navigates a diff editor to its first difference and focuses cursor.
 * Returns true if differences were found and navigated to, false otherwise.
 */
export function jumpToFirstDiff(editor: monaco.editor.IStandaloneDiffEditor | null): boolean {
  if (!editor) return false;
  try {
    const changes = editor.getLineChanges();
    if (changes && changes.length > 0) {
      const firstChange = changes[0];
      const targetLine =
        firstChange.modifiedStartLineNumber > 0
          ? firstChange.modifiedStartLineNumber
          : firstChange.originalStartLineNumber > 0
            ? firstChange.originalStartLineNumber
            : 1;

      const modifiedEditor = editor.getModifiedEditor();
      const originalEditor = editor.getOriginalEditor();

      if (modifiedEditor) {
        modifiedEditor.revealLineInCenter(targetLine, monaco.editor.ScrollType.Smooth);
        modifiedEditor.setPosition({ lineNumber: targetLine, column: 1 });
        modifiedEditor.focus();
      }
      if (originalEditor && firstChange.originalStartLineNumber > 0) {
        originalEditor.revealLineInCenter(firstChange.originalStartLineNumber, monaco.editor.ScrollType.Smooth);
        originalEditor.setPosition({ lineNumber: firstChange.originalStartLineNumber, column: 1 });
      }
      editor.goToDiff("next");
      return true;
    }
  } catch {
    // ignore disposed or uncomputed state
  }
  return false;
}

/**
 * Attempts to jump to the first difference immediately, with an onDidUpdateDiff event listener
 * and fallback timers (100ms, 300ms) in case Monaco is still computing line changes asynchronously.
 * Returns a cleanup function that cancels the listener and any pending timers.
 */
export function scheduleAutoJumpToFirstDiff(
  editor: monaco.editor.IStandaloneDiffEditor | null,
): () => void {
  if (!editor) return () => {};
  let didJump = jumpToFirstDiff(editor);
  if (didJump) return () => {};

  let disposed = false;
  const eventDisposable = editor.onDidUpdateDiff(() => {
    if (!didJump && !disposed) {
      didJump = jumpToFirstDiff(editor);
      if (didJump) eventDisposable.dispose();
    }
  });

  const t1 = setTimeout(() => {
    if (!didJump && !disposed) {
      didJump = jumpToFirstDiff(editor);
      if (didJump) eventDisposable.dispose();
    }
  }, 100);

  const t2 = setTimeout(() => {
    if (!didJump && !disposed) {
      didJump = jumpToFirstDiff(editor);
      if (didJump) eventDisposable.dispose();
    }
  }, 300);

  return () => {
    disposed = true;
    eventDisposable.dispose();
    clearTimeout(t1);
    clearTimeout(t2);
  };
}
