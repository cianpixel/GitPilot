import type * as Monaco from "monaco-editor";

export type LineChangeType = "added" | "modified" | "deleted";

export interface LineChange {
  type: LineChangeType;
  startLine: number; // 1-based line number in modified file
  endLine: number; // 1-based line number in modified file
}

/**
 * High-performance, memory-efficient line diff algorithm (Myers with common prefix/suffix trimming).
 * Optimized to run in < 1ms for typical editing buffers without UI freezes.
 */
export function computeLineChanges(
  originalText: string,
  modifiedText: string,
): LineChange[] {
  if (originalText === modifiedText) return [];

  const linesA = originalText.split(/\r?\n/);
  const linesB = modifiedText.split(/\r?\n/);
  const lenA = linesA.length;
  const lenB = linesB.length;

  // Edge cases: empty texts
  if (originalText === "") {
    return [{ type: "added", startLine: 1, endLine: Math.max(1, lenB) }];
  }
  if (modifiedText === "") {
    return [{ type: "deleted", startLine: 1, endLine: 1 }];
  }

  // 1. Fast common prefix scan
  let start = 0;
  while (start < lenA && start < lenB && linesA[start] === linesB[start]) {
    start++;
  }

  // 2. Fast common suffix scan
  let endA = lenA - 1;
  let endB = lenB - 1;
  while (endA >= start && endB >= start && linesA[endA] === linesB[endB]) {
    endA--;
    endB--;
  }

  // Check if all differences were covered by prefix/suffix
  if (start > endA && start > endB) {
    return [];
  }

  // Pure insertion
  if (start > endA) {
    return [{ type: "added", startLine: start + 1, endLine: endB + 1 }];
  }

  // Pure deletion
  if (start > endB) {
    const delLine = Math.min(lenB > 0 ? lenB : 1, Math.max(1, start + 1));
    return [{ type: "deleted", startLine: delLine, endLine: delLine }];
  }

  // 3. Myers Diff on remaining middle slice
  const sliceA = linesA.slice(start, endA + 1);
  const sliceB = linesB.slice(start, endB + 1);
  const n = sliceA.length;
  const m = sliceB.length;

  // Safety threshold to avoid long freezes on massive edits (e.g. minified bundles)
  const maxD = Math.min(n + m, 2000);

  // Map unique string lines to integer IDs for O(1) comparison
  const map = new Map<string, number>();
  let nextId = 0;
  const getId = (s: string): number => {
    let id = map.get(s);
    if (id === undefined) {
      id = nextId++;
      map.set(s, id);
    }
    return id;
  };
  const a = sliceA.map(getId);
  const b = sliceB.map(getId);

  const offset = maxD;
  const v = new Int32Array(2 * maxD + 1);
  v.fill(-1);
  v[offset + 1] = 0;

  const trace: Int32Array[] = [];
  let reached = false;
  let finalD = 0;

  for (let d = 0; d <= maxD; d++) {
    trace.push(new Int32Array(v));
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        reached = true;
        finalD = d;
        break;
      }
    }
    if (reached) break;
  }

  // Fallback if edit distance exceeded safety threshold
  if (!reached) {
    return [{ type: "modified", startLine: start + 1, endLine: endB + 1 }];
  }

  // 4. Backtrack to build edit operations
  let x = n;
  let y = m;
  interface Edit {
    type: "keep" | "ins" | "del";
    x?: number;
    y?: number;
  }
  const edits: Edit[] = [];

  for (let d = finalD; d > 0; d--) {
    const vPrev = trace[d];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && vPrev[offset + k - 1] < vPrev[offset + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = vPrev[offset + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      edits.unshift({ type: "keep", x: x - 1, y: y - 1 });
      x--;
      y--;
    }

    if (d > 0) {
      if (x === prevX) {
        edits.unshift({ type: "ins", y: y - 1 });
        y--;
      } else {
        edits.unshift({ type: "del", x: x - 1 });
        x--;
      }
    }
  }
  while (x > 0 && y > 0) {
    edits.unshift({ type: "keep", x: x - 1, y: y - 1 });
    x--;
    y--;
  }

  // 5. Group edits into contiguous hunk line changes
  const changes: LineChange[] = [];
  let curInsStart = -1;
  let curInsEnd = -1;
  let hasDel = false;
  let lastKeepB = start; // 0-based index in linesB

  const flushHunk = () => {
    if (curInsStart !== -1) {
      const startLine = start + curInsStart + 1;
      const endLine = start + curInsEnd + 1;
      changes.push({
        type: hasDel ? "modified" : "added",
        startLine,
        endLine,
      });
    } else if (hasDel) {
      const delLine = Math.min(lenB > 0 ? lenB : 1, Math.max(1, lastKeepB + 1));
      changes.push({
        type: "deleted",
        startLine: delLine,
        endLine: delLine,
      });
    }
    curInsStart = -1;
    curInsEnd = -1;
    hasDel = false;
  };

  for (const edit of edits) {
    if (edit.type === "keep") {
      flushHunk();
      lastKeepB = start + (edit.y ?? 0);
    } else if (edit.type === "ins") {
      if (curInsStart === -1) {
        curInsStart = edit.y!;
      }
      curInsEnd = edit.y!;
    } else if (edit.type === "del") {
      hasDel = true;
    }
  }
  flushHunk();

  return changes;
}

/**
 * Transforms computed LineChanges into Monaco Model Delta Decorations for the gutter.
 */
export function createGutterDecorations(
  changes: LineChange[],
  monacoInstance: typeof Monaco,
): Monaco.editor.IModelDeltaDecoration[] {
  const decorations: Monaco.editor.IModelDeltaDecoration[] = [];

  for (const change of changes) {
    let className = "gitpilot-gutter-modified";
    let overviewColor = "rgba(59, 130, 246, 0.85)";
    let tooltip = "Modified line";

    if (change.type === "added") {
      className = "gitpilot-gutter-added";
      overviewColor = "rgba(34, 197, 94, 0.85)";
      tooltip = "Added line";
    } else if (change.type === "deleted") {
      className = "gitpilot-gutter-deleted";
      overviewColor = "rgba(239, 68, 68, 0.85)";
      tooltip = "Deleted line(s)";
    }

    decorations.push({
      range: new monacoInstance.Range(
        change.startLine,
        1,
        change.endLine,
        1,
      ),
      options: {
        isWholeLine: true,
        linesDecorationsClassName: className,
        linesDecorationsTooltip: tooltip,
        overviewRuler: {
          color: overviewColor,
          position: monacoInstance.editor.OverviewRulerLane.Left,
        },
      },
    });
  }

  return decorations;
}
