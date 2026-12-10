import assert from "node:assert/strict";
import { build } from "esbuild";

// The old span extractor no longer exists. Exercise the actual mixed-language
// detector used by the editor rather than a copy of its implementation.
const bundle = await build({
  entryPoints: ["src/features/editor/smartComment.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
});
const { detectLanguageAtPosition } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`,
);

function model(text, language = "php") {
  const lines = text.split("\n");
  return {
    getLanguageId: () => language,
    getValue: () => text,
    getLineContent: (line) => lines[line - 1],
  };
}

const cases = [
  ["HTML outside PHP", "<div>hello</div>", 1, "html"],
  ["PHP inside block", "<?php\n echo $a;\n?>", 2, "php"],
  ["HTML after PHP", "<?php echo $a; ?>\n<div>hello</div>", 2, "html"],
  ["PHP string containing closing tag", "<?php\n $a = '?>';\n echo $a;\n?>", 3, "php"],
  ["JavaScript inside script", "<script>\n const x = 1;\n</script>", 2, "js"],
  ["CSS inside style", "<style>\n body { color: red; }\n</style>", 2, "css"],
];
for (const [name, text, line, expected] of cases) {
  assert.equal(detectLanguageAtPosition(model(text), line, 2), expected, name);
  console.log(`PASS  ${name}`);
}
console.log(`${cases.length} editor language detection checks passed`);
