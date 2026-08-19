import * as ipc from "@/lib/ipc";

export const GRAPH_COLORS = [
  "#38bdf8", // Sky blue
  "#ec4899", // Pink
  "#a855f7", // Purple
  "#22c55e", // Green
  "#f59e0b", // Amber
  "#06b6d4", // Cyan
  "#6366f1", // Indigo
  "#ef4444", // Red
  "#14b8a6", // Teal
  "#f97316", // Orange
];

export interface GraphConnection {
  fromLane: number;
  toLane: number;
  colorIndex: number;
}

export interface GraphRowData {
  commitId: string;
  lane: number;
  colorIndex: number;
  upperLines: GraphConnection[];
  lowerLines: GraphConnection[];
  passingLanes: number[];
  maxLane: number;
}

/**
 * Computes topological lane assignments and connection paths for a chronological
 * list of commits (from newest to oldest).
 */
export function computeCommitGraph(commits: ipc.CommitInfo[]): Map<string, GraphRowData> {
  const result = new Map<string, GraphRowData>();
  let activeLanes: (string | null)[] = [];
  let globalMaxLane = 0;

  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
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

    const colorIndex = laneIdx % GRAPH_COLORS.length;

    // 2. Compute upper lines (connections from top edge of row to center dot)
    const upperLines: GraphConnection[] = [];
    if (wasInIncoming) {
      upperLines.push({
        fromLane: laneIdx,
        toLane: laneIdx,
        colorIndex,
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
      if (existingLaneP0 !== -1) {
        lowerLines.push({
          fromLane: laneIdx,
          toLane: existingLaneP0,
          colorIndex: existingLaneP0 % GRAPH_COLORS.length,
        });
      } else {
        outgoingLanes[laneIdx] = p0;
        lowerLines.push({
          fromLane: laneIdx,
          toLane: laneIdx,
          colorIndex,
        });
      }

      // Merge parents (branch forks/merges)
      for (let pIdx = 1; pIdx < parentIds.length; pIdx++) {
        const pi = parentIds[pIdx];
        const existingLanePi = outgoingLanes.findIndex((id) => id === pi);
        if (existingLanePi !== -1) {
          lowerLines.push({
            fromLane: laneIdx,
            toLane: existingLanePi,
            colorIndex: existingLanePi % GRAPH_COLORS.length,
          });
        } else {
          let freeSlot = outgoingLanes.findIndex((id) => id === null);
          if (freeSlot === -1) {
            freeSlot = outgoingLanes.length;
          }
          outgoingLanes[freeSlot] = pi;
          lowerLines.push({
            fromLane: laneIdx,
            toLane: freeSlot,
            colorIndex: freeSlot % GRAPH_COLORS.length,
          });
        }
      }
    }

    // 4. Compute passing straight lines for other active lanes
    const passingLanes: number[] = [];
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
        passingLanes.push(l);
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
      colorIndex,
      upperLines,
      lowerLines,
      passingLanes,
      maxLane: currentMax,
    });
  }

  return result;
}
