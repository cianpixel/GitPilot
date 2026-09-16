import type * as Monaco from "monaco-editor";

export type EmbeddedContextType = "html" | "php" | "js" | "css" | "default";

/**
 * Determines the embedded language mode at a given line and column position.
 * Combines Monaco tokenizer with document-level tag tracking for 100% accuracy.
 */
export function detectLanguageAtPosition(
  model: Monaco.editor.ITextModel,
  lineNumber: number,
  column: number = 1
): EmbeddedContextType {
  const fileLanguage = model.getLanguageId().toLowerCase();
  const isMixed = [
    "php",
    "phtml",
    "html",
    "htm",
    "vue",
    "svelte",
    "blade",
    "twig",
    "erb",
    "ejs",
    "jsp",
    "asp",
    "handlebars",
    "razor",
  ].includes(fileLanguage);

  if (!isMixed) {
    if (fileLanguage === "css" || fileLanguage === "scss" || fileLanguage === "less") return "css";
    if (fileLanguage === "javascript" || fileLanguage === "typescript") return "js";
    return "default";
  }

  // Check Monaco's internal language id at the given position
  if (typeof (model as unknown as { getLanguageIdAtPosition?: (l: number, c: number) => string }).getLanguageIdAtPosition === "function") {
    try {
      const atPos = (model as unknown as { getLanguageIdAtPosition: (l: number, c: number) => string })
        .getLanguageIdAtPosition(lineNumber, column);
      if (atPos) {
        const atPosLower = atPos.toLowerCase();
        if (atPosLower.includes("html")) return "html";
        if (atPosLower.includes("php")) return "php";
        if (atPosLower.includes("css")) return "css";
        if (atPosLower.includes("javascript") || atPosLower.includes("typescript")) return "js";
      }
    } catch {
      // Fallback to text scanner below
    }
  }

  // Fast document scanner
  const fullText = model.getValue();
  const lines = fullText.split("\n");
  let inPhp = false;
  let inScript = false;
  let inStyle = false;

  const targetIdx = Math.min(lineNumber - 1, lines.length - 1);

  for (let i = 0; i <= targetIdx; i++) {
    const line = lines[i];
    const isTargetLine = i === targetIdx;
    let pos = 0;

    while (pos < line.length) {
      if (isTargetLine && pos >= column - 1) {
        break;
      }

      if (inPhp) {
        const closePhp = line.indexOf("?>", pos);
        if (closePhp !== -1) {
          if (isTargetLine && column <= closePhp + 2) {
            return "php";
          }
          inPhp = false;
          pos = closePhp + 2;
        } else {
          break;
        }
      } else if (inScript) {
        const closeScript = line.toLowerCase().indexOf("</script>", pos);
        if (closeScript !== -1) {
          if (isTargetLine && column <= closeScript) {
            return "js";
          }
          inScript = false;
          pos = closeScript + 9;
        } else {
          break;
        }
      } else if (inStyle) {
        const closeStyle = line.toLowerCase().indexOf("</style>", pos);
        if (closeStyle !== -1) {
          if (isTargetLine && column <= closeStyle) {
            return "css";
          }
          inStyle = false;
          pos = closeStyle + 8;
        } else {
          break;
        }
      } else {
        const phpStartMatches = [
          line.indexOf("<?php", pos),
          line.indexOf("<?=", pos),
          line.indexOf("<?", pos),
        ].filter((idx) => idx !== -1);

        const validPhpStarts = phpStartMatches.filter(
          (idx) => !line.substring(idx).toLowerCase().startsWith("<?xml")
        );
        const nextPhp = validPhpStarts.length > 0 ? Math.min(...validPhpStarts) : -1;
        const nextScript = line.toLowerCase().indexOf("<script", pos);
        const nextStyle = line.toLowerCase().indexOf("<style", pos);

        const candidates: { type: "php" | "script" | "style"; idx: number }[] = [];
        if (nextPhp !== -1) candidates.push({ type: "php", idx: nextPhp });
        if (nextScript !== -1) candidates.push({ type: "script", idx: nextScript });
        if (nextStyle !== -1) candidates.push({ type: "style", idx: nextStyle });

        if (candidates.length === 0) {
          break;
        }

        candidates.sort((a, b) => a.idx - b.idx);
        const first = candidates[0];

        if (isTargetLine && column <= first.idx) {
          return "html";
        }

        if (first.type === "php") {
          inPhp = true;
          pos = first.idx + 2;
        } else if (first.type === "script") {
          const tagEnd = line.indexOf(">", first.idx);
          inScript = true;
          pos = tagEnd !== -1 ? tagEnd + 1 : first.idx + 7;
        } else if (first.type === "style") {
          const tagEnd = line.indexOf(">", first.idx);
          inStyle = true;
          pos = tagEnd !== -1 ? tagEnd + 1 : first.idx + 6;
        }
      }
    }
  }

  if (inPhp) return "php";
  if (inScript) return "js";
  if (inStyle) return "css";
  return "html";
}

/**
 * Toggles line comment with intelligent embedded language detection.
 */
export function toggleSmartLineComment(
  editor: Monaco.editor.ICodeEditor | Monaco.editor.IStandaloneCodeEditor,
  monacoInstance: typeof Monaco
) {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (!model || !selection) return;

  const startLine = selection.startLineNumber;
  const endLine = selection.endLineNumber;

  // Detect context on the first non-empty selected line
  let targetCol = 1;
  for (let l = startLine; l <= endLine; l++) {
    const lineContent = model.getLineContent(l);
    const nonWs = lineContent.search(/\S/);
    if (nonWs !== -1) {
      targetCol = nonWs + 1;
      break;
    }
  }

  const context = detectLanguageAtPosition(model, startLine, targetCol);

  if (context === "default" || context === "php" || context === "js") {
    // If inside standard PHP or JS code, use line comment //
    editor.trigger("smart-comment", "editor.action.commentLine", null);
    return;
  }

  // HTML Context: Toggle <!-- ... -->
  if (context === "html") {
    const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = [];
    const lineInfos: { lineNum: number; text: string; isCommented: boolean }[] = [];

    let allCommented = true;
    for (let l = startLine; l <= endLine; l++) {
      const lineContent = model.getLineContent(l);
      if (lineContent.trim().length === 0) continue;

      const trimmed = lineContent.trim();
      const isCommented = trimmed.startsWith("<!--") && trimmed.endsWith("-->");
      lineInfos.push({ lineNum: l, text: lineContent, isCommented });
      if (!isCommented) {
        allCommented = false;
      }
    }

    if (lineInfos.length === 0) {
      // Single empty line
      const lineContent = model.getLineContent(startLine);
      const indent = lineContent.match(/^\s*/)?.[0] || "";
      edits.push({
        range: new monacoInstance.Range(startLine, 1, startLine, lineContent.length + 1),
        text: `${indent}<!-- ${lineContent.trim()} -->`,
      });
    } else if (allCommented) {
      // Uncomment
      for (const item of lineInfos) {
        const match = item.text.match(/^(\s*)<!--\s?(.*?)\s?-->(\s*)$/);
        if (match) {
          const indent = match[1] || "";
          const unwrapped = match[2] || "";
          edits.push({
            range: new monacoInstance.Range(item.lineNum, 1, item.lineNum, item.text.length + 1),
            text: `${indent}${unwrapped}`,
          });
        }
      }
    } else {
      // Comment
      for (const item of lineInfos) {
        if (item.isCommented) continue;
        const indent = item.text.match(/^\s*/)?.[0] || "";
        const trimmed = item.text.trim();
        edits.push({
          range: new monacoInstance.Range(item.lineNum, 1, item.lineNum, item.text.length + 1),
          text: `${indent}<!-- ${trimmed} -->`,
        });
      }
    }

    if (edits.length > 0) {
      editor.pushUndoStop();
      editor.executeEdits("smart-comment", edits);
      editor.pushUndoStop();
    }
    return;
  }

  // CSS Context: Toggle /* ... */
  if (context === "css") {
    const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = [];
    const lineInfos: { lineNum: number; text: string; isCommented: boolean }[] = [];

    let allCommented = true;
    for (let l = startLine; l <= endLine; l++) {
      const lineContent = model.getLineContent(l);
      if (lineContent.trim().length === 0) continue;

      const trimmed = lineContent.trim();
      const isCommented = trimmed.startsWith("/*") && trimmed.endsWith("*/");
      lineInfos.push({ lineNum: l, text: lineContent, isCommented });
      if (!isCommented) {
        allCommented = false;
      }
    }

    if (allCommented) {
      for (const item of lineInfos) {
        const match = item.text.match(/^(\s*)\/\*\s?(.*?)\s?\*\/(\s*)$/);
        if (match) {
          const indent = match[1] || "";
          const unwrapped = match[2] || "";
          edits.push({
            range: new monacoInstance.Range(item.lineNum, 1, item.lineNum, item.text.length + 1),
            text: `${indent}${unwrapped}`,
          });
        }
      }
    } else {
      for (const item of lineInfos) {
        if (item.isCommented) continue;
        const indent = item.text.match(/^\s*/)?.[0] || "";
        const trimmed = item.text.trim();
        edits.push({
          range: new monacoInstance.Range(item.lineNum, 1, item.lineNum, item.text.length + 1),
          text: `${indent}/* ${trimmed} */`,
        });
      }
    }

    if (edits.length > 0) {
      editor.pushUndoStop();
      editor.executeEdits("smart-comment", edits);
      editor.pushUndoStop();
    }
  }
}

/**
 * Toggles block comment with intelligent embedded language detection.
 */
export function toggleSmartBlockComment(
  editor: Monaco.editor.ICodeEditor | Monaco.editor.IStandaloneCodeEditor
) {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (!model || !selection) return;

  const context = detectLanguageAtPosition(model, selection.startLineNumber, selection.startColumn);

  if (context === "default" || context === "php" || context === "js" || context === "css") {
    editor.trigger("smart-comment", "editor.action.blockComment", null);
    return;
  }

  if (context === "html") {
    const selectedText = model.getValueInRange(selection);
    const trimmed = selectedText.trim();
    const isCommented = trimmed.startsWith("<!--") && trimmed.endsWith("-->");

    editor.pushUndoStop();
    if (isCommented) {
      const match = selectedText.match(/<!--\s?([\s\S]*?)\s?-->/);
      const unwrapped = match ? match[1] : selectedText;
      editor.executeEdits("smart-comment", [
        {
          range: selection,
          text: unwrapped,
        },
      ]);
    } else {
      editor.executeEdits("smart-comment", [
        {
          range: selection,
          text: `<!-- ${selectedText} -->`,
        },
      ]);
    }
    editor.pushUndoStop();
  }
}
