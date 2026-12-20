interface RevealModel {
  isDisposed(): boolean;
  getLineCount(): number;
  getLineMaxColumn(line: number): number;
}

interface RevealEditor {
  getModel(): RevealModel | null;
  revealLineInCenter(line: number): void;
  setPosition(position: { lineNumber: number; column: number }): void;
  focus(): void;
}

/** A tab switch can precede Monaco's model switch; leave the request pending until both are ready. */
export function revealPendingLocation(
  editor: RevealEditor | null,
  expectedModel: RevealModel | undefined,
  request: { line: number; column?: number },
  contentReady: boolean,
): boolean {
  if (!editor || !expectedModel || !contentReady || expectedModel.isDisposed())
    return false;
  if (editor.getModel() !== expectedModel) return false;
  const line = Math.max(
    1,
    Math.min(request.line, expectedModel.getLineCount()),
  );
  const column = Math.max(
    1,
    Math.min(request.column ?? 1, expectedModel.getLineMaxColumn(line)),
  );
  editor.setPosition({ lineNumber: line, column });
  editor.revealLineInCenter(line);
  editor.focus();
  return true;
}
