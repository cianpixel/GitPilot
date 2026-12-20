import { strict as assert } from "node:assert";
import { test } from "node:test";
import { revealPendingLocation } from "../src/features/editor/pendingReveal.ts";

function model(lines: number, maxColumn = 80) {
  return {
    isDisposed: () => false,
    getLineCount: () => lines,
    getLineMaxColumn: () => maxColumn,
  };
}

function editor(attached: ReturnType<typeof model> | null) {
  const revealed: number[] = [];
  const positions: { lineNumber: number; column: number }[] = [];
  let focused = false;
  return {
    revealed,
    positions,
    focused: () => focused,
    getModel: () => attached,
    revealLineInCenter: (line: number) => {
      revealed.push(line);
    },
    setPosition: (position: { lineNumber: number; column: number }) => {
      positions.push(position);
    },
    focus: () => {
      focused = true;
    },
  };
}

test("a new tab's reveal is not consumed on the previous file's model", () => {
  const previous = model(1500);
  const target = model(600);
  const ed = editor(previous);
  assert.equal(
    revealPendingLocation(ed, target, { line: 215, column: 12 }, true),
    false,
  );
  assert.deepEqual(ed.revealed, []);
  assert.deepEqual(ed.positions, []);
  assert.equal(ed.focused(), false);
});

test("a placeholder model waits for file loading even for a first-line match", () => {
  const placeholder = model(1, 1);
  const ed = editor(placeholder);
  assert.equal(
    revealPendingLocation(ed, placeholder, { line: 1, column: 30 }, false),
    false,
  );
  assert.deepEqual(ed.revealed, []);
});

test("the original request is fulfilled when the target model finishes loading", () => {
  let lines = 1;
  const target = {
    isDisposed: () => false,
    getLineCount: () => lines,
    getLineMaxColumn: () => 80,
  };
  const ed = editor(target);
  const request = { line: 215, column: 12 };
  assert.equal(revealPendingLocation(ed, target, request, false), false);
  lines = 600;
  assert.equal(revealPendingLocation(ed, target, request, true), true);
  assert.deepEqual(ed.revealed, [215]);
  assert.deepEqual(ed.positions, [{ lineNumber: 215, column: 12 }]);
  assert.equal(ed.focused(), true);
});

test("loaded files clamp stale search locations to valid lines and columns", () => {
  const target = model(10, 20);
  const ed = editor(target);
  assert.equal(
    revealPendingLocation(ed, target, { line: 215, column: 50 }, true),
    true,
  );
  assert.deepEqual(ed.positions, [{ lineNumber: 10, column: 20 }]);
});

test("missing and disposed editors or models keep the request pending", () => {
  const target = model(500);
  const ed = editor(target);
  assert.equal(revealPendingLocation(null, target, { line: 215 }, true), false);
  assert.equal(
    revealPendingLocation(ed, undefined, { line: 215 }, true),
    false,
  );
  assert.equal(
    revealPendingLocation(editor(null), target, { line: 215 }, true),
    false,
  );
  assert.equal(
    revealPendingLocation(
      ed,
      { ...target, isDisposed: () => true },
      { line: 215 },
      true,
    ),
    false,
  );
});
