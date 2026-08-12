import { useEffect, useState } from "react";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";

interface BranchState {
  name: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  unpushed: number;
  unpulled: number;
}

const EMPTY: BranchState = {
  name: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  unpushed: 0,
  unpulled: 0,
};

/**
 * Fetch the current branch name + ahead/behind counts for the active repo.
 * Re-fetches whenever `activeRepoId` or `refreshKey` changes.
 */
export function useBranch(
  activeRepoId: string | null,
  refreshKey = 0,
): BranchState {
  const [info, setInfo] = useState<BranchState>(EMPTY);

  useEffect(() => {
    if (!activeRepoId) {
      setInfo(EMPTY);
      return;
    }
    let cancelled = false;
    const repo = useRepoStore.getState().repos.find((r) => r.id === activeRepoId);
    if (!repo) {
      setInfo(EMPTY);
      return;
    }
    ipc.repos
      .branchInfo(repo.path)
      .then((b) => {
        if (cancelled) return;
        setInfo({
          name: b.name,
          upstream: b.upstream,
          ahead: b.ahead,
          behind: b.behind,
          unpushed: b.unpushed,
          unpulled: b.unpulled,
        });
      })
      .catch(() => {
        if (!cancelled) setInfo(EMPTY);
      });
    return () => {
      cancelled = true;
    };
  }, [activeRepoId, refreshKey]);

  return info;
}
