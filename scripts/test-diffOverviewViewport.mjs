// Run with: node scripts/test-diffOverviewViewport.mjs
import assert from "node:assert/strict";
import { mock } from "node:test";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["src/lib/diffOverviewViewport.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const { bindDiffOverviewViewport, getDiffOverviewViewport } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
);

assert.deepEqual(getDiffOverviewViewport(600, 2000, 1400, 600), { top: 420, height: 180 });
assert.deepEqual(getDiffOverviewViewport(600, 2000, 9999, 600), { top: 420, height: 180 });
assert.deepEqual(getDiffOverviewViewport(600, 300, 0, 600), { top: 0, height: 600 });
assert.deepEqual(getDiffOverviewViewport(0, 2000, 0, 600), { top: 0, height: 0 });

const saved = {
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  ResizeObserver: globalThis.ResizeObserver,
};
let sequence = 0;
const frames = new Map();
let onResize;
let disconnected = false;
globalThis.requestAnimationFrame = (callback) => {
  frames.set(++sequence, callback);
  return sequence;
};
globalThis.cancelAnimationFrame = (id) => frames.delete(id);
globalThis.ResizeObserver = class {
  constructor(callback) { onResize = callback; }
  observe = mock.fn();
  disconnect() { disconnected = true; }
};
const flush = () => {
  const pending = [...frames.values()];
  frames.clear();
  for (const callback of pending) callback();
};
const makeThumb = () => {
  const properties = new Map();
  const writes = [];
  return {
    properties, writes,
    style: {
      setProperty(name, value) { properties.set(name, value); writes.push(name); },
      removeProperty(name) { properties.delete(name); },
    },
  };
};

try {
  let thumb = makeThumb();
  let hostHeight = 600;
  let heightReads = 0;
  const host = {
    get clientHeight() { heightReads++; return hostHeight; },
    querySelector: () => thumb,
    // Writing inherited variables here would invalidate the entire diff tree.
    style: { setProperty() { assert.fail("Overview styles must stay on the thumb"); } },
    classList: { add: mock.fn(), remove: mock.fn() },
    addEventListener: mock.fn(), removeEventListener: mock.fn(),
  };
  const listeners = {};
  let disposedSubscriptions = 0;
  const subscribe = (name) => (callback) => {
    listeners[name] = callback;
    return { dispose() { delete listeners[name]; disposedSubscriptions++; } };
  };
  let scrollTop = 0;
  let scrollHeight = 2000;
  const modified = {
    getLayoutInfo: () => ({ height: hostHeight }),
    getScrollHeight: () => scrollHeight,
    getScrollTop: () => scrollTop,
    onDidScrollChange: subscribe("scroll"),
    onDidLayoutChange: subscribe("layout"),
  };
  const cleanup = bindDiffOverviewViewport({
    getModifiedEditor: () => modified,
    onDidUpdateDiff: subscribe("diff"),
  }, host);
  flush();
  assert.equal(thumb.properties.get("--gitpilot-diff-viewport-height"), "180px");
  thumb.writes.length = 0;

  for (const top of [100, 150, 200]) {
    scrollTop = top;
    listeners.scroll({ scrollTopChanged: true });
  }
  assert.equal(frames.size, 1, "scroll events are coalesced into one frame");
  flush();
  assert.equal(thumb.properties.get("--gitpilot-diff-viewport-top"), "60px");
  assert.deepEqual(thumb.writes, ["--gitpilot-diff-viewport-top"]);
  assert.equal(heightReads, 1, "scrolling must not force host layout reads");
  listeners.scroll({ scrollLeftChanged: true });
  assert.equal(frames.size, 0, "horizontal scrolling does not change the overview viewport");

  hostHeight = 400;
  onResize();
  flush();
  assert.equal(thumb.properties.get("--gitpilot-diff-viewport-height"), "80px");
  assert.equal(heightReads, 2);
  scrollHeight = 1000;
  listeners.scroll({ scrollHeightChanged: true });
  flush();
  assert.equal(thumb.properties.get("--gitpilot-diff-viewport-height"), "160px");

  thumb = makeThumb();
  listeners.diff();
  flush();
  assert.equal(thumb.properties.get("--gitpilot-diff-viewport-top"), "80px");
  assert.equal(thumb.properties.get("--gitpilot-diff-viewport-height"), "160px");
  listeners.layout();
  assert.equal(frames.size, 1);
  cleanup();
  assert.equal(frames.size, 0, "disposing cancels pending animation frames");
  assert.equal(disposedSubscriptions, 3);
  assert.equal(disconnected, true);
  assert.equal(thumb.properties.size, 0);
} finally {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
}
console.log("Diff overview geometry, scoped styles, frame batching, resize and disposal passed.");
