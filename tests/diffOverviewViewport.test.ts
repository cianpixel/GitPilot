import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getDiffOverviewViewport } from "../src/lib/diffOverviewViewport.ts";

test("a change's position inside the overview viewport matches its position on screen", () => {
  const visibleHeight = 604;
  const scrollHeight = 24048;
  const scrollTop = 1000;
  const changeTop = scrollTop + visibleHeight * 0.9;
  const viewport = getDiffOverviewViewport(
    visibleHeight,
    scrollHeight,
    scrollTop,
    visibleHeight,
  );
  const markerTop = (changeTop * visibleHeight) / scrollHeight;
  assert.ok(viewport.height < 20);
  assert.ok(
    Math.abs((markerTop - viewport.top) / viewport.height - 0.9) < 1e-10,
  );
});

test("opening and resizing the bottom dock changes viewport height on the document scale", () => {
  for (const visibleHeight of [804, 604, 404]) {
    const viewport = getDiffOverviewViewport(
      visibleHeight,
      24048,
      0,
      visibleHeight,
    );
    assert.equal(viewport.top, 0);
    assert.ok(Math.abs(viewport.height - (visibleHeight * visibleHeight) / 24048) < 1e-10);
  }
});

test("the indicator reaches the bottom exactly at the document's end", () => {
  for (const visibleHeight of [804, 604, 404]) {
    const viewport = getDiffOverviewViewport(
      visibleHeight,
      24048,
      24048 - visibleHeight,
      visibleHeight,
    );
    assert.ok(Math.abs(viewport.top + viewport.height - visibleHeight) < 1e-10);
  }
});

test("short documents, hidden editors, and stale scroll positions remain in bounds", () => {
  assert.deepEqual(getDiffOverviewViewport(600, 400, 50, 600), {
    top: 0,
    height: 600,
  });
  assert.deepEqual(
    getDiffOverviewViewport(600, 24048, -100, 600),
    getDiffOverviewViewport(600, 24048, 0, 600),
  );
  assert.deepEqual(
    getDiffOverviewViewport(600, 24048, 99999, 600),
    getDiffOverviewViewport(600, 24048, 23448, 600),
  );
  assert.deepEqual(getDiffOverviewViewport(0, 24048, 50, 0), {
    top: 0,
    height: 0,
  });
});
