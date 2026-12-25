import type * as monaco from "monaco-editor";

const ownedViewModels = new WeakMap<
  monaco.editor.IStandaloneDiffEditor,
  monaco.editor.IDiffEditorViewModel
>();

/**
 * Cancel the previous diff before callers dispose its text models.
 * Monaco defers disposal of implicitly created view models. Owning the view
 * model explicitly lets us cancel pending worker requests synchronously.
 */
export function setDiffEditorModel(
  editor: monaco.editor.IStandaloneDiffEditor,
  model: monaco.editor.IDiffEditorModel | null,
) {
  const previous = ownedViewModels.get(editor);
  const next = model ? editor.createViewModel(model) : null;
  try {
    editor.setModel(next);
  } catch (error) {
    next?.dispose();
    throw error;
  }
  if (next) ownedViewModels.set(editor, next);
  else ownedViewModels.delete(editor);
  previous?.dispose();
}
