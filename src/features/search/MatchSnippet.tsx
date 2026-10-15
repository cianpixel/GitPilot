import type { SearchMatch } from "@/lib/ipc";
import { cn } from "@/lib/utils";

interface Props {
  match: SearchMatch;
  className?: string;
  maxLeadingChars?: number;
}

/**
 * Intelligent match line renderer inspired by JetBrains IntelliJ IDEA / VS Code:
 * 1. Trims large leading indentation so code isn't pushed off-screen.
 * 2. Uses smart context window: if match occurs deep into a long line, prepends ellipsis
 *    so the matched keyword is immediately visible.
 * 3. Highlights the matched query with a distinct, beautiful amber badge.
 */
export function MatchSnippet({ match, className, maxLeadingChars = 20 }: Props) {
  const line = match.line_content;
  const start = match.match_start;
  const end = match.match_end;

  if (start >= line.length || end > line.length || start > end) {
    return <span className={cn("font-mono text-xs text-foreground/80", className)}>{line.trim()}</span>;
  }

  // Calculate leading whitespace count
  const leadingWsMatch = line.match(/^[\t ]*/);
  const leadingWsLen = leadingWsMatch ? leadingWsMatch[0].length : 0;

  // Trim leading whitespace
  const trimmed = line.slice(leadingWsLen);
  let adjStart = Math.max(0, start - leadingWsLen);
  let adjEnd = Math.max(0, end - leadingWsLen);

  // If match keyword is still far to the right, truncate prefix with an ellipsis
  let prefix = "";
  let displayLine = trimmed;
  if (adjStart > maxLeadingChars) {
    const cutAmount = adjStart - maxLeadingChars;
    displayLine = trimmed.slice(cutAmount);
    adjStart -= cutAmount;
    adjEnd -= cutAmount;
    prefix = "…";
  }

  const before = displayLine.slice(0, adjStart);
  const matched = displayLine.slice(adjStart, adjEnd);
  const after = displayLine.slice(adjEnd);

  return (
    <span className={cn("font-mono text-xs whitespace-pre select-text inline-flex items-center min-w-0", className)}>
      {prefix && (
        <span className="text-muted-foreground/60 select-none mr-0.5 shrink-0 text-[10px]">
          {prefix}
        </span>
      )}
      <span className="text-foreground/85 truncate">{before}</span>
      <mark className="bg-amber-400/35 text-amber-950 dark:bg-amber-400/30 dark:text-amber-200 border border-amber-500/40 rounded px-1 py-0.5 font-semibold shrink-0 shadow-2xs">
        {matched}
      </mark>
      <span className="text-foreground/85 truncate">{after}</span>
    </span>
  );
}
