import * as ipc from "@/lib/ipc";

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

  let activeLanes: (string | null)[] = [];
  const laneOutgoingColor = new Map<number, string>();
  const laneOutgoingDashed = new Map<number, boolean>();
  let globalMaxLane = 0;

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    const isUnpulled = Boolean(c.is_unpulled);
    const isUnpushed =
      c.is_unpushed !== undefined
        ? Boolean(c.is_unpushed)
        : !isUnpulled && remoteCommitIds.size > 0 && !pushedSet.has(c.id);
    const isHead =
      c.is_head !== undefined ? Boolean(c.is_head) : i === 0 && !isUnpulled;

    const incomingLanes = [...activeLanes];

    // 1. Find lane for current commit
    let laneIdx = incomingLanes.findIndex((id) => id === c.id);
    const wasInIncoming = laneIdx !== -1;

    if (laneIdx === -1) {
      laneIdx = incomingLanes.findIndex((id) => id === null);
      if (laneIdx === -1) {
        laneIdx = incomingLanes.length;
      }
      incomingLanes[laneIdx] = c.id;
    }

    const branchColor = GRAPH_COLORS[laneIdx % GRAPH_COLORS.length];
    const dotColor = isUnpulled
      ? UNPULLED_COLOR
      : isUnpushed
        ? UNPUSHED_COLOR
        : branchColor;

    // 2. Compute upper lines (connections from top edge of row to center dot)
    const upperLines: GraphConnection[] = [];
    if (wasInIncoming) {
      const incomingColor = laneOutgoingColor.get(laneIdx) ?? dotColor;
      const incomingDashed = laneOutgoingDashed.get(laneIdx) ?? isUnpulled;
      upperLines.push({
        fromLane: laneIdx,
        toLane: laneIdx,
        color: incomingColor,
        dashed: incomingDashed,
      });
    }

    // 3. Prepare outgoing lanes for parents
    const outgoingLanes = [...incomingLanes];
    outgoingLanes[laneIdx] = null; // commit itself ends at the dot
    laneOutgoingDashed.delete(laneIdx);

    const lowerLines: GraphConnection[] = [];
    const parentIds = c.parent_ids || [];

    if (parentIds.length > 0) {
      // First parent (main branch continuation)
      const p0 = parentIds[0];
      const existingLaneP0 = outgoingLanes.findIndex((id) => id === p0);
      const outColor = dotColor;

      if (existingLaneP0 !== -1) {
        lowerLines.push({
          fromLane: laneIdx,
          toLane: existingLaneP0,
          color: outColor,
          dashed: isUnpulled,
        });
        laneOutgoingColor.set(existingLaneP0, outColor);
        laneOutgoingDashed.set(
          existingLaneP0,
          Boolean(laneOutgoingDashed.get(existingLaneP0) && isUnpulled),
        );
      } else {
        outgoingLanes[laneIdx] = p0;
        lowerLines.push({
          fromLane: laneIdx,
          toLane: laneIdx,
          color: outColor,
          dashed: isUnpulled,
        });
        laneOutgoingColor.set(laneIdx, outColor);
        laneOutgoingDashed.set(laneIdx, isUnpulled);
      }

      // Merge parents (branch forks/merges)
      for (let pIdx = 1; pIdx < parentIds.length; pIdx++) {
        const pi = parentIds[pIdx];
        const existingLanePi = outgoingLanes.findIndex((id) => id === pi);
        if (existingLanePi !== -1) {
          const targetBranchColor = GRAPH_COLORS[existingLanePi % GRAPH_COLORS.length];
          lowerLines.push({
            fromLane: laneIdx,
            toLane: existingLanePi,
            color: targetBranchColor,
            dashed: isUnpulled,
          });
          laneOutgoingColor.set(existingLanePi, targetBranchColor);
        } else {
          let freeSlot = outgoingLanes.findIndex((id) => id === null);
          if (freeSlot === -1) {
            freeSlot = outgoingLanes.length;
          }
          outgoingLanes[freeSlot] = pi;
          const newColor = GRAPH_COLORS[freeSlot % GRAPH_COLORS.length];
          lowerLines.push({
            fromLane: laneIdx,
            toLane: freeSlot,
            color: newColor,
            dashed: isUnpulled,
          });
          laneOutgoingColor.set(freeSlot, newColor);
          laneOutgoingDashed.set(freeSlot, isUnpulled);
        }
      }
    }

    // 4. Compute passing straight lines for other active lanes
    const passingLanes: GraphPassingLane[] = [];
    const currentMax = Math.max(
      laneIdx,
      ...upperLines.map((l) => Math.max(l.fromLane, l.toLane)),
      ...lowerLines.map((l) => Math.max(l.fromLane, l.toLane)),
    );

    for (let l = 0; l < incomingLanes.length; l++) {
      if (
        l !== laneIdx &&
        incomingLanes[l] !== null &&
        outgoingLanes[l] === incomingLanes[l]
      ) {
        passingLanes.push({
          lane: l,
          color: laneOutgoingColor.get(l) ?? GRAPH_COLORS[l % GRAPH_COLORS.length],
          dashed: laneOutgoingDashed.get(l),
        });
      }
    }

    if (currentMax > globalMaxLane) {
      globalMaxLane = currentMax;
    }

    while (outgoingLanes.length > 0 && outgoingLanes[outgoingLanes.length - 1] === null) {
      outgoingLanes.pop();
    }
    activeLanes = outgoingLanes;

    result.set(c.id, {
      commitId: c.id,
      lane: laneIdx,
      color: dotColor,
      isHead,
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
