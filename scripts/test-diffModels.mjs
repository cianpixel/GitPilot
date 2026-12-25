// Run with: node scripts/test-diffModels.mjs
import assert from "node:assert/strict";
import { build } from "esbuild";

const bundled = await build({
  entryPoints: ["src/lib/diffModels.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const { setDiffEditorModel } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
);

function makeEditor() {
  const calls = [];
  const views = [];
  const editor = {
    failAttach: false,
    createViewModel(model) {
      const view = {
        model,
        cancelled: false,
        disposeCount: 0,
        dispose() {
          this.cancelled = true;
          this.disposeCount++;
          calls.push(["dispose", model]);
        },
      };
      views.push(view);
      return view;
    },
    setModel(view) {
      if (this.failAttach) throw new Error("attachment failed");
      calls.push(["attach", view?.model ?? null]);
      this.current = view;
      // Like Monaco 0.58, replacing a model does not synchronously dispose
      // the previous view. The app must cancel it before releasing the text.
    },
  };
  return { editor, views, calls };
}

{
  const { editor, views, calls } = makeEditor();
  const first = { original: { disposed: false }, modified: { disposed: false } };
  const second = { original: {}, modified: {} };
  setDiffEditorModel(editor, first);
  assert.equal(views[0].cancelled, false);
  setDiffEditorModel(editor, second);
  assert.deepEqual(calls, [["attach", first], ["attach", second], ["dispose", first]]);
  first.original.disposed = true;
  first.modified.disposed = true;
  assert.equal(views[0].cancelled, true, "old worker requests are cancelled before text disposal");
  assert.equal(views[1].cancelled, false, "the current diff keeps computing");
  setDiffEditorModel(editor, null);
  assert.equal(editor.current, null);
  assert.equal(views[1].cancelled, true);
  setDiffEditorModel(editor, null);
  assert.deepEqual(views.map((v) => v.disposeCount), [1, 1]);
}

{
  const { editor, views } = makeEditor();
  setDiffEditorModel(editor, { original: {}, modified: {} });
  editor.failAttach = true;
  assert.throws(
    () => setDiffEditorModel(editor, { original: {}, modified: {} }),
    /attachment failed/,
  );
  assert.equal(views[0].cancelled, false, "an attachment failure retains the current view");
  assert.equal(views[1].disposeCount, 1, "the unattached view is released on failure");
  editor.failAttach = false;
  setDiffEditorModel(editor, null);
  assert.equal(views[0].disposeCount, 1);
}

{
  const left = makeEditor();
  const right = makeEditor();
  setDiffEditorModel(left.editor, { original: {}, modified: {} });
  setDiffEditorModel(right.editor, { original: {}, modified: {} });
  setDiffEditorModel(left.editor, null);
  assert.equal(right.views[0].cancelled, false, "separate viewers own separate diff computations");
  setDiffEditorModel(right.editor, null);
}
console.log("Diff model replacement, cancellation, cleanup, failure recovery and viewer isolation passed.");
