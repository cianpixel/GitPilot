// Run with: node scripts/test-historyGraphLayout.mjs
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["src/features/repos/historyGraphLayout.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const { getHistoryGraphLayout, resizeHistoryGraphWidth, revealHistoryGraphLane } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
);

assert.deepEqual(getHistoryGraphLayout(0, 800), { naturalWidth: 14, viewportWidth: 14, maxScroll: 0 });
assert.deepEqual(getHistoryGraphLayout(3, 800), { naturalWidth: 56, viewportWidth: 56, maxScroll: 0 });
for (const panelWidth of [280, 360, 480, 800]) {
  const layout = getHistoryGraphLayout(100, panelWidth);
  assert.equal(layout.naturalWidth, 1414, "all graph lanes remain accessible");
  assert.ok(layout.viewportWidth <= 112);
  assert.ok(layout.viewportWidth <= panelWidth * 0.22, "the graph leaves room for commit and file names");
  let offset = 0;
  for (const lane of [30, 100, 15, 0]) {
    offset = revealHistoryGraphLane(lane, offset, layout.viewportWidth, layout.maxScroll);
    assert.ok(offset >= 0 && offset <= layout.maxScroll);
    assert.ok(lane * 14 >= offset);
    assert.ok((lane + 1) * 14 <= offset + layout.viewportWidth);
  }
}
assert.equal(revealHistoryGraphLane(2, 0, 112, 1000), 0, "visible nodes do not shift the graph");
assert.equal(getHistoryGraphLayout(100, 0).viewportWidth, 14);
assert.equal(getHistoryGraphLayout(100, 800, 400).viewportWidth, 400);
assert.equal(getHistoryGraphLayout(100, 800, 2000).viewportWidth, 620, "manual resizing leaves space for commit names");
assert.equal(getHistoryGraphLayout(100, 280, 400).viewportWidth, 100, "narrowing the panel clamps the preferred width");
assert.equal(getHistoryGraphLayout(3, 800, 400).viewportWidth, 56, "no empty width beyond the last lane");
assert.equal(getHistoryGraphLayout(100, 800, -50).viewportWidth, 14);
assert.equal(getHistoryGraphLayout(100, 800, null).viewportWidth, 112, "reset restores automatic width");
let preferredWidth = null;
for (let step = 0; step < 40; step++) {
  preferredWidth = resizeHistoryGraphWidth(100, 800, preferredWidth, 0.5);
}
assert.equal(preferredWidth, 132, "fractional pointer movement must accumulate without rounding loss");
for (let step = 0; step < 40; step++) {
  preferredWidth = resizeHistoryGraphWidth(100, 800, preferredWidth, -0.5);
}
assert.equal(preferredWidth, 112, "reversing a drag follows the same distance");
assert.equal(resizeHistoryGraphWidth(100, 800, 619.5, 10), 620);
assert.equal(resizeHistoryGraphWidth(100, 800, 620, -0.5), 619.5);
assert.equal(resizeHistoryGraphWidth(100, 280, 400, -0.5), 99.5, "resize starts at the visible width after panel clamping");
console.log("History graph width budgets, full lane access and selected-node reveal passed.");
