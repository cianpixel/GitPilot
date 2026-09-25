import type * as Monaco from "monaco-editor";

/**
 * Embedded language detection & smart comment toggling for mixed-language files
 * (PHP, HTML, Blade/Twig/EJS/Vue/Svelte/...).
 *
 * Design notes:
 *
 * 1. Scanner — context stack.
 *    CodeMirror 6's htmlmixed grammar and VSCode's PHP embedded grammar both
 *    use a *context stack*: each `<?php ... ?>`, `<script>...</script>`,
 *    `<style>...</style>` pushes/pops its own context. We mirror that
 *    pattern: top of stack tells us which embedded language is "current"
 *    at any byte offset.
 *
 * 2. PHP string/comment handling inside the scanner.
 *    Without skipping strings and PHP comments, a `?>` inside `"foo ?>"`
 *    or `// ?>` would falsely close PHP mode. Every real PHP editor does
 *    this.
 *
 * 3. Per-line comment syntax (the screenshot bug).
 *    Mixed PHP/HTML files must NOT be commented with a single uniform
 *    syntax. PHP code wrapped in `<!-- ... -->` is still parsed by the
 *    PHP engine — the engine treats anything until `?>` as the start of
 *    a block-comment-to-PHP transition, which is the opposite of what
 *    the user wants. The only correct behaviour, used by VSCode,
 *    PhpStorm, and IntelliJ, is to comment each line using the syntax
 *    that language's lexer actually honours.
 */

export type EmbeddedContextType = "html" | "php" | "js" | "css" | "default";

type StackCtx = "html" | "php" | "js" | "css";

const MIXED_LANGUAGES = new Set([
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
]);

// --- Scanner --------------------------------------------------------------

interface ScanState {
  stack: StackCtx[];
}

function emptyState(): ScanState {
  return { stack: ["html"] };
}

function top(s: ScanState): StackCtx {
  return s.stack[s.stack.length - 1];
}

function scan(text: string, until: number): ScanState {
  const state = emptyState();
  let inPhpBlockComment = false;

  for (let i = 0; i < until && i < text.length; i++) {
    const ctx = top(state);

    if (ctx === "php") {
      // Block comment continuation
      if (inPhpBlockComment) {
        if (text[i] === "*" && text[i + 1] === "/") {
          inPhpBlockComment = false;
          i++;
        }
        continue;
      }
      // Single-line comment // ... \n
      if (text[i] === "/" && text[i + 1] === "/") {
        while (i < until && text[i] !== "\n") i++;
        continue;
      }
      // Block comment /* ... */
      if (text[i] === "/" && text[i + 1] === "*") {
        inPhpBlockComment = true;
        i++;
        continue;
      }
      // Strings — single or double quoted
      if (text[i] === '"' || text[i] === "'") {
        const quote = text[i];
        i++;
        while (i < until && text[i] !== quote) {
          if (text[i] === "\\" && i + 1 < until) i++;
          if (text[i] === "\n") break; // unterminated
          i++;
        }
        continue;
      }
      // Close PHP block ?>
      if (text[i] === "?" && text[i + 1] === ">") {
        state.stack.pop();
        if (state.stack.length === 0) state.stack.push("html");
        i++;
        continue;
      }
      // Open nested PHP <? (rare)
      if (text[i] === "<" && text[i + 1] === "?") {
        if (text.substring(i, i + 5).toLowerCase() !== "<?xml") {
          state.stack.push("php");
          i++;
        }
        continue;
      }
      continue;
    }

    // HTML-ish context: open embedded blocks
    if (text[i] === "<" && text[i + 1] === "?") {
      if (text.substring(i, i + 5).toLowerCase() !== "<?xml") {
        state.stack.push("php");
        i++;
      }
      continue;
    }
    if (text[i] === "<" && /^<script[\s>]/i.test(text.substring(i))) {
      const tagEnd = text.indexOf(">", i);
      if (tagEnd !== -1) i = tagEnd;
      state.stack.push("js");
      continue;
    }
    if (text[i] === "<" && /^<\/script\s*>/i.test(text.substring(i))) {
      const closeEnd = text.indexOf(">", i);
      if (closeEnd !== -1) i = closeEnd;
      if (top(state) === "js") state.stack.pop();
      if (state.stack.length === 0) state.stack.push("html");
      continue;
    }
    if (text[i] === "<" && /^<style[\s>]/i.test(text.substring(i))) {
      const tagEnd = text.indexOf(">", i);
      if (tagEnd !== -1) i = tagEnd;
      state.stack.push("css");
      continue;
    }
    if (text[i] === "<" && /^<\/style\s*>/i.test(text.substring(i))) {
      const closeEnd = text.indexOf(">", i);
      if (closeEnd !== -1) i = closeEnd;
      if (top(state) === "css") state.stack.pop();
      if (state.stack.length === 0) state.stack.push("html");
      continue;
    }
  }

  return state;
}

function offsetFor(text: string, lineNumber: number, column: number): number {
  let line = 1;
  let i = 0;
  while (line < lineNumber && i < text.length) {
    if (text[i] === "\n") line++;
    i++;
  }
  let col = 1;
  while (col < column && i < text.length && text[i] !== "\n") {
    i++;
    col++;
  }
  return i;
}

/**
 * Probes document offsets in priority order. The first probe that resolves
 * to a non-html context wins.
 *
 *   - column - 1: handles the case where the cursor sits on a closing
 *     delimiter like `?>` — we want the surrounding context.
 *   - column: the literal cursor position.
 *   - column + 1: looks *past* an opening delimiter like `<?` so a line
 *     starting with `<?php` is correctly classified as PHP even when
 *     the cursor is at column 1 (only `<` is visible at offset 0 of
 *     that line — push/pop needs to see `?` too).
 *   - first non-whitespace column: last-resort probe for lines whose
 *     first non-blank character is a delimiter.
 */
function probeContext(
  text: string,
  lineNumber: number,
  column: number,
  lineText: string
): EmbeddedContextType {
  const firstNonWs = lineText.search(/\S/);
  const firstNonWsCol = firstNonWs !== -1 ? firstNonWs + 1 : 0;

  const seen = new Set<number>();
  const probes: number[] = [];
  for (const c of [column - 1, column, column + 1, firstNonWsCol]) {
    if (c < 1) continue;
    if (seen.has(c)) continue;
    seen.add(c);
    probes.push(c);
  }

  for (const col of probes) {
    const offset = offsetFor(text, lineNumber, col);
    const ctx = top(scan(text, offset));
    if (ctx !== "html") return ctx;
  }
  return "html";
}

// --- Public detection API -------------------------------------------------

export function detectLanguageAtPosition(
  model: Monaco.editor.ITextModel,
  lineNumber: number,
  column = 1
): EmbeddedContextType {
  const fileLanguage = model.getLanguageId().toLowerCase();

  if (!MIXED_LANGUAGES.has(fileLanguage)) {
    if (fileLanguage === "css" || fileLanguage === "scss" || fileLanguage === "less") return "css";
    if (fileLanguage === "javascript" || fileLanguage === "typescript") return "js";
    return "default";
  }

  const text = model.getValue();
  const lineText = model.getLineContent(lineNumber);
  return probeContext(text, lineNumber, column, lineText);
}

// --- Line helpers ---------------------------------------------------------

function getLineText(model: Monaco.editor.ITextModel, line: number): string {
  return model.getLineContent(line);
}

function indentOf(line: string): string {
  return line.match(/^\s*/)?.[0] ?? "";
}

function trimTo(line: string): string {
  return line.replace(/^\s+|\s+$/g, "");
}

function commentLineFor(text: string, context: EmbeddedContextType): string {
  // Special case: a line that begins with a PHP open tag and has code
  // following it on the same line. We can't just prefix `//` or wrap in
  // `<!-- … -->` — see `isInlinePhpOpenWithCode` for the reasoning.
  // Instead we inject `// ` right after the open tag so PHP skips the
  // statement.
  if (context === "php" && isInlinePhpOpenWithCode(text)) {
    return commentInlinePhpOpen(text);
  }
  const indent = indentOf(text);
  const trimmed = trimTo(text);
  if (context === "html") return `${indent}<!-- ${trimmed} -->`;
  if (context === "css") return `${indent}/* ${trimmed} */`;
  // php, js, default: // (html-templating languages also accept //)
  return `${indent}// ${trimmed}`;
}

function lineIsCommentedWith(text: string, context: EmbeddedContextType): boolean {
  const trimmed = trimTo(text);
  if (trimmed.length === 0) return false;
  if (context === "html") return /^<!--[\s\S]*-->$/.test(trimmed);
  if (context === "css") return /^\/\*[\s\S]*\*\/$/.test(trimmed);
  return /^\/\/[\s\S]*$/.test(trimmed);
}

function uncommentLineFor(text: string, context: EmbeddedContextType): string | null {
  if (context === "html") {
    const m = text.match(/^(\s*)<!--\s?([\s\S]*?)\s?-->\s*$/);
    return m ? (m[1] ?? "") + (m[2] ?? "") : null;
  }
  if (context === "css") {
    const m = text.match(/^(\s*)\/\*\s?([\s\S]*?)\s?\*\/\s*$/);
    return m ? (m[1] ?? "") + (m[2] ?? "") : null;
  }
  const m = text.match(/^(\s*)\/\/\s?([\s\S]*?)\s*$/);
  return m ? (m[1] ?? "") + (m[2] ?? "") : null;
}

/**
 * Try every known uncomment pattern, in priority order, returning the
 * first that matches. This lets the toggle logic uncomment a line even
 * when the line's current state was produced by a different pattern
 * than the one its detected context suggests.
 *
 * Order matters: inline-PHP-open (`<?php // …`) is checked first because
 * it's the most specific.
 */
function uncommentAny(text: string): string | null {
  const u = uncommentInlinePhpOpen(text);
  if (u !== null) return u;
  // Try the four other syntaxes in turn.
  for (const ctx of ["html", "css", "php"] as EmbeddedContextType[]) {
    const u2 = uncommentLineFor(text, ctx);
    if (u2 !== null) return u2;
  }
  return null;
}

/**
 * Detect whether the line is in a "commented" state using any of the
 * comment patterns we know about. Used by the toggle to decide whether
 * to comment or uncomment.
 */
function lineIsCommentedInAnyForm(text: string): boolean {
  if (lineIsInlinePhpOpenCommented(text)) return true;
  if (lineIsCommentedWith(text, "html")) return true;
  if (lineIsCommentedWith(text, "css")) return true;
  if (lineIsCommentedWith(text, "php")) return true;
  return false;
}

/**
 * A "bare" PHP delimiter is a line that, after trimming, contains only
 * `<?php`, `<?`, `<?=`, or `?>`. These lines must NOT be commented, even
 * if the line's detected context is PHP:
 *
 *   - `<?php` (or any `<?…` open tag) is the *opening* of a PHP block.
 *     Wrapping it in `// …` would break parsing entirely — the PHP
 *     engine would never enter PHP mode for that block, defeating the
 *     purpose of the comment.
 *
 *   - `?>` is the *closing* of a PHP block. The `?>` token only has
 *     meaning while the PHP engine is executing; HTML-commenting it
 *     (`<!-- ?>`) means the engine will still see the `?>` (PHP's lexer
 *     looks ahead regardless of HTML comment state in mixed files) and
 *     exit PHP mode at the right place, but it leaves a useless
 *     `<!-- ?>` marker in the rendered output. Better to leave it bare.
 *
 * In a typical mixed-file select-all, these delimiter-only lines are
 * structural — the user actually wants the surrounding PHP code commented
 * while the delimiters stay so that the block remains well-formed.
 */
function isBarePhpDelimiter(text: string): boolean {
  return /^<\?(?:php|=)?\s*$/.test(text.trim()) || /^\?>\s*$/.test(text.trim());
}

/**
 * Returns true if the line begins with a PHP open tag (`<?php`, `<?`,
 * `<?=`) AND has real code (not whitespace) after the tag. These are the
 * tricky lines where the user wrote
 *
 *     <?php require_once 'footer.php';
 *
 * and we have to decide what "comment this line" means. Wrapping the
 * whole line in `// <?php require_once …` is wrong on two counts:
 *
 *   1. PHP's lexer scans linearly for `<?php`. With `// ` before it,
 *      the `<?php` token is no longer recognised as an open tag, so
 *      the entire require_once expression leaks into the rendered
 *      HTML output as plain text.
 *
 *   2. Putting the line inside `<!-- … -->` (the HTML-comment syntax
 *      our per-line logic would choose for `html` context) is also
 *      wrong — PHP still scans `<?php` regardless of HTML comment
 *      state and will execute the statement.
 *
 * The correct PHP idiom is to push the line-comment marker INSIDE the
 * PHP block, right after the open tag:
 *
 *     <?php // require_once 'footer.php';
 *
 * Now PHP sees the open tag, enters PHP mode, encounters `// `, and
 * skips the rest of the line. When uncommented we simply remove that
 * `// ` and the line is restored exactly.
 */
function isInlinePhpOpenWithCode(text: string): boolean {
  const m = text.match(/^(\s*)<\?(?:php|=)\s+(.+)$/);
  if (!m) return false;
  // Make sure there's actual content after `<?php ` — not just whitespace
  // or another delimiter. Trim the remainder; if it's empty or another
  // bare `?>` we're not in this category.
  const remainder = (m[2] ?? "").trim();
  if (remainder.length === 0) return false;
  // If the remainder is just `?>`, this is `<?php ?>` on one line — the
  // open tag and the close tag with nothing in between. Commenting it
  // doesn't make sense; leave bare.
  if (remainder === "?>") return false;
  return true;
}

/**
 * Insert `// ` immediately after the PHP open tag. This is the comment
 * syntax used when a line begins with `<?php ` (or `<?=`, `<?`) and has
 * real code following on the same line.
 *
 * Example: `    <?php require_once 'footer.php';`
 *       → `    <?php // require_once 'footer.php';`
 */
function commentInlinePhpOpen(text: string): string {
  return text.replace(/^(\s*<\?(?:php|=))(\s+)/, "$1$2// ");
}

/**
 * Inverse of `commentInlinePhpOpen`. Returns the original text if the
 * line was previously commented with this pattern, or null otherwise.
 */
function uncommentInlinePhpOpen(text: string): string | null {
  // Match: `<?php  // code…` (one or more spaces after `<?php`).
  // We restore to `<?php code…` (single space).
  const m = text.match(/^(\s*<\?(?:php|=))\s+\/\/\s?(.*)$/);
  if (!m) return null;
  return (m[1] ?? "") + " " + (m[2] ?? "");
}

/**
 * Returns true if `text` has already been commented using the inline
 * `<?php // …` pattern (so the toggle should uncomment it).
 */
function lineIsInlinePhpOpenCommented(text: string): boolean {
  return /^(\s*<\?(?:php|=))\s+\/\/\s?/.test(text);
}

// --- Comment toggling -----------------------------------------------------

/**
 * Toggle line comment intelligently across mixed-language embedded contexts.
 *
 * IMPORTANT: each line in the selection is commented using the syntax of
 * the language that line actually sits in. There is no single uniform
 * syntax — that was the bug in the screenshot, where PHP code was being
 * wrapped in `<!-- ... -->`, which PHP's parser does NOT honour (it
 * still executes any `<?php ... ?>` found inside an HTML comment).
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
  if (endLine < startLine) return;

  // Collect non-blank lines in the selection WITH their per-line context.
  // This is the core of the smart comment: each line is commented using
  // the syntax of the language it's actually in, so PHP lines get //,
  // HTML lines get <!-- -->, CSS lines get /* */, etc.
  //
  // Why this matters semantically: in a `.php` file, HTML lines live
  // OUTSIDE the PHP engine. Wrapping them in `<!-- -->` makes the browser
  // skip them when the page is rendered. Wrapping PHP lines in `//`
  // makes PHP's tokenizer skip them as it executes. Wrapping PHP in
  // `<!-- -->` is **wrong** — PHP still parses `<?php ... ?>` even when
  // it's inside an HTML comment, and the engine will execute the code
  // block rather than skip it. That was the bug in the screenshot.
  interface LineInfo {
    lineNum: number;
    text: string;
    context: EmbeddedContextType;
    firstNonWsCol: number;
  }
  const lines: LineInfo[] = [];
  for (let l = startLine; l <= endLine; l++) {
    const text = getLineText(model, l);
    if (text.trim().length === 0) continue;
    const firstNonWs = text.search(/\S/);
    const firstNonWsCol = firstNonWs + 1;
    const context = detectLanguageAtPosition(model, l, firstNonWsCol);
    lines.push({ lineNum: l, text, context, firstNonWsCol });
  }

  if (lines.length === 0) {
    // All-blank selection: insert an HTML comment on the first line so the
    // user has something visible. A second toggle clears it.
    const text = getLineText(model, startLine);
    const indent = indentOf(text);
    editor.pushUndoStop();
    editor.executeEdits("smart-comment", [
      {
        range: new monacoInstance.Range(startLine, 1, startLine, text.length + 1),
        text: `${indent}<!--  -->`,
      },
    ]);
    editor.pushUndoStop();
    return;
  }

  // Decide comment vs uncomment. The rule:
  //
  //   - If every non-delimiter line is already commented in some
  //     recognized syntax, AND every bare PHP delimiter is exactly the
  //     one of `<?php`, `<?`, `<?=`, `?>` (which are deliberately left
  //     bare during the comment pass), treat the selection as already
  //     commented and uncomment.
  //
  //   - Otherwise, comment every line using its per-line syntax.
  //
  // The reason bare delimiters DON'T disqualify "all commented": they
  // are never commented in the first place (their whole point is to
  // stay bare so the PHP block remains well-formed). Counting them as
  // "not commented" would cause `Ctrl+/` after `Ctrl+/` to do nothing
  // — the user would have to manually delete delimiters to uncomment.
  // That is the bug just reported.
  //
  // A line counts as "commented" if it matches any known pattern
  // (per-line `//`, `<!-- … -->`, `/* … */`, or the inline
  // `<?php // …` form). A bare PHP delimiter line counts as
  // "commented-compatible" (its bare state is correct).
  const nonDelimiterLines = lines.filter((l) => !isBarePhpDelimiter(l.text));
  const allAlreadyCommented =
    nonDelimiterLines.length > 0 &&
    nonDelimiterLines.every((l) => lineIsCommentedInAnyForm(l.text));

  const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = [];

  if (allAlreadyCommented) {
    for (const l of lines) {
      if (isBarePhpDelimiter(l.text)) continue;
      // Try uncommenting with every known pattern, in priority order
      // (inline PHP open first, then per-context syntaxes). The first
      // match wins. This guarantees that a line commented via the
      // inline `<?php // …` pattern is restored correctly even when the
      // detected context for that line has drifted (e.g. after adding
      // `//` the line is now classified as `html` because `<?` is no
      // longer at column 1, but we still want to strip the `//`).
      const unwrapped = uncommentAny(l.text);
      if (unwrapped !== null) {
        edits.push({
          range: new monacoInstance.Range(l.lineNum, 1, l.lineNum, l.text.length + 1),
          text: unwrapped,
        });
      }
    }
  } else {
    for (const l of lines) {
      if (isBarePhpDelimiter(l.text)) continue; // keep delimiters bare
      // Don't double-comment a line that's already commented (in any
      // recognized form). Without this, re-running the toggle on a
      // partially-commented block would produce `// <?php // …` etc.
      if (lineIsCommentedInAnyForm(l.text)) continue;
      edits.push({
        range: new monacoInstance.Range(l.lineNum, 1, l.lineNum, l.text.length + 1),
        text: commentLineFor(l.text, l.context),
      });
    }
  }

  if (edits.length > 0) {
    editor.pushUndoStop();
    editor.executeEdits("smart-comment", edits);
    editor.pushUndoStop();
  }
}

export function toggleSmartBlockComment(
  editor: Monaco.editor.ICodeEditor | Monaco.editor.IStandaloneCodeEditor
) {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (!model || !selection) return;

  // Resolve anchor from the cursor's position (the line where the user's
  // caret sits), not the selection's start, because `Shift+Alt+A` users
  // tend to place their caret first.
  const cursorLine = selection.positionLineNumber;
  const cursorCol = selection.positionColumn;
  const cursorLineText = getLineText(model, cursorLine);
  let anchor: EmbeddedContextType;
  if (cursorLineText.trim().length > 0) {
    const firstNonWs = cursorLineText.search(/\S/) + 1;
    anchor = detectLanguageAtPosition(model, cursorLine, firstNonWs);
  } else {
    anchor = detectLanguageAtPosition(model, cursorLine, cursorCol);
  }

  if (anchor === "default" || anchor === "php" || anchor === "js" || anchor === "css") {
    // Delegate to Monaco's built-in for these languages — it handles
    // language-specific block comment rules (e.g. /* */ for CSS, /* */
    // for JS, /* */ for PHP) correctly.
    editor.trigger("smart-comment", "editor.action.blockComment", null);
    return;
  }

  if (anchor === "html") {
    const selectedText = model.getValueInRange(selection);
    const trimmed = selectedText.trim();
    const isCommented = trimmed.startsWith("<!--") && trimmed.endsWith("-->");

    editor.pushUndoStop();
    if (isCommented) {
      const match = selectedText.match(/<!--\s?([\s\S]*?)\s?-->/);
      const unwrapped = match ? match[1] : selectedText;
      editor.executeEdits("smart-comment", [
        { range: selection, text: unwrapped },
      ]);
    } else {
      editor.executeEdits("smart-comment", [
        { range: selection, text: `<!-- ${selectedText} -->` },
      ]);
    }
    editor.pushUndoStop();
  }
}
