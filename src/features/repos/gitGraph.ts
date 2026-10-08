import * as ipc from "@/lib/ipc";

export const UNPUSHED_COLOR = "#14b8a6"; // IntelliJ Teal for unpushed local changes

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
}

export interface GraphPassingLane {
  lane: number;
  color: string;
}

export interface GraphRowData {
  commitId: string;
  lane: number;
  color: string;
  isHead: boolean;
  isUnpushed: boolean;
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
 * list of commits (from newest to oldest), with IntelliJ-style unpushed commit differentiation.
 */
export function computeCommitGraph(commits: ipc.CommitInfo[]): CommitGraphResult {
  const result = new Map<string, GraphRowData>();
  if (commits.length === 0) return { graphMap: result, totalMaxLanes: 0 };

  // 1. Identify pushed commits by finding remote tracking refs and tracing their ancestors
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
  let globalMaxLane = 0;

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    const isUnpushed = remoteCommitIds.size > 0 ? !pushedSet.has(c.id) : false;
    const isHead = i === 0;

    const incomingLanes = [...activeLanes];

    // 1. Find lane for current commit
    let laneIdx = incomingLanes.findIndex((id) => id === c.id);
    const wasInIncoming = laneIdx !== -1;

    if (laneIdx === -1) {
      // Find first empty slot or append
      laneIdx = incomingLanes.findIndex((id) => id === null);
      if (laneIdx === -1) {
        laneIdx = incomingLanes.length;
      }
      incomingLanes[laneIdx] = c.id;
    }

    const branchColor = GRAPH_COLORS[laneIdx % GRAPH_COLORS.length];
    const dotColor = isUnpushed ? UNPUSHED_COLOR : branchColor;

    // 2. Compute upper lines (connections from top edge of row to center dot)
    const upperLines: GraphConnection[] = [];
    if (wasInIncoming) {
      const incomingColor = laneOutgoingColor.get(laneIdx) ?? dotColor;
      upperLines.push({
        fromLane: laneIdx,
        toLane: laneIdx,
        color: incomingColor,
      });
    }

    // 3. Prepare outgoing lanes for parents
    const outgoingLanes = [...incomingLanes];
    outgoingLanes[laneIdx] = null; // commit itself ends at the dot

    const lowerLines: GraphConnection[] = [];
    const parentIds = c.parent_ids || [];

    if (parentIds.length > 0) {
      // First parent (main branch continuation)
      const p0 = parentIds[0];
      const existingLaneP0 = outgoingLanes.findIndex((id) => id === p0);
      const outColor = isUnpushed ? UNPUSHED_COLOR : branchColor;

      if (existingLaneP0 !== -1) {
        lowerLines.push({
          fromLane: laneIdx,
          toLane: existingLaneP0,
          color: outColor,
        });
        laneOutgoingColor.set(existingLaneP0, outColor);
      } else {
        outgoingLanes[laneIdx] = p0;
        lowerLines.push({
          fromLane: laneIdx,
          toLane: laneIdx,
          color: outColor,
        });
        laneOutgoingColor.set(laneIdx, outColor);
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
          });
          laneOutgoingColor.set(freeSlot, newColor);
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
        });
      }
    }

    if (currentMax > globalMaxLane) {
      globalMaxLane = currentMax;
    }

    // Trim trailing nulls from activeLanes for next row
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
      upperLines,
      lowerLines,
      passingLanes,
      maxLane: currentMax,
    });
  }

  return { graphMap: result, totalMaxLanes: globalMaxLane };
}
