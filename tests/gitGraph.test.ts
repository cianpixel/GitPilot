import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { CommitInfo } from "../src/lib/ipc.ts";
import { computeCommitGraph, GRAPH_COLORS } from "../src/features/repos/gitGraph.ts";

function commit(id: string, parents: string[], overrides: Partial<CommitInfo> = {}): CommitInfo {
  return {
    id,
    short_id: id,
    parent_ids: parents,
    summary: id,
    author_name: "Example",
    author_email: "example@example.com",
    timestamp: 0,
    refs: [],
    is_unpushed: false,
    ...overrides,
  };
}

test("a side branch joining main keeps the main lane's color", () => {
  const { graphMap } = computeCommitGraph([
    commit("merge", ["main", "side"]),
    commit("main", ["base"]),
    commit("side", ["base"]),
    commit("base", ["root"]),
    commit("root", []),
  ]);
  const side = graphMap.get("side")!;
  const base = graphMap.get("base")!;

  assert.equal(graphMap.get("merge")!.isMerge, true);
  assert.equal(base.isMerge, false);
  assert.equal(side.color, GRAPH_COLORS[1]);
  assert.equal(side.lowerLines[0].color, GRAPH_COLORS[1]);
  assert.equal(side.lowerLines[0].toLane, 1);
  assert.equal(side.passingLanes[0].color, GRAPH_COLORS[0]);
  assert.equal(base.upperLines[0].color, GRAPH_COLORS[0]);
  assert.deepEqual(base.upperLines.map((line) => [line.fromLane, line.toLane, line.color]), [
    [0, 0, GRAPH_COLORS[0]],
    [1, 0, GRAPH_COLORS[1]],
  ]);
  assert.equal(base.color, GRAPH_COLORS[0]);
});

test("a merge into an occupied lane preserves its branch color", () => {
  const { graphMap } = computeCommitGraph([
    commit("local", ["base"], { is_unpushed: true }),
    commit("merge", ["other", "base"]),
    commit("other", []),
    commit("base", []),
  ]);
  const merge = graphMap.get("merge")!;

  assert.deepEqual(merge.lowerLines.map((line) => line.toLane), [1, 2]);
  assert.equal(merge.passingLanes.find((line) => line.lane === 0)?.color, GRAPH_COLORS[0]);
  assert.equal(graphMap.get("base")!.upperLines[0].color, GRAPH_COLORS[0]);
  assert.deepEqual(graphMap.get("base")!.upperLines.map((line) => line.fromLane), [0, 2]);
});

test("sync status changes line style without replacing branch colors", () => {
  const commits = [
    commit("remote-merge", ["remote-main", "remote-side"]),
    commit("remote-main", ["local"]),
    commit("remote-side", ["local"]),
    commit("local", ["root"]),
    commit("root", []),
  ];
  const baseline = computeCommitGraph(commits).graphMap;
  const incoming = computeCommitGraph(commits.map((item, index) => ({
    ...item,
    is_unpulled: index < 3,
    is_unpushed: index === 3,
    is_head: index === 3,
  }))).graphMap;

  for (const item of commits) {
    const before = baseline.get(item.id)!;
    const after = incoming.get(item.id)!;
    assert.equal(after.color, before.color);
    assert.deepEqual(after.upperLines.map((line) => line.color), before.upperLines.map((line) => line.color));
    assert.deepEqual(after.lowerLines.map((line) => line.color), before.lowerLines.map((line) => line.color));
    assert.deepEqual(after.passingLanes.map((line) => line.color), before.passingLanes.map((line) => line.color));
    assert.ok(after.lowerLines.every((line) => line.dashed === after.isUnpulled));
  }
  const local = incoming.get("local")!;
  assert.ok(local.upperLines.every((line) => line.dashed));
  assert.ok(local.lowerLines.every((line) => !line.dashed));
  assert.equal(local.isHead, true);
  assert.equal(local.isUnpushed, true);
  assert.equal(incoming.get("remote-side")!.color, GRAPH_COLORS[1]);
});

function assertParentConnections(commits: CommitInfo[]) {
  const { graphMap, totalMaxLanes } = computeCommitGraph(commits);
  for (let rowIndex = 0; rowIndex < commits.length; rowIndex++) {
    const current = commits[rowIndex];
    const row = graphMap.get(current.id)!;
    assert.ok(row.maxLane <= totalMaxLanes);
    assert.ok(row.upperLines.every((line) => line.toLane === row.lane));
    assert.ok(row.passingLanes.every((line) => line.lane !== row.lane));
    assert.equal(row.lowerLines.length, new Set(current.parent_ids).size);
    row.lowerLines.forEach((edge, parentIndex) => {
      assert.equal(edge.fromLane, row.lane);
      const parentId = [...new Set(current.parent_ids)][parentIndex];
      const parentIndexInList = commits.findIndex((item) => item.id === parentId);
      const end = parentIndexInList === -1 ? commits.length : parentIndexInList + 1;
      for (let nextIndex = rowIndex + 1; nextIndex < end; nextIndex++) {
        const next = graphMap.get(commits[nextIndex].id)!;
        const arrival = next.upperLines.find((line) => line.fromLane === edge.toLane);
        if (commits[nextIndex].id === parentId) {
          assert.ok(arrival, `${current.id} must reach parent ${parentId}`);
          assert.equal(arrival.color, edge.color);
          assert.equal(arrival.dashed, edge.dashed);
          assert.equal(arrival.toLane, next.lane);
        } else {
          assert.equal(arrival, undefined, `${current.id} must not enter unrelated ${commits[nextIndex].id}`);
          const passing = next.passingLanes.find((line) => line.lane === edge.toLane);
          assert.ok(passing, `edge to ${parentId} must continue through ${commits[nextIndex].id}`);
          assert.equal(passing.color, edge.color);
          assert.equal(passing.dashed, edge.dashed);
        }
      }
    });
  }
}

test("edges meet their actual parent nodes across nested and octopus merges", () => {
  assertParentConnections([
    commit("head", ["main", "side", "third"]),
    commit("main", ["earlierMerge"]),
    commit("side", ["base"]),
    commit("third", ["base"]),
    commit("earlierMerge", ["olderMain", "olderSide"]),
    commit("olderMain", ["base"]),
    commit("olderSide", ["base"]),
    commit("base", ["root"]),
    commit("root", []),
  ]);
});

test("pending edges survive filtered or truncated history and preserve remote styles", () => {
  assertParentConnections([
    commit("remote", ["hidden", "base"], { is_unpulled: true }),
    commit("local", ["base"], { is_unpushed: true }),
    commit("base", ["outside-page"]),
  ]);
});

test("empty history and independent roots do not create spurious edges", () => {
  assert.equal(computeCommitGraph([]).graphMap.size, 0);
  assertParentConnections([commit("root-a", []), commit("root-b", [])]);
});
