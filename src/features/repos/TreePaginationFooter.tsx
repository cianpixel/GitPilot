export function TreePaginationFooter({
  totalCount,
  displayedCount,
  depth,
  defaultLimit = 50,
  step = 100,
  onLoadMore,
  onLoadAll,
  onCollapse,
  t,
}: {
  totalCount: number;
  displayedCount: number;
  depth: number;
  defaultLimit?: number;
  step?: number;
  onLoadMore: () => void;
  onLoadAll: () => void;
  onCollapse: () => void;
  t: (key: string, fallback: string, opts?: Record<string, unknown>) => string;
}) {
  if (totalCount <= defaultLimit) return null;

  const hasMoreChildren = totalCount > displayedCount;
  const nextChunk = Math.min(step, totalCount - displayedCount);

  return (
    <div
      style={{ paddingLeft: `${(depth + 1) * 12 + 8}px` }}
      className="flex items-center gap-1.5 py-1 pr-2 text-xs select-none"
    >
      {hasMoreChildren && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onLoadMore();
          }}
          className="flex items-center gap-1 px-2 py-0.5 rounded bg-muted/70 hover:bg-accent text-primary text-[11px] font-medium border border-border/50 hover:border-primary/40 transition-colors cursor-pointer"
        >
          <span>+{nextChunk.toLocaleString()} more</span>
          <span className="text-[10px] text-muted-foreground font-mono">
            ({displayedCount.toLocaleString()}/{totalCount.toLocaleString()})
          </span>
        </button>
      )}

      {hasMoreChildren && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onLoadAll();
          }}
          className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
        >
          {t("editor.loadAllCount", "Load all ({{count}})", { count: totalCount })}
        </button>
      )}

      {(displayedCount > defaultLimit || !hasMoreChildren) && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onCollapse();
          }}
          className="px-1.5 py-0.5 rounded hover:bg-muted text-[10px] text-muted-foreground hover:text-foreground underline transition-colors cursor-pointer"
          title={t("editor.collapseCount", "Collapse to default")}
        >
          {t("editor.collapse", "Collapse")}
        </button>
      )}
    </div>
  );
}
