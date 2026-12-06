import { useMemo, useState, type ReactNode } from "react";
import type { BranchSummary } from "@/lib/ipc";

interface Props {
  branches: BranchSummary[];
  search: string;
  remoteFirst?: boolean;
  rowHeight: number;
  maxHeight: number;
  renderHeader: (isLocal: boolean, count: number) => ReactNode;
  renderBranch: (branch: BranchSummary) => ReactNode;
  empty?: ReactNode;
}

type Row = { key: string } & (
  { branch: BranchSummary } | { isLocal: boolean; count: number }
);

/** Only mount the visible branches plus a small buffer, regardless of repo size. */
export function VirtualBranchList({
  branches,
  search,
  remoteFirst = false,
  rowHeight,
  maxHeight,
  renderHeader,
  renderBranch,
  empty,
}: Props) {
  const query = search.trim().toLowerCase();
  const rows = useMemo(() => {
    const local: BranchSummary[] = [];
    const remote: BranchSummary[] = [];
    for (const branch of branches) {
      if (!query || branch.name.toLowerCase().includes(query)) {
        (branch.is_local ? local : remote).push(branch);
      }
    }
    const result: Row[] = [];
    for (const group of remoteFirst ? [remote, local] : [local, remote]) {
      if (!group.length) continue;
      const isLocal = group[0].is_local;
      result.push({ key: `header-${isLocal}`, isLocal, count: group.length });
      for (const branch of group) {
        result.push({ key: `${isLocal}-${branch.name}`, branch });
      }
    }
    return result;
  }, [branches, query, remoteFirst]);

  // Remount only the scroll area on a new search, keeping the input focused.
  return (
    <BranchRows
      key={query}
      rows={rows}
      rowHeight={rowHeight}
      maxHeight={maxHeight}
      renderHeader={renderHeader}
      renderBranch={renderBranch}
      empty={empty}
    />
  );
}

function BranchRows({
  rows,
  rowHeight,
  maxHeight,
  renderHeader,
  renderBranch,
  empty,
}: Omit<Props, "branches" | "search" | "remoteFirst"> & { rows: Row[] }) {
  const [scrollTop, setScrollTop] = useState(0);
  const height = Math.min(maxHeight, rows.length * rowHeight);
  const overscan = 4;
  const maxScroll = Math.max(0, rows.length * rowHeight - height);
  const start = Math.max(
    0,
    Math.floor(Math.min(scrollTop, maxScroll) / rowHeight) - overscan,
  );
  const end = Math.min(
    rows.length,
    start + Math.ceil(height / rowHeight) + overscan * 2,
  );

  if (!rows.length) return <>{empty}</>;

  return (
    <div
      className="overflow-y-auto scrollbar-thin"
      style={{ height, overflowAnchor: "none" }}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div style={{ height: rows.length * rowHeight, position: "relative" }}>
        {rows.slice(start, end).map((row, index) => (
          <div
            key={row.key}
            style={{
              position: "absolute",
              top: (start + index) * rowHeight,
              height: rowHeight,
              width: "100%",
            }}
          >
            {"branch" in row
              ? renderBranch(row.branch)
              : renderHeader(row.isLocal, row.count)}
          </div>
        ))}
      </div>
    </div>
  );
}
