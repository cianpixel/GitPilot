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
      if (tagEnd !== -1) {
        if (tagEnd < until) {
          i = tagEnd;
          state.stack.push("js");
          continue;
        } else {
          // `until` is inside the opening <script...> tag itself.
          // The tag markup belongs to HTML context.
          break;
        }
      }
      continue;
    }
    if (text[i] === "<" && /^<\/script\s*>/i.test(text.substring(i))) {
      const closeEnd = text.indexOf(">", i);
      if (closeEnd !== -1) {
        if (top(state) === "js") state.stack.pop();
        if (state.stack.length === 0) state.stack.push("html");
        if (closeEnd < until) {
          i = closeEnd;
          continue;
        } else {
          // `until` is inside the closing </script> tag itself.
          break;
        }
      }
      continue;
    }
    if (text[i] === "<" && /^<style[\s>]/i.test(text.substring(i))) {
      const tagEnd = text.indexOf(">", i);
      if (tagEnd !== -1) {
        if (tagEnd < until) {
          i = tagEnd;
          state.stack.push("css");
          continue;
        } else {
          break;
        }
      }
      continue;
    }
    if (text[i] === "<" && /^<\/style\s*>/i.test(text.substring(i))) {
      const closeEnd = text.indexOf(">", i);
      if (closeEnd !== -1) {
        if (top(state) === "css") state.stack.pop();
        if (state.stack.length === 0) state.stack.push("html");
        if (closeEnd < until) {
          i = closeEnd;
          continue;
        } else {
          break;
        }
      }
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
 * Probes document offsets in priority order.
 *
 * Special handling for script and style markup:
 * Any line containing script or style tags outside a PHP code block
 * is HTML markup, so comment operations on that line must produce
 * HTML comments (&lt;!-- ... --&gt;), never JS // or CSS block comments.
 */
function probeContext(
  text: string,
  lineNumber: number,
  column: number,
  lineText: string
): EmbeddedContextType {
  const lineStartOffset = offsetFor(text, lineNumber, 1);
  const startCtx = top(scan(text, lineStartOffset));

  // If the line did not start inside a PHP block:
  if (startCtx !== "php") {
    const isInlinePhp = isInlinePhpOpenWithCode(lineText) || /^\s*<\?(?:php|=)/i.test(lineText);
    if (!isInlinePhp) {
      const trimmedLine = lineText.trim();
      if (startCtx === "html") {
        // Any <script...> or <style...> tag (open, close, or single-line external tag)
        // encountered in HTML belongs to HTML context.
        if (/<\/?(?:script|style)[\s>]/i.test(trimmedLine)) {
          return "html";
        }
      } else if (startCtx === "js") {
        // Closing </script> tag inside JS block is HTML markup.
        if (/^\s*<\/script[\s>]/i.test(trimmedLine)) {
          return "html";
        }
      } else if (startCtx === "css") {
        // Closing </style> tag inside CSS block is HTML markup.
        if (/^\s*<\/style[\s>]/i.test(trimmedLine)) {
          return "html";
        }
      }
    }
  }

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
  // For HTML/CSS (or any leading-context) lines that CONTAIN inline
  // `<?= expr ?>` segments, we want PHP to skip those segments even
  // if the user later unwraps the outer comment. We rewrite each
  // `<?= expr ?>` to `<?php //= expr ?>` before wrapping the line.
  const preprocessed = rewriteInlinePhpSegments(text, "comment");
  const indent = indentOf(preprocessed);
  const trimmed = trimTo(preprocessed);
  if (context === "html") return `${indent}<!-- ${trimmed} -->`;
  if (context === "css") return `${indent}/* ${trimmed} */`;
  // php, js, default: // (html-templating languages also accept //)
  return `${indent}// ${trimmed}`;
}

/**
 * Scan a line for inline `<?= expr ?>` segments and either comment or
 * uncomment each one. This is what lets us safely wrap a mixed HTML/PHP
 * line (e.g. a footer that says `© <?= date('Y') ?> <b><?= SITE_NAME ?></b>`)
 * — the inline PHP segments get explicitly rewritten to `<?php //= expr ?>`
 * so PHP skips them regardless of any outer HTML wrapper.
 *
 * `mode` is `"comment"` or `"uncomment"`. Already-converted segments
 * are left alone, so this is idempotent and safe to call twice.
 *
 * The regex matches a balanced `<?= … ?>` with no nested tags. This
 * is sufficient for expressions — PHP expressions in short-echo tags
 * can't contain literal `?>` without quoting it, and templating use
 * cases stay within that constraint.
 */
function rewriteInlinePhpSegments(text: string, mode: "comment" | "uncomment"): string {
  // Comment-mode: match bare `<?= expr ?>` (NOT already converted to
  // `<?php //=`). The negative lookbehind avoids double-conversion.
  //   `(?<!php //=)` — preceded by anything but the literal sequence
  //   `php //=` immediately before this `<?=`. We can't use a JS regex
  //   variable-length lookbehind, so we use a capturing alternative:
  //   either at start-of-string OR after a non-`/` character.
  // Uncomment-mode: match `<?php //= expr ?>` and rewrite to `<?=expr ?>`.
  const pattern =
    mode === "comment"
      ? /(^|[^/])<\?=([^?]|\?[^>])*\?>/g
      : /(^|[^/])<\?php\s+\/\/=([^?]|\?[^>])*\?>/g;
  return text.replace(pattern, (full, prefix: string, _expr: string, _offset: number) => {
    // Skip the prefix (the leading char or `[^/]` we used to keep the
    // match from running off the start of the string). Everything else
    // IS the segment we want to rewrite.
    const matchText = full.slice(prefix.length);
    let replacement: string;
    if (mode === "comment") {
      // `<?= [ws]expr ?>` → `<?php //= [ws]expr ?>`
      // Preserve the original whitespace between `<?=` and expr so the
      // commented output is byte-identical to the original minus the
      // leading tag. Convention: `<?=$x` stays tight, `<?= $x` keeps
      // its single space, `<?=  $x` keeps double.
      const wsMatch = matchText.match(/^<\?=(\s*)/);
      const ws = wsMatch ? (wsMatch[1] ?? "") : "";
      replacement = "<?php //=" + ws + matchText.slice(("<?=" + ws).length);
    } else {
      // `<?php //= [ws]expr ?>` → `<?=[ws]expr ?>` — preserve ws.
      const wsMatch = matchText.match(/^<\?php\s+\/\/=(\s*)/);
      const ws = wsMatch ? (wsMatch[1] ?? "") : "";
      replacement = "<?=" + ws + matchText.slice(("<?php //=" + ws).length);
    }
    return prefix + replacement;
  });
}

function lineIsCommentedWith(text: string, context: EmbeddedContextType): boolean {
  const trimmed = trimTo(text);
  if (trimmed.length === 0) return false;
  if (context === "html") return /^<!--[\s\S]*-->$/.test(trimmed);
  if (context === "css") return /^\/\*[\s\S]*\*\/$/.test(trimmed);
  return /^\/\/[\s\S]*$/.test(trimmed);
}

function uncommentLineFor(text: string, context: EmbeddedContextType): string | null {
  // Strip outer leading-context wrapper first, then reverse any inline
  // `<?php //= … ?>` segment rewrites that `commentLineFor` produced.
  // Doing them in this order means a round-trip on a mixed HTML/PHP
  // line restores the original exactly: outer wrapper gone, then
  // each `<?=` segment put back.
  let stripped: string | null = null;
  if (context === "html") {
    const m = text.match(/^(\s*)<!--\s?([\s\S]*?)\s?-->\s*$/);
    stripped = m ? (m[1] ?? "") + (m[2] ?? "") : null;
  } else if (context === "css") {
    const m = text.match(/^(\s*)\/\*\s?([\s\S]*?)\s?\*\/\s*$/);
    stripped = m ? (m[1] ?? "") + (m[2] ?? "") : null;
  } else {
    const m = text.match(/^(\s*)\/\/\s?([\s\S]*?)\s*$/);
    stripped = m ? (m[1] ?? "") + (m[2] ?? "") : null;
  }
  if (stripped === null) return null;
  return rewriteInlinePhpSegments(stripped, "uncomment");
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
  // Match one of three PHP open tags followed by content on the same line:
  //   - `<?php ` (must have whitespace after — `<?php` alone is bare)
  //   - `<? `    (must have whitespace after — `<?` alone is bare)
  //   - `<?=`    (short echo tag — content can start immediately)
  // Captures: 1 = leading indent + open tag, 2 = content after.
  // The regex is permissive about the boundary so `<?=$x`, `<?php $x`,
  // and `<?  $x` all match.
  const m = text.match(/^(\s*<\?(?:php|=|\s))\s*(.+)$/);
  if (!m) return false;
  // The open-tag portion is m[1]. We need the actual open tag, not the
  // trailing whitespace character class.
  const openTag = (m[1] ?? "").trimEnd();
  if (!isBarePhpDelimiter(openTag + " ") && openTag !== "<?=") {
    // `<?php` and `<?` only count as inline open-with-code if they were
    // followed by whitespace in the original text — otherwise they're
    // just bare delimiters or text that happens to start with `<`.
    if (!/^(<\?php|<\?)\s/.test(openTag) && openTag !== "<?=") return false;
  }
  const remainder = (m[2] ?? "").trim();
  if (remainder.length === 0) return false;
  // `<?php ?>` / `<?= ?>` / `<? ?>` on one line — open and close tags
  // with nothing in between. Commenting doesn't make sense.
  if (remainder === "?>") return false;
  return true;
}

/**
 * Insert a comment marker after the PHP open tag. Two strategies
 * depending on which open tag is at the start of the line:
 *
 *   1. `<?php` / `<?` (long tags) — already have whitespace after the
 *      tag. Insert `// ` after that whitespace.
 *        `<?php require_once 'footer.php';` → `<?php // require_once …`
 *        `<?   $x = 1;`                    → `<?   // $x = 1;`
 *
 *   2. `<?=` (short echo tag) — special case. The short-echo form
 *      `<?= expr ?>` is the idiomatic PHP short echo. The correct way
 *      to comment it is to swap `<?=` for `<?php //=` — that way the
 *      original `=` (which is part of the short-echo syntax, not a
 *      comparison) is preserved immediately after the comment marker.
 *      This is what PhpStorm / IntelliJ / most editors do.
 *        `<?=$_username?>`                  → `<?php //=$_username?>`
 *        `<?= $user['name'] ?>`            → `<?php //= $user['name'] ?>`
 *        `    <?= $x ?>`                    → `    <?php //= $x ?>`
 */
function commentInlinePhpOpen(text: string): string {
  // Short echo tag — convert `<?=` into `<?php //=`.
  if (/^\s*<\?=/.test(text)) {
    return text.replace(/^(\s*)<\?=/, "$1<?php //=");
  }
  // Long tags: insert `// ` after the existing whitespace.
  if (/^(\s*<\?php)\s/.test(text)) {
    return text.replace(/^(\s*<\?php)(\s+)(\S)/, "$1$2// $3");
  }
  return text.replace(/^(\s*<\?)(\s+)(\S)/, "$1$2// $3");
}

/**
 * Inverse of `commentInlinePhpOpen`. Returns the original text if the
 * line was previously commented with this pattern, or null otherwise.
 */
function uncommentInlinePhpOpen(text: string): string | null {
  // `<?php //= expr …` (the result of commenting a `<?= expr …` line)
  // → restore to `<?=expr …`.
  const mEq = text.match(/^(\s*)<\?php\s+\/\/=\s?(.*)$/);
  if (mEq) return (mEq[1] ?? "") + "<?=" + (mEq[2] ?? "");
  // `<?php // expr …` (long tag) → restore to `<?php expr …`.
  const mPhp = text.match(/^(\s*<\?php)\s+\/\/\s?(.*)$/);
  if (mPhp) return (mPhp[1] ?? "") + " " + (mPhp[2] ?? "");
  // `<? // expr …` (short tag `<?`) → restore to `<? expr …`.
  const mShort = text.match(/^(\s*<\?)\s+\/\/\s?(.*)$/);
  if (mShort) return (mShort[1] ?? "") + " " + (mShort[2] ?? "");
  return null;
}

/**
 * Returns true if `text` has already been commented using the inline
 * `<?php // …` or `<?php //= …` pattern (so the toggle should uncomment it).
 */
function lineIsInlinePhpOpenCommented(text: string): boolean {
  return /^(\s*<\?)(?:php|=)\s*\/\/\s?/.test(text);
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
