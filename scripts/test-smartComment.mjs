/**
 * Standalone test runner for the embedded-language scanner logic.
 * We replicate `scan()` here so we don't have to pull Monaco into Node.
 *
 * Usage: node scripts/test-smartComment.mjs
 */

import assert from "node:assert/strict";

// --- Replica of the scanner -----------------------------------------------
//
// MUST stay in lock-step with src/features/editor/smartComment.ts.

function scan(text, until) {
  const state = { stack: ["html"] };
  let inPhpBlockComment = false;

  for (let i = 0; i < until && i < text.length; i++) {
    const ctx = state.stack[state.stack.length - 1];

    if (ctx === "php") {
      if (inPhpBlockComment) {
        if (text[i] === "*" && text[i + 1] === "/") {
          inPhpBlockComment = false;
          i++;
        }
        continue;
      }
      if (text[i] === "/" && text[i + 1] === "/") {
        while (i < until && text[i] !== "\n") i++;
        continue;
      }
      if (text[i] === "/" && text[i + 1] === "*") {
        inPhpBlockComment = true;
        i++;
        continue;
      }
      if (text[i] === '"' || text[i] === "'") {
        const quote = text[i];
        i++;
        while (i < until && text[i] !== quote) {
          if (text[i] === "\\" && i + 1 < until) i++;
          if (text[i] === "\n") break;
          i++;
        }
        continue;
      }
      if (text[i] === "?" && text[i + 1] === ">") {
        state.stack.pop();
        if (state.stack.length === 0) state.stack.push("html");
        i++;
        continue;
      }
      if (text[i] === "<" && text[i + 1] === "?") {
        if (text.substring(i, i + 5).toLowerCase() !== "<?xml") {
          state.stack.push("php");
          i++;
        }
        continue;
      }
      continue;
    }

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
      if (state.stack[state.stack.length - 1] === "js") state.stack.pop();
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
      if (state.stack[state.stack.length - 1] === "css") state.stack.pop();
      if (state.stack.length === 0) state.stack.push("html");
      continue;
    }
  }

  return state;
}

function detect(text, lineNumber, column) {
  // Mirror the new probeContext logic from smartComment.ts
  let lineStart = 0;
  for (let n = 1; n < lineNumber; n++) {
    const nl = text.indexOf("\n", lineStart);
    if (nl === -1) return "html";
    lineStart = nl + 1;
  }
  const nl = text.indexOf("\n", lineStart);
  const lineEnd = nl === -1 ? text.length : nl;
  const lineText = text.substring(lineStart, lineEnd);
  const firstNonWs = lineText.search(/\S/);
  const firstNonWsCol = firstNonWs !== -1 ? firstNonWs : -1;

  const probes = [];
  if (column - 1 >= 1) probes.push(column - 1);
  probes.push(column);
  if (firstNonWsCol >= 0 && !probes.includes(firstNonWsCol)) {
    probes.push(firstNonWsCol);
  }

  for (const col of probes) {
    const offset = lineStart + Math.min(col, lineText.length);
    const st = scan(text, offset);
    const ctx = st.stack[st.stack.length - 1];
    if (ctx !== "html") return ctx;
  }
  return "html";
}

// --- Test cases ------------------------------------------------------------

// Helper for per-line toggle verification. Given a line's text and its
// classified context, produce what the line becomes after `comment` (true)
// or `uncomment` (false). Mirrors commentLineFor / uncommentLineFor.
function indentOf(line) {
  return line.match(/^\s*/)?.[0] ?? "";
}
function trimTo(line) {
  return line.replace(/^\s+|\s+$/g, "");
}
function commentLineFor(text, context) {
  if (context === "php" && isInlinePhpOpenWithCode(text)) {
    return commentInlinePhpOpen(text);
  }
  const preprocessed = rewriteInlinePhpSegments(text, "comment");
  const indent = indentOf(preprocessed);
  const trimmed = trimTo(preprocessed);
  if (context === "html") return `${indent}<!-- ${trimmed} -->`;
  if (context === "css") return `${indent}/* ${trimmed} */`;
  return `${indent}// ${trimmed}`;
}
function rewriteInlinePhpSegments(text, mode) {
  const pattern =
    mode === "comment"
      ? /(^|[^/])<\?=([^?]|\?[^>])*\?>/g
      : /(^|[^/])<\?php\s+\/\/=([^?]|\?[^>])*\?>/g;
  return text.replace(pattern, (full, prefix) => {
    const matchText = full.slice(prefix.length);
    let replacement;
    if (mode === "comment") {
      const wsMatch = matchText.match(/^<\?=(\s*)/);
      const ws = wsMatch ? (wsMatch[1] ?? "") : "";
      replacement = "<?php //=" + ws + matchText.slice(("<?=" + ws).length);
    } else {
      const wsMatch = matchText.match(/^<\?php\s+\/\/=(\s*)/);
      const ws = wsMatch ? (wsMatch[1] ?? "") : "";
      replacement = "<?=" + ws + matchText.slice(("<?php //=" + ws).length);
    }
    return prefix + replacement;
  });
}
function lineIsCommentedWith(text, context) {
  const trimmed = trimTo(text);
  if (trimmed.length === 0) return false;
  if (context === "html") return /^<!--[\s\S]*-->$/.test(trimmed);
  if (context === "css") return /^\/\*[\s\S]*\*\/$/.test(trimmed);
  return /^\/\/[\s\S]*$/.test(trimmed);
}
function uncommentLineFor(text, context) {
  let stripped = null;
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
function isBarePhpDelimiter(text) {
  return /^<\?(?:php|=)?\s*$/.test(text.trim()) || /^\?>\s*$/.test(text.trim());
}
function isInlinePhpOpenWithCode(text) {
  const m = text.match(/^(\s*<\?(?:php|=|\s))\s*(.+)$/);
  if (!m) return false;
  const openTag = (m[1] ?? "").trimEnd();
  if (!isBarePhpDelimiter(openTag + " ") && openTag !== "<?=") {
    if (!/^(<\?php|<\?)\s/.test(openTag) && openTag !== "<?=") return false;
  }
  const remainder = (m[2] ?? "").trim();
  if (remainder.length === 0) return false;
  if (remainder === "?>") return false;
  return true;
}
function commentInlinePhpOpen(text) {
  if (/^\s*<\?=/.test(text)) {
    return text.replace(/^(\s*)<\?=/, "$1<?php //=");
  }
  if (/^(\s*<\?php)\s/.test(text)) {
    return text.replace(/^(\s*<\?php)(\s+)(\S)/, "$1$2// $3");
  }
  return text.replace(/^(\s*<\?)(\s+)(\S)/, "$1$2// $3");
}
function uncommentInlinePhpOpen(text) {
  const mEq = text.match(/^(\s*)<\?php\s+\/\/=\s?(.*)$/);
  if (mEq) return (mEq[1] ?? "") + "<?=" + (mEq[2] ?? "");
  const mPhp = text.match(/^(\s*<\?php)\s+\/\/\s?(.*)$/);
  if (mPhp) return (mPhp[1] ?? "") + " " + (mPhp[2] ?? "");
  const mShort = text.match(/^(\s*<\?)\s+\/\/\s?(.*)$/);
  if (mShort) return (mShort[1] ?? "") + " " + (mShort[2] ?? "");
  return null;
}
function lineIsInlinePhpOpenCommented(text) {
  return /^(\s*<\?)(?:php|=)\s*\/\/\s?/.test(text);
}
function uncommentAny(text) {
  const u = uncommentInlinePhpOpen(text);
  if (u !== null) return u;
  for (const ctx of ["html", "css", "php"]) {
    const u2 = uncommentLineFor(text, ctx);
    if (u2 !== null) return u2;
  }
  return null;
}
function lineIsCommentedInAnyForm(text) {
  if (lineIsInlinePhpOpenCommented(text)) return true;
  if (lineIsCommentedWith(text, "html")) return true;
  if (lineIsCommentedWith(text, "css")) return true;
  if (lineIsCommentedWith(text, "php")) return true;
  return false;
}

// perLineContext: classify each non-empty line with its real context,
// using the multi-probe detection. Returns [{line, text, context}].
function perLineContext(text) {
  const lines = text.split("\n");
  let cursor = 0;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const firstNonWs = line.search(/\S/);
    let ctx = "html";
    if (firstNonWs !== -1) {
      // Mirror probeContext() in smartComment.ts:
      //   - column - 1 (only if >= 1)
      //   - column (the cursor position)
      //   - column + 1 (look *past* a delimiter like <? to enter its
      //     block — important when the cursor sits at the very start of
      //     a line that opens with `<?php` or `<script>`)
      const seen = new Set();
      const probes = [];
      const candidates = [firstNonWs, firstNonWs + 1, firstNonWs + 2];
      for (const c of candidates) {
        if (c < 1) continue;
        if (seen.has(c)) continue;
        seen.add(c);
        probes.push(c);
      }
      for (const col of probes) {
        const offset = cursor + Math.min(col, line.length);
        const st = scan(text, offset);
        const c = st.stack[st.stack.length - 1];
        if (c !== "html") {
          ctx = c;
          break;
        }
      }
    }
    out.push({ line: i + 1, text: line, context: ctx });
    cursor += line.length + 1;
  }
  return out;
}

// simulateToggle: simulate the toggleSmartLineComment logic on text.
function simulateToggle(text, want) {
  const lines = text.split("\n");
  const classified = perLineContext(text);
  const nonBlank = classified.filter((l) => l.text.trim().length > 0);
  if (nonBlank.length === 0) return lines; // empty stays empty
  // Bare PHP delimiters stay bare by design; they shouldn't disqualify
  // "all commented". See the matching comment in smartComment.ts.
  const nonDelimiterNonBlank = nonBlank.filter((l) => !isBarePhpDelimiter(l.text));
  const allCommented =
    nonDelimiterNonBlank.length > 0 &&
    nonDelimiterNonBlank.every((l) => lineIsCommentedInAnyForm(l.text));
  const doComment = want === "comment" || (want !== "uncomment" && !allCommented);
  const result = [...lines];
  if (process.env.DEBUG_TOGGLE) {
    console.log("--- classified ---");
    for (const l of classified) console.log(`  L${l.line} ctx=${l.context} text=${JSON.stringify(l.text)}`);
    console.log(`allCommented=${allCommented} doComment=${doComment}`);
  }
  for (const l of classified) {
    if (l.text.trim().length === 0) continue;
    if (isBarePhpDelimiter(l.text)) continue;
    if (doComment) {
      if (!lineIsCommentedInAnyForm(l.text)) {
        const commented = commentLineFor(l.text, l.context);
        if (process.env.DEBUG_TOGGLE) {
          console.log(`  comment L${l.line} ctx=${l.context} text=${JSON.stringify(l.text)} -> ${JSON.stringify(commented)}`);
        }
        result[l.line - 1] = commented;
      }
    } else {
      const unwrapped = uncommentAny(l.text);
      if (unwrapped !== null) {
        result[l.line - 1] = unwrapped;
        if (process.env.DEBUG_TOGGLE) {
          console.log(`  uncomment L${l.line} text=${JSON.stringify(l.text)} -> ${JSON.stringify(unwrapped)}`);
        }
      }
    }
  }
  return result;
}

const cases = [
  // Bug report from the user: HTML after `?>` on the same line
  {
    name: "HTML meta tag after ?> on same line",
    text: '<?php echo "hi"; ?>\n<meta charset="utf-8">',
    line: 2,
    col: 1,
    expect: "html",
  },
  // Pure PHP line
  {
    name: "Pure PHP line, cursor on <?php token",
    text: '<?php $x = 1; ?>',
    line: 1,
    col: 4, // inside <?php tag
    expect: "php",
  },
  {
    name: "Pure PHP line, cursor at column 1 (bug regression)",
    text: '<?php $x = 1; ?>',
    line: 1,
    col: 1, // bug used to fail here; now first-non-ws probe saves us
    expect: "php",
  },
  // Pure HTML
  {
    name: "Pure HTML line",
    text: '<div class="x">hello</div>',
    line: 1,
    col: 1,
    expect: "html",
  },
  // HTML before PHP
  {
    name: "HTML before <?php on same line",
    text: '<div><?php echo 1; ?></div>',
    line: 1,
    col: 1,
    expect: "html",
  },
  // PHP block spans multiple lines
  {
    name: "Multi-line PHP block",
    text: '<?php\n$x = 1;\n$y = 2;\n?>',
    line: 3,
    col: 1,
    expect: "php",
  },
  // HTML after multi-line PHP block
  {
    name: "HTML after multi-line PHP block",
    text: '<?php\n$x = 1;\n?>\n<div>x</div>',
    line: 4,
    col: 1,
    expect: "html",
  },
  // Inside PHP string — ?> should not close
  {
    name: "?> inside double-quoted string",
    text: '<?php $s = "foo ?> bar"; ?>\n<div>x</div>',
    line: 2,
    col: 1,
    expect: "html",
  },
  // Inside PHP single-line comment
  {
    name: "?> inside // comment",
    text: '<?php\n// ?>\n$x = 1;',
    line: 3,
    col: 1,
    expect: "php",
  },
  // Inside PHP block comment
  {
    name: "?> inside /* ... */",
    text: '<?php\n/* ?> still in php */\n$x = 1;\n?>\n<div>x</div>',
    line: 5,
    col: 1,
    expect: "html",
  },
  // Script tag
  {
    name: "Inside <script> block",
    text: '<script>const x = 1;</script>',
    line: 1,
    col: 12,
    expect: "js",
  },
  // Inside multi-line script
  {
    name: "Multi-line script tag",
    text: '<script>\nconst x = 1;\n</script>\n<div>x</div>',
    line: 2,
    col: 1,
    expect: "js",
  },
  // HTML after script
  {
    name: "HTML after </script>",
    text: '<script>const x = 1;</script>\n<div>y</div>',
    line: 2,
    col: 1,
    expect: "html",
  },
  // Style tag
  {
    name: "Inside <style> block",
    text: '<style>body { color: red; }</style>\n<div>y</div>',
    line: 1,
    col: 12,
    expect: "css",
  },
  // Multiple PHP blocks on one line
  {
    name: "Multiple PHP blocks on one line, cursor at start",
    text: '<?php $a = 1; ?> text <?php $b = 2; ?>',
    line: 1,
    col: 1,
    expect: "php", // first non-ws probe finds <?php immediately
  },
  // Inside second PHP block
  {
    name: "Cursor inside second PHP block",
    text: '<?php $a = 1; ?> text <?php $b = 2; ?>',
    line: 1,
    col: 30,
    expect: "php",
  },
  // ?> inside single-quoted string with escaped quote
  {
    name: "?> inside single-quoted string with escape",
    text: "<?php $s = 'foo \\' ?> bar'; ?>\n<div></div>",
    line: 2,
    col: 1,
    expect: "html",
  },
  // <?xml not PHP
  {
    name: "<?xml not treated as PHP",
    text: '<?xml version="1.0"?>\n<root></root>',
    line: 2,
    col: 1,
    expect: "html",
  },
  // Comment close with <!-- on its own line
  {
    name: "Standalone HTML comment tag",
    text: '<!-- a comment -->\n<div>x</div>',
    line: 1,
    col: 1,
    expect: "html",
  },
  // Cursor on ?> itself
  {
    name: "Cursor on ?> boundary",
    text: '<?php $x = 1; ?>\n<div>x</div>',
    line: 1,
    col: 15,
    expect: "php", // one before column 15 (which is on '?')
  },
  // Cursor just after ?>
  {
    name: "Cursor just after ?> on same line",
    text: '<?php $x = 1; ?>\n<div>x</div>',
    line: 1,
    col: 17,
    expect: "html",
  },
  // Inside script tag attribute (still HTML — script tag not yet opened)
  {
    name: "HTML with <script as text only",
    text: '<div>this has &lt;script as text</div>',
    line: 1,
    col: 1,
    expect: "html",
  },
  // Nested HTML
  {
    name: "Nested PHP inside HTML inside PHP",
    text: '<?php echo "<div>"; ?><span><?php echo "x"; ?></span>',
    line: 1,
    col: 25,
    expect: "html",
  },
  // Backslash escape at end of string
  {
    name: "Trailing backslash in string",
    text: '<?php $s = "foo\\\\"; ?>\n<div></div>',
    line: 2,
    col: 1,
    expect: "html",
  },
  // The 404.php bug regression: cursor at col 1 of a file that opens
  // with `<?php` on a line of its own must resolve to PHP, so that a
  // select-all toggle uses // for the whole file rather than <!-- -->
  // for every line.
  {
    name: "User's 404.php bug — col 1 of `<?php\\nrequire_once ...` line",
    text: "<?php\nrequire_once 'includes/header.php';\n?>\n    <div>x</div>\n<?php require_once 'includes/footer.php';",
    line: 1,
    col: 1,
    expect: "php",
  },
  // Same file, mid-line of the `require_once` (the second non-blank line)
  {
    name: "User's 404.php bug — mid-line of require_once",
    text: "<?php\nrequire_once 'includes/header.php';\n?>\n    <div>x</div>\n<?php require_once 'includes/footer.php';",
    line: 2,
    col: 1,
    expect: "php",
  },
  // After ?>, the HTML region: <div> line should still classify as html
  {
    name: "User's 404.php bug — HTML div line",
    text: "<?php\nrequire_once 'includes/header.php';\n?>\n    <div>x</div>\n<?php require_once 'includes/footer.php';",
    line: 4,
    col: 5,
    expect: "html",
  },
];

// --- Toggle tests ----------------------------------------------------------
// For each test, simulate `toggleSmartLineComment` and verify the resulting
// output is semantically correct: PHP code must be wrapped in `//`, HTML
// markup in `<!-- -->`, etc. This is the bug class the user reported in
// the screenshot — `<?php` must NEVER end up inside `<!-- ... -->`.

const toggleCases = [
  {
    name: "Toggle: select-all on a 404.php file → per-line syntax",
    text:
      "<?php\n" +
      "require_once 'includes/header.php';\n" +
      "?>\n" +
      "    <div class=\"card\">\n" +
      "        <h1>404</h1>\n" +
      "<?php require_once 'includes/footer.php';",
    // `<?php` and `?>` stay bare (they're structural PHP delimiters).
    // Every PHP code line gets `// `; every HTML markup line gets
    // wrapped in `<!-- -->`. The single-line `<?php require_once …`
    // at the end uses the INLINE form (`<?php // require_once …`)
    // because prefixing with `//` would break PHP's open-tag
    // recognition. Never the wrong way around.
    expectAfter:
      "<?php\n" +
      "// require_once 'includes/header.php';\n" +
      "?>\n" +
      "    <!-- <div class=\"card\"> -->\n" +
      "        <!-- <h1>404</h1> -->\n" +
      "<?php // require_once 'includes/footer.php';",
  },
  {
    name: "Toggle: only HTML lines",
    text: "<div>a</div>\n<p>b</p>",
    expectAfter: "<!-- <div>a</div> -->\n<!-- <p>b</p> -->",
  },
  {
    name: "Toggle: only PHP lines",
    text: "<?php\n$a = 1;\n$b = 2;",
    expectAfter: "<?php\n// $a = 1;\n// $b = 2;",
  },
  {
    name: "Toggle: idempotent when only some lines are commented",
    text:
      "<?php\n" +
      "$x = 1;\n" + // NOT commented — uncommented line among nothing else
      "?>\n" +
      "<div>html</div>",
    // All non-delimiter lines are uncommented (`$x = 1;` and
    // `<div>html</div>`). `<?php` and `?>` are bare delimiters but
    // don't count. Result: comment pass, which comments each line in
    // its own syntax.
    expectAfter:
      "<?php\n" +
      "// $x = 1;\n" +
      "?>\n" +
      "<!-- <div>html</div> -->",
  },
  {
    name: "Toggle: HTML lines stay HTML, PHP lines stay PHP — never mix syntaxes",
    text:
      "<?php\n" +
      "$x = 1;\n" +
      "?>\n" +
      "<div>y</div>\n" +
      "<?php echo $x;",
    // CRITICAL ASSERTION: no HTML line should ever be wrapped in `//`, and
    // no PHP line should ever be wrapped in `<!-- -->`. That's the bug
    // the screenshot showed — `<?php` ended up inside `<!-- ... -->` and
    // the PHP engine still executed it. The last line uses the INLINE
    // form because prefixing with `//` would break PHP's open-tag.
    expectAfter:
      "<?php\n" +
      "// $x = 1;\n" +
      "?>\n" +
      "<!-- <div>y</div> -->\n" +
      "<?php // echo $x;",
  },
  {
    name: "Toggle: real-world 404 file (the exact user scenario)",
    text:
      "<?php\n" +
      "require_once dirname(__DIR__) . '/includes/header.php';\n" +
      "require_once dirname(__DIR__) . '/utils/settings_manager.php';\n" +
      "$page_title = '404 — Not Found';\n" +
      "$social = get_social_settings();\n" +
      "?>\n" +
      "<section class=\"error-section\">\n" +
      "  <h1>404</h1>\n" +
      "</section>\n" +
      "<?php require_once dirname(__DIR__) . '/includes/footer.php';",
    // After toggle, every PHP line must start with `//` (or have `//`
    // inserted right after `<?php`), every HTML line must be wrapped in
    // `<!-- -->`. Never cross. PHP delimiters stay bare. The last line
    // — single-line `<?php require_once …` — must use the INLINE form
    // (`<?php // require_once …`), NOT `// <?php require_once …`.
    expectAfter:
      "<?php\n" +
      "// require_once dirname(__DIR__) . '/includes/header.php';\n" +
      "// require_once dirname(__DIR__) . '/utils/settings_manager.php';\n" +
      "// $page_title = '404 — Not Found';\n" +
      "// $social = get_social_settings();\n" +
      "?>\n" +
      "<!-- <section class=\"error-section\"> -->\n" +
      "  <!-- <h1>404</h1> -->\n" +
      "<!-- </section> -->\n" +
      "<?php // require_once dirname(__DIR__) . '/includes/footer.php';",
  },
  {
    name: "Toggle: round-trip — comment then uncomment returns to original",
    text:
      "<?php\n" +
      "$a = 1;\n" +
      "?>\n" +
      "<div>x</div>\n" +
      "<?php echo 'x';",
    // Note: the last line is `<?php echo 'x';` in HTML region (between
    // `?>` and EOL). This is an edge case — there is no fully correct
    // way to comment a single-line `<?php …;` when it sits OUTSIDE a
    // PHP block, because the PHP engine scans linearly for `<?php` and
    // will still parse it inside `<!-- … -->`. The pragmatic behaviour
    // is to HTML-comment it (semantically correct for the browser even
    // if PHP still parses it), and then uncomment back to the original.
    expectAfter: "<?php\n$a = 1;\n?>\n<div>x</div>\n<?php echo 'x';",
    doUncomment: true,
  },
  {
    name: "Toggle: inline <?php with code gets inline // after the tag",
    text: "<?php require_once 'includes/footer.php';",
    // The user's exact case: a single-line `<?php require_once …`. We
    // must NOT turn it into `// <?php require_once …` because that
    // breaks PHP's open-tag recognition. Instead we inject `// ` right
    // after the `<?php`, giving `<?php // require_once …` — PHP opens
    // the block, hits `//`, skips the statement.
    expectAfter: "<?php // require_once 'includes/footer.php';",
  },
  {
    name: "Toggle: inline <?php with code → uncomment restores exactly",
    text: "<?php require_once 'includes/footer.php';",
    expectAfter: "<?php require_once 'includes/footer.php';",
    doUncomment: true,
  },
  {
    name: "Toggle: indented inline <?php with code",
    text: "    <?php require_once 'includes/footer.php';",
    expectAfter: "    <?php // require_once 'includes/footer.php';",
  },
  {
    name: "Toggle: inline <?= with code",
    text: "<?= $title ?>",
    // Short echo tag `<?=` is rewritten as `<?php //=` so the comment
    // marker lives in the long-tag form. This is the convention used
    // by PhpStorm / IntelliJ — it preserves the `=` that comes after
    // `<?=` as part of the original short-echo syntax, and emits a
    // canonical `<?php //=…` comment.
    expectAfter: "<?php //= $title ?>",
  },
  {
    name: "Toggle: inline <?=$_username?> — short echo with no space",
    text: "<?=$_username?>",
    // The exact case the user reported. `<?=` becomes `<?php //=` and
    // everything after the `=` is preserved verbatim.
    expectAfter: "<?php //=$_username?>",
  },
  {
    name: "Toggle: inline <?=$_username?> → uncomment restores exactly",
    text: "<?=$_username?>",
    expectAfter: "<?=$_username?>",
    doUncomment: true,
  },
  {
    name: "Toggle: inline <?= with expression and trailing close tag",
    text: "<div class=\"user\"><?=$user['name']?></div>",
    // The line starts with `<div class="user">` so it classifies as
    // HTML and gets a `<!-- … -->` wrapper. Each inline `<?= … ?>`
    // segment inside is ALSO rewritten to `<?php //= … ?>` so PHP
    // skips those expressions regardless of the outer wrapper.
    // This is the new behavior — see `rewriteInlinePhpSegments`.
    expectAfter: "<!-- <div class=\"user\"><?php //=$user['name']?></div> -->",
  },
  {
    name: "Toggle: inline <?= $x with surrounding whitespace",
    text: "    <?= $user ?>",
    expectAfter: "    <?php //= $user ?>",
  },
  {
    name: "Toggle: mixed line with multiple <?= segments — comment rewrites each segment",
    text: "© <?= date('Y') ?> <b><?= htmlspecialchars(SITE_NAME) ?></b>. Phiên bản Việt Nam.",
    // Leading char is `©` so the line classifies as HTML and gets a
    // `<!-- … -->` wrapper. But each `<?= expr ?>` segment is FIRST
    // rewritten to `<?php //= expr ?>` so PHP skips it regardless of
    // whether the outer wrapper is present. Without the segment
    // rewrite the outer wrapper would be the only thing keeping PHP
    // from running the code, which is fragile and visually confusing.
    expectAfter:
      "<!-- © <?php //= date('Y') ?> <b><?php //= htmlspecialchars(SITE_NAME) ?></b>. Phiên bản Việt Nam. -->",
  },
  {
    name: "Toggle: mixed line with multiple <?= segments — round-trip",
    text: "© <?= date('Y') ?> <b><?= htmlspecialchars(SITE_NAME) ?></b>. Phiên bản Việt Nam.",
    expectAfter:
      "© <?= date('Y') ?> <b><?= htmlspecialchars(SITE_NAME) ?></b>. Phiên bản Việt Nam.",
    doUncomment: true,
  },
  {
    name: "Toggle: mixed line single <?= segment",
    text: "© <?= date('Y') ?> Việt Nam.",
    expectAfter: "<!-- © <?php //= date('Y') ?> Việt Nam. -->",
  },
  {
    name: "Toggle: mixed line <?= with array expression",
    text: "<span><?= $user['name'] ?></span>",
    expectAfter: "<!-- <span><?php //= $user['name'] ?></span> -->",
  },
  {
    name: "Toggle: full 404 file with inline <?php at the end",
    text:
      "<?php\n" +
      "require_once 'header.php';\n" +
      "?>\n" +
      "<div>content</div>\n" +
      "<?php require_once 'footer.php';",
    // The last line must be `<?php // require_once …`, NOT
    // `// <?php require_once …`. The middle PHP block must still use
    // `// ` per line; HTML lines must be `<!-- -->`; delimiters bare.
    expectAfter:
      "<?php\n" +
      "// require_once 'header.php';\n" +
      "?>\n" +
      "<!-- <div>content</div> -->\n" +
      "<?php // require_once 'footer.php';",
  },
  {
    name: "Toggle: select-all round-trip — comment then uncomment restores original",
    text:
      "<?php\n" +
      "require_once 'header.php';\n" +
      "?>\n" +
      "<div>content</div>\n" +
      "<?php require_once 'footer.php';",
    // Second toggle must restore the original file verbatim. The bug
    // fixed here was: after the comment pass the file looks like
    //   <?php
    //   // require_once …
    //   ?>
    //   <!-- <div>…</div> -->
    //   <?php // require_once …
    // which has bare `<?php` and `?>` lines (delimiters) plus a mix of
    // `// `, inline-`<?php //`, and `<!-- -->` comment patterns. A
    // naïve `every(lineIsCommented)` check would see `<?php` and `?>`
    // as "not commented" and refuse to uncomment — leaving the user
    // stuck. The fix counts bare delimiters as expected, so the
    // selection as a whole qualifies as commented and toggle uncomments
    // every code line back to its source.
    expectAfter:
      "<?php\n" +
      "require_once 'header.php';\n" +
      "?>\n" +
      "<div>content</div>\n" +
      "<?php require_once 'footer.php';",
    doUncomment: true,
  },
];

let pass = 0;
let fail = 0;

for (const c of cases) {
  try {
    const got = detect(c.text, c.line, c.col);
    assert.equal(got, c.expect, `expected ${c.expect}, got ${got}`);
    console.log(`PASS  ${c.name}`);
    pass++;
  } catch (err) {
    console.log(`FAIL  ${c.name}`);
    console.log(`      ${err.message}`);
    console.log(`      text: ${JSON.stringify(c.text)}`);
    fail++;
  }
}

for (const c of toggleCases) {
  try {
    let result = simulateToggle(c.text);
    if (c.doUncomment) {
      // First pass commented, second pass should uncomment
      result = simulateToggle(result.join("\n"), "uncomment");
    }
    const joined = result.join("\n");
    assert.equal(joined, c.expectAfter, `\n--- got ---\n${joined}\n--- expected ---\n${c.expectAfter}`);
    console.log(`PASS  ${c.name}`);
    pass++;
  } catch (err) {
    console.log(`FAIL  ${c.name}`);
    console.log(`      ${err.message}`);
    fail++;
  }
}

console.log(`\n${pass}/${pass + fail} passed`);
if (fail > 0) process.exit(1);
