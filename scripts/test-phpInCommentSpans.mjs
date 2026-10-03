/**
 * Standalone test runner for the PHP-in-comment span extractor. The
 * extractor is the pure-data layer of `phpInCommentHighlighter.ts`,
 * extracted so we can hit it without spinning up a Monaco editor.
 *
 * Usage: node scripts/test-phpInCommentSpans.mjs
 */

import assert from "node:assert/strict";
import { extractPhpInCommentSpans } from "../src/features/editor/phpInCommentHighlighter.ts";

let passed = 0;
let failed = 0;
const cases = [];

function run(name, fn) {
  cases.push({ name, fn });
}

function spansEqualText(spans, text, expected, msg) {
  const actual = spans
    .map((s) => ({ kind: s.kind, slice: text.slice(s.start, s.end) }))
    .filter((s) => s.slice.length > 0);
  assert.deepStrictEqual(
    actual,
    expected,
    `${msg}\n  actual:   ${JSON.stringify(actual)}\n  expected: ${JSON.stringify(expected)}`,
  );
}

run("Empty input → no spans", () => {
  const spans = extractPhpInCommentSpans("");
  assert.equal(spans.length, 0);
});

run("No comments → no spans", () => {
  const text = "© 2024\n<div>Hello</div>";
  const spans = extractPhpInCommentSpans(text);
  assert.equal(spans.length, 0);
});

run("Comment without PHP → no spans", () => {
  const text = "<!-- just text -->";
  const spans = extractPhpInCommentSpans(text);
  assert.equal(spans.length, 0);
});

run("Single <?= segment inside comment", () => {
  const text = "<!-- © <?= date('Y') ?> -->";
  const spans = extractPhpInCommentSpans(text);
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: " date('Y') " },
      { kind: "close", slice: "?>" },
    ],
    "single short-echo segment",
  );
});

run("<?= with no whitespace", () => {
  const text = "<!-- <?=$x?> -->";
  const spans = extractPhpInCommentSpans(text);
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: "$x" },
      { kind: "close", slice: "?>" },
    ],
    "tight <?=",
  );
});

run("<?php segment with statement body", () => {
  const text = "<!-- <?php echo SITE_NAME; ?> -->";
  const spans = extractPhpInCommentSpans(text);
  // `findExprStart` returns the literal open-tag width (no trailing
  // whitespace). The single space after `<?php` belongs to the
  // expression body so PHP-tag color stops exactly at the `p` of
  // `php`, not at the first space.
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?php" },
      { kind: "expr", slice: " echo SITE_NAME; " },
      { kind: "close", slice: "?>" },
    ],
    "long tag with statement",
  );
});

run("Multiple segments in one comment", () => {
  // Exact mixed-line case from the user report.
  const text =
    "<!-- © <?= date('Y') ?> <b><?= htmlspecialchars(SITE_NAME) ?></b>. Việt Nam. -->";
  const spans = extractPhpInCommentSpans(text);
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: " date('Y') " },
      { kind: "close", slice: "?>" },
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: " htmlspecialchars(SITE_NAME) " },
      { kind: "close", slice: "?>" },
    ],
    "two <?= segments",
  );
});

run("Mixed <?= and <?php in same comment", () => {
  const text = "<!-- <?= $a ?> then <?php foo($b); ?> -->";
  const spans = extractPhpInCommentSpans(text);
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: " $a " },
      { kind: "close", slice: "?>" },
      { kind: "open", slice: "<?php" },
      { kind: "expr", slice: " foo($b); " },
      { kind: "close", slice: "?>" },
    ],
    "short and long tags",
  );
});

run("Multi-line comment with PHP segments", () => {
  const text = "<!--\n  <?= $a ?>\n  <?php foo(); ?>\n-->";
  const spans = extractPhpInCommentSpans(text);
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: " $a " },
      { kind: "close", slice: "?>" },
      { kind: "open", slice: "<?php" },
      { kind: "expr", slice: " foo(); " },
      { kind: "close", slice: "?>" },
    ],
    "multi-line body",
  );
});

run("Bare <? (no php/=) is not matched", () => {
  // Short open tag `<?` is excluded on purpose.
  const text = "<!-- <? $x = 1; ?> -->";
  const spans = extractPhpInCommentSpans(text);
  assert.equal(spans.length, 0, "should ignore bare short open tag");
});

run("PHP outside any comment is not matched", () => {
  const text = "<div>plain <?= $x ?></div>";
  const spans = extractPhpInCommentSpans(text);
  assert.equal(spans.length, 0);
});

run("PHP inside <pre> block is not matched", () => {
  // Pre is not a comment, so we deliberately skip it.
  const text = "<pre><?= $x ?></pre>";
  const spans = extractPhpInCommentSpans(text);
  assert.equal(spans.length, 0);
});

run("Multiple comment blocks", () => {
  const text =
    "<!-- <?= $a ?> -->\n<div>mid</div>\n<!-- <?php echo $b; ?> -->";
  const spans = extractPhpInCommentSpans(text);
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: " $a " },
      { kind: "close", slice: "?>" },
      { kind: "open", slice: "<?php" },
      { kind: "expr", slice: " echo $b; " },
      { kind: "close", slice: "?>" },
    ],
    "two comment blocks",
  );
});

run("Adjacent segments share close with open of next", () => {
  const text = "<!-- <?=$a?><?=$b?> -->";
  const spans = extractPhpInCommentSpans(text);
  spansEqualText(
    spans,
    text,
    [
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: "$a" },
      { kind: "close", slice: "?>" },
      { kind: "open", slice: "<?=" },
      { kind: "expr", slice: "$b" },
      { kind: "close", slice: "?>" },
    ],
    "adjacent back-to-back",
  );
});

run("Offset of spans stays consistent across line breaks", () => {
  // Use lineOf/columnOf after extracting: just sanity-check that
  // start/end are valid UTF-16 indexes (length-wise) into the text.
  const text = "<?php\n// header\n<!-- <?= $mid ?> -->\n?>";
  const spans = extractPhpInCommentSpans(text);
  for (const s of spans) {
    assert.ok(s.start >= 0 && s.end <= text.length);
    assert.ok(s.end >= s.start);
  }
  assert.ok(spans.length === 3);
});

// Run all cases
for (const c of cases) {
  try {
    await c.fn();
    passed++;
    console.log(`PASS  ${c.name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${c.name}`);
    console.log(`      ${err.message}`);
  }
}

console.log(`\n${passed}/${cases.length} passed`);
process.exit(failed === 0 ? 0 : 1);
