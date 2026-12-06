import { memo, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch, Globe, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { BranchSummary } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { VirtualBranchList } from "./VirtualBranchList";

export interface HistoryBranchSelection {
  name: string;
  isLocal: boolean;
}

interface Props {
  branches: BranchSummary[];
  selectedBranch: HistoryBranchSelection | null;
  setSelectedBranch: (branch: HistoryBranchSelection | null) => void;
}

// Opening, searching and scrolling this picker must not re-render the commit list.
export const HistoryBranchPicker = memo(function HistoryBranchPicker({
  branches,
  selectedBranch,
  setSelectedBranch,
}: Props) {
  const { t } = useTranslation();
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [branchSearch, setBranchSearch] = useState("");
  const branchMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!branchMenuOpen) return;
    const onOutside = (event: MouseEvent) => {
      if (!branchMenuRef.current?.contains(event.target as Node))
        setBranchMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setBranchMenuOpen(false);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [branchMenuOpen]);

  return (
    <div ref={branchMenuRef} className="relative">
      <button
        type="button"
        aria-expanded={branchMenuOpen}
        onClick={() => setBranchMenuOpen((v) => !v)}
        className={cn(
          "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono transition-colors cursor-pointer",
          selectedBranch
            ? selectedBranch.isLocal
              ? "border-sky-500/40 bg-sky-500/15 text-sky-600 dark:text-sky-300 font-semibold"
              : "border-purple-500/40 bg-purple-500/15 text-purple-600 dark:text-purple-300 font-semibold"
            : "border-border/60 bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground",
        )}
        title={t(
          "history.pickBranchHint",
          "Filter history by a specific local or remote branch",
        )}
      >
        {selectedBranch && !selectedBranch.isLocal ? (
          <Globe className="size-3 shrink-0" />
        ) : (
          <GitBranch className="size-3 shrink-0" />
        )}
        <span className="max-w-[110px] truncate">
          {selectedBranch
            ? selectedBranch.name
            : t("history.branchFilterBtn", "Branch…")}
        </span>
        <ChevronDown className="size-2.5 opacity-70" />
      </button>

      {branchMenuOpen && (
        <div className="absolute right-0 top-full z-50 mt-1 w-64 rounded-md border border-border bg-popover p-1.5 shadow-xl text-xs">
          <div className="relative mb-1.5 flex items-center">
            <Search className="absolute left-2 size-3 text-muted-foreground" />
            <input
              value={branchSearch}
              onChange={(e) => setBranchSearch(e.target.value)}
              placeholder={t(
                "history.searchBranchesPlaceholder",
                "Search local / origin/... branch",
              )}
              className="w-full rounded border border-border/60 bg-background pl-6 pr-6 py-1 text-[11px] outline-none ring-primary/40 focus:ring-1"
              autoFocus
            />
            {branchSearch && (
              <button
                type="button"
                onClick={() => setBranchSearch("")}
                className="absolute right-1.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>

          {selectedBranch && (
            <button
              type="button"
              onClick={() => {
                setSelectedBranch(null);
                setBranchMenuOpen(false);
              }}
              className="mb-1 flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-amber-600 dark:text-amber-400 hover:bg-accent cursor-pointer"
            >
              <X className="size-3 shrink-0" />
              <span>
                {t("history.clearBranchFilter", "Clear branch filter")}
              </span>
            </button>
          )}

          <VirtualBranchList
            branches={branches}
            search={branchSearch}
            remoteFirst
            rowHeight={26}
            maxHeight={240}
            renderHeader={(isLocal) => (
              <div
                className={cn(
                  "flex h-full items-center gap-1 px-2 text-[10px] font-semibold uppercase tracking-wider",
                  isLocal
                    ? "text-sky-600 dark:text-sky-400"
                    : "text-purple-600 dark:text-purple-400",
                )}
              >
                {isLocal ? (
                  <GitBranch className="size-2.5" />
                ) : (
                  <Globe className="size-2.5" />
                )}
                <span>{isLocal ? "Local Branches" : "Remote Branches"}</span>
              </div>
            )}
            renderBranch={(b) => {
              const isSelected =
                selectedBranch?.name === b.name &&
                selectedBranch.isLocal === b.is_local;
              return (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedBranch({ name: b.name, isLocal: b.is_local });
                    setBranchMenuOpen(false);
                  }}
                  className={cn(
                    "flex h-full w-full items-center justify-between gap-2 rounded px-2 text-left font-mono text-[11px] transition-colors hover:bg-accent cursor-pointer",
                    isSelected &&
                      (b.is_local
                        ? "bg-sky-500/15 font-semibold text-sky-600 dark:text-sky-300"
                        : "bg-purple-500/15 font-semibold text-purple-600 dark:text-purple-300"),
                  )}
                >
                  <span className="truncate">
                    {b.name}
                    {b.is_current ? " (HEAD)" : ""}
                  </span>
                  {isSelected && <Check className="size-3 shrink-0" />}
                </button>
              );
            }}
            empty={
              <div className="py-5 text-center text-xs text-muted-foreground">
                {t("branch.noBranchesFound", "No branches found")}
              </div>
            }
          />
        </div>
      )}
    </div>
  );
});
