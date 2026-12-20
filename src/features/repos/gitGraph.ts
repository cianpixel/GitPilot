import type * as ipc from "@/lib/ipc";

export const UNPUSHED_COLOR = "#14b8a6"; // IntelliJ Teal for unpushed local changes
export const UNPULLED_COLOR = "#f59e0b"; // Amber for incoming remote changes not yet pulled

export const GRAPH_COLORS = [
  "#8b5cf6", // Purple / Violet (IntelliJ primary branch color)
  "#3b82f6", // Blue
  "#ec4899", // Pink
  "#f59e0b", // Amber
  "#10b981", // Emerald
  "#06b6d4", // Cyan
  "#f97316", // Orange
  "#6366f1", // Indigo
  "#ef4444", // Red
  "#d946ef", // Fuchsia
];

export interface GraphConnection {
  fromLane: number;
  toLane: number;
  color: string;
  dashed?: boolean;
}

export interface GraphPassingLane {
  lane: number;
  color: string;
  dashed?: boolean;
}

export interface GraphRowData {
  commitId: string;
  lane: number;
  color: string;
  isHead: boolean;
  isMerge: boolean;
  isUnpushed: boolean;
  isUnpulled: boolean;
  upperLines: GraphConnection[];
  lowerLines: GraphConnection[];
  passingLanes: GraphPassingLane[];
  maxLane: number;
}

export interface CommitGraphResult {
  graphMap: Map<string, GraphRowData>;
  totalMaxLanes: number;
}

/**
 * Computes topological lane assignments and connection paths for a chronological
 * list of commits (from newest to oldest), with IntelliJ-style differentiation
 * for local HEAD, unpushed local commits, and unpulled remote commits.
 */
export function computeCommitGraph(commits: ipc.CommitInfo[]): CommitGraphResult {
  const result = new Map<string, GraphRowData>();
  if (commits.length === 0) return { graphMap: result, totalMaxLanes: 0 };

  const remoteCommitIds = new Set<string>();
  const commitMap = new Map<string, ipc.CommitInfo>();
  for (const c of commits) {
    commitMap.set(c.id, c);
    if (
      c.refs?.some(
        (r) =>
          r.startsWith("origin/") ||
          r.startsWith("upstream/") ||
          r.startsWith("remotes/"),
      )
    ) {
      remoteCommitIds.add(c.id);
    }
  }

  const pushedSet = new Set<string>();
  if (remoteCommitIds.size > 0) {
    const queue = Array.from(remoteCommitIds);
    let qHead = 0;
    while (qHead < queue.length) {
      const id = queue[qHead++];
      if (pushedSet.has(id)) continue;
      pushedSet.add(id);
      const c = commitMap.get(id);
      if (c?.parent_ids) {
        for (const pid of c.parent_ids) {
          if (!pushedSet.has(pid)) queue.push(pid);
        }
      }
    }
  }

  // Each edge keeps a separate lane until it reaches its parent commit.
  // Multiple lanes may wait for the same parent; they meet only at its node.
  interface PendingLane {
    commitId: string;
    color: string;
    dashed: boolean;
  }
  let activeLanes: (PendingLane | null)[] = [];
  let globalMaxLane = 0;

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    const isUnpulled = Boolean(c.is_unpulled);
    const isUnpushed = c.is_unpushed !== undefined
      ? Boolean(c.is_unpushed)
      : !isUnpulled && remoteCommitIds.size > 0 && !pushedSet.has(c.id);
    const isHead = c.is_head !== undefined ? Boolean(c.is_head) : i === 0 && !isUnpulled;
    const incomingLanes = [...activeLanes];

    let laneIdx = incomingLanes.findIndex((lane) => lane?.commitId === c.id);
    if (laneIdx === -1) {
      laneIdx = incomingLanes.findIndex((lane) => lane === null);
      if (laneIdx === -1) laneIdx = incomingLanes.length;
    }

    const branchColor = GRAPH_COLORS[laneIdx % GRAPH_COLORS.length];
    const dotColor = isUnpulled ? UNPULLED_COLOR : isUnpushed ? UNPUSHED_COLOR : branchColor;
    const upperLines: GraphConnection[] = [];
    const passingLanes: GraphPassingLane[] = [];
    const outgoingLanes = [...incomingLanes];

    for (let lane = 0; lane < incomingLanes.length; lane++) {
      const pending = incomingLanes[lane];
      if (!pending) continue;
      if (pending.commitId === c.id) {
        upperLines.push({
          fromLane: lane,
          toLane: laneIdx,
          color: pending.color,
          dashed: pending.dashed,
        });
        outgoingLanes[lane] = null;
      } else {
        passingLanes.push({ lane, color: pending.color, dashed: pending.dashed });
      }
    }

    const lowerLines: GraphConnection[] = [];
    const parentIds = [...new Set(c.parent_ids ?? [])];
    for (let parentIndex = 0; parentIndex < parentIds.length; parentIndex++) {
      let parentLane = laneIdx;
      if (parentIndex > 0) {
        parentLane = outgoingLanes.findIndex((lane) => lane === null);
        if (parentLane === -1) parentLane = outgoingLanes.length;
      }
      const color = parentIndex === 0
        ? dotColor
        : GRAPH_COLORS[parentLane % GRAPH_COLORS.length];
      outgoingLanes[parentLane] = { commitId: parentIds[parentIndex], color, dashed: isUnpulled };
      lowerLines.push({ fromLane: laneIdx, toLane: parentLane, color, dashed: isUnpulled });
    }

    const currentMax = Math.max(
      laneIdx,
      ...upperLines.map((line) => Math.max(line.fromLane, line.toLane)),
      ...lowerLines.map((line) => Math.max(line.fromLane, line.toLane)),
      ...passingLanes.map((line) => line.lane),
    );
    globalMaxLane = Math.max(globalMaxLane, currentMax);
    while (outgoingLanes.length > 0 && outgoingLanes[outgoingLanes.length - 1] === null) {
      outgoingLanes.pop();
    }
    activeLanes = outgoingLanes;

    result.set(c.id, {
      commitId: c.id,
      lane: laneIdx,
      color: dotColor,
      isHead,
      isMerge: parentIds.length > 1,
      isUnpushed,
      isUnpulled,
      upperLines,
      lowerLines,
      passingLanes,
      maxLane: currentMax,
    });
  }

  return { graphMap: result, totalMaxLanes: globalMaxLane };
}
