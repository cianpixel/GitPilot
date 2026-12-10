import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const directory = mkdtempSync(join(tmpdir(), "gitpilot-format-"));
try {
  const source = join(directory, "sample.html");
  writeFileSync(join(directory, ".editorconfig"), "root = true\n[*.html]\nindent_style = space\nindent_size = 4\n");
  writeFileSync(source, "<div>\n<p>text</p>\n</div>\n");
  const editorconfig = require("editorconfig");
  assert.equal(editorconfig.parseSync(source).indent_size, 4);
  const cli = require.resolve("js-beautify/js/bin/html-beautify.js");
  const result = spawnSync(process.execPath, [cli, "--editorconfig", source], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /\n {4}<p>text<\/p>/);
  console.log("EditorConfig and HTML formatter integration passed");
} finally {
  rmSync(directory, { recursive: true, force: true });
}
