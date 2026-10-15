import { useMemo } from "react";
import { ExternalLink, FileCode, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSearchStore } from "./store";
import { useEditorStore } from "@/features/editor/store";
import { getFileName } from "@/lib/utils";

interface Props {
  onOpenInEditor?: (filePath: string, lineNumber: number, column?: number) => void;
}

export function LiveCodePreview({ onOpenInEditor }: Props) {
  const { t } = useTranslation();
  const selectedMatch = useSearchStore((s) => s.selectedMatch);
  const previewFileContent = useSearchStore((s) => s.previewFileContent);
  const loading = useSearchStore((s) => s.loadingPreviewContent);
  const openFile = useEditorStore((s) => s.openFile);
  const revealLocation = useEditorStore((s) => s.revealLocation);

  const contextLines = useMemo(() => {
    if (!selectedMatch || !previewFileContent) return null;
    const lines = previewFileContent.content.split("\n");
    const targetLineIdx = selectedMatch.match.line_number - 1;

    const startIdx = Math.max(0, targetLineIdx - 5);
    const endIdx = Math.min(lines.length - 1, targetLineIdx + 5);

    const slice = [];
    for (let i = startIdx; i <= endIdx; i++) {
      slice.push({
        lineNumber: i + 1,
        content: lines[i] ?? "",
        isMatchLine: i === targetLineIdx,
      });
    }
    return slice;
  }, [selectedMatch, previewFileContent]);

  if (!selectedMatch) {
    return (
      <div className="flex h-36 items-center justify-center border-t bg-muted/10 text-xs text-muted-foreground">
        <span>{t("search.selectToPreview", "Select a result to preview code context")}</span>
      </div>
    );
  }

  const fileName = getFileName(selectedMatch.filePath);

  const handleOpen = () => {
    openFile(selectedMatch.filePath);
    revealLocation(
      selectedMatch.filePath,
      selectedMatch.match.line_number,
      selectedMatch.match.match_start + 1,
    );
    onOpenInEditor?.(
      selectedMatch.filePath,
      selectedMatch.match.line_number,
      selectedMatch.match.match_start + 1,
    );
  };

  const renderLineContent = (lineStr: string, isMatchLine: boolean) => {
    if (!isMatchLine) {
      return <span>{lineStr}</span>;
    }

    const start = selectedMatch.match.match_start;
    const end = selectedMatch.match.match_end;

    if (start >= lineStr.length || end > lineStr.length || start > end) {
      return <span>{lineStr}</span>;
    }

    const before = lineStr.slice(0, start);
    const matched = lineStr.slice(start, end);
    const after = lineStr.slice(end);

    return (
      <>
        <span>{before}</span>
        <mark className="bg-amber-400 text-amber-950 dark:bg-amber-400 dark:text-amber-950 rounded px-1 py-0.5 font-semibold shadow-xs">
          {matched}
        </mark>
        <span>{after}</span>
      </>
    );
  };

  return (
    <div className="flex flex-col border-t bg-card/60 shrink-0 h-44 overflow-hidden select-text">
      {/* IntelliJ Context Header */}
      <header className="flex h-7 shrink-0 items-center justify-between border-b px-2.5 bg-muted/30 select-none">
        <div className="flex items-center gap-1.5 min-w-0 text-xs">
          <FileCode className="size-3.5 text-primary shrink-0" />
          <span className="font-semibold text-foreground truncate">{fileName}</span>
          <span className="text-[11px] text-muted-foreground truncate opacity-70">
            :{selectedMatch.match.line_number}
          </span>
        </div>

        <button
          onClick={handleOpen}
          className="flex items-center gap-1 text-[11px] font-medium text-primary hover:underline cursor-pointer select-none"
        >
          <span>{t("search.openInEditor", "Open in Editor")}</span>
          <ExternalLink className="size-3" />
        </button>
      </header>

      {/* Code snippet lines */}
      <div className="flex-1 min-h-0 overflow-y-auto font-mono text-[11px] leading-relaxed p-1">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="size-4 animate-spin text-primary" />
            <span className="text-xs">{t("search.loadingPreview", "Loading context…")}</span>
          </div>
        ) : (
          contextLines?.map((item) => (
            <div
              key={item.lineNumber}
              onDoubleClick={handleOpen}
              className={`flex items-start px-2 py-0.5 rounded transition-colors ${
                item.isMatchLine
                  ? "bg-amber-500/15 border-l-2 border-amber-500 text-foreground font-medium"
                  : "text-muted-foreground hover:bg-muted/40"
              }`}
            >
              <span className="w-9 shrink-0 select-none text-right pr-3 opacity-50 font-mono text-[10px]">
                {item.lineNumber}
              </span>
              <pre className="flex-1 overflow-x-auto whitespace-pre font-mono">
                {renderLineContent(item.content, item.isMatchLine)}
              </pre>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
