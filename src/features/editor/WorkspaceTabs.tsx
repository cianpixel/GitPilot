import { useLayoutEffect, useRef, useState } from "react";
import { FolderTree, GitBranch, Search, Server } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { WorkspaceViewMode } from "./store";
import { cn } from "@/lib/utils";

interface Props {
  viewMode: WorkspaceViewMode;
  onChange: (mode: WorkspaceViewMode) => void;
}

const tabs = [
  { mode: "changes", icon: GitBranch, label: "Changes", color: "text-primary" },
  {
    mode: "explorer",
    icon: FolderTree,
    label: "Explorer",
    color: "text-amber-500",
  },
  { mode: "search", icon: Search, label: "Search", color: "text-sky-500" },
  { mode: "sftp", icon: Server, label: "SFTP", color: "text-emerald-500" },
] as const;

export function WorkspaceTabs({ viewMode, onChange }: Props) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const measure = measureRef.current;
    if (!container || !measure) return;

    const update = () => {
      const style = getComputedStyle(container);
      const available =
        container.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      setCompact(measure.offsetWidth > available);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(measure);
    return () => observer.disconnect();
  }, [viewMode, t]);

  function renderTabs(iconOnly: boolean, measuring = false) {
    return (
      <div className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border/40 bg-muted/40 p-0.5">
        {tabs.map(({ mode, icon: Icon, label, color }) => (
          <button
            key={mode}
            type="button"
            onClick={() => onChange(mode)}
            title={t(`workspace.${mode}`, label)}
            aria-label={t(`workspace.${mode}`, label)}
            aria-pressed={viewMode === mode}
            tabIndex={measuring ? -1 : undefined}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded px-2.5 py-0.5 text-xs font-medium transition-colors",
              viewMode === mode
                ? "bg-background font-semibold text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className={cn("size-3 shrink-0", color)} />
            {!iconOnly && <span>{t(`workspace.${mode}`, label)}</span>}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="relative flex h-8 min-w-0 shrink-0 select-none items-center overflow-x-auto border-b bg-card/60 px-2 scrollbar-thin"
    >
      {renderTabs(compact)}
      {/* Measure full labels independently so switching modes cannot cause resize oscillation. */}
      <div
        aria-hidden="true"
        inert
        className="pointer-events-none invisible absolute left-0 top-0 size-0 overflow-hidden"
      >
        <div ref={measureRef} className="w-max">
          {renderTabs(false, true)}
        </div>
      </div>
    </div>
  );
}
