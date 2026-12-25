import { useEffect, useRef } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { X, Check, FileText } from "lucide-react";
import { useTranslation } from "react-i18next";
import { monaco } from "@/lib/monaco";
import { setDiffEditorModel } from "@/lib/diffModels";
import { detectLanguage } from "@/features/editor/store";
import { useSearchStore } from "./store";
import { useIsDark } from "@/app/theme";

interface Props {
  repoPath: string;
}

export function PreviewDiffModal({ repoPath }: Props) {
  const { t } = useTranslation();
  const isDark = useIsDark();
  const previewDiff = useSearchStore((s) => s.previewDiff);
  const closePreview = useSearchStore((s) => s.closePreview);
  const executeReplaceFile = useSearchStore((s) => s.executeReplaceFile);
  const isReplacing = useSearchStore((s) => s.isReplacing);

  const containerRef = useRef<HTMLDivElement>(null);
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null);
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null);

  useEffect(() => {
    if (!previewDiff || !containerRef.current) return;

    if (!diffEditorRef.current) {
      diffEditorRef.current = monaco.editor.createDiffEditor(containerRef.current, {
        automaticLayout: true,
        readOnly: true,
        renderSideBySide: true,
        fontSize: 12,
        fontFamily: "JetBrains Mono, Fira Code, Menlo, Monaco, Consolas, monospace",
        scrollBeyondLastLine: false,
        theme: isDark ? "vs-dark" : "vs",
        minimap: { enabled: false },
      });
    }

    const lang = detectLanguage(previewDiff.path);
    const originalUri = monaco.Uri.parse(`preview://original/${previewDiff.path}`);
    const modifiedUri = monaco.Uri.parse(`preview://modified/${previewDiff.path}`);

    setDiffEditorModel(diffEditorRef.current, null);
    if (originalModelRef.current) originalModelRef.current.dispose();
    if (modifiedModelRef.current) modifiedModelRef.current.dispose();

    originalModelRef.current = monaco.editor.createModel(
      previewDiff.original_content,
      lang,
      originalUri,
    );
    modifiedModelRef.current = monaco.editor.createModel(
      previewDiff.modified_content,
      lang,
      modifiedUri,
    );

    setDiffEditorModel(diffEditorRef.current, {
      original: originalModelRef.current,
      modified: modifiedModelRef.current,
    });

    return () => {
      if (diffEditorRef.current) setDiffEditorModel(diffEditorRef.current, null);
      if (originalModelRef.current) {
        originalModelRef.current.dispose();
        originalModelRef.current = null;
      }
      if (modifiedModelRef.current) {
        modifiedModelRef.current.dispose();
        modifiedModelRef.current = null;
      }
    };
  }, [previewDiff, isDark]);

  useEffect(() => {
    return () => {
      if (diffEditorRef.current) {
        setDiffEditorModel(diffEditorRef.current, null);
        diffEditorRef.current.dispose();
        diffEditorRef.current = null;
      }
    };
  }, []);

  if (!previewDiff) return null;

  const handleApply = async () => {
    if (!previewDiff) return;
    const success = await executeReplaceFile(repoPath, previewDiff.path);
    if (success) {
      closePreview();
    }
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        {/* Backdrop */}
        <motion.div
          className="absolute inset-0 bg-background/80 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={closePreview}
        />

        {/* Modal Window */}
        <motion.div
          className="relative flex flex-col h-[85vh] w-[90vw] max-w-6xl rounded-xl border bg-card shadow-2xl overflow-hidden"
          initial={{ scale: 0.95, opacity: 0, y: 15 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 15 }}
          transition={{ duration: 0.2 }}
        >
          {/* Header */}
          <header className="flex h-12 shrink-0 items-center justify-between border-b px-4 bg-muted/30">
            <div className="flex items-center gap-2 min-w-0">
              <FileText className="size-4 text-primary shrink-0" />
              <span className="font-semibold text-sm truncate">{previewDiff.path}</span>
              <span className="rounded-full bg-primary/10 text-primary text-xs px-2 py-0.5 font-medium shrink-0">
                {t("search.occurrencesCount", {
                  count: previewDiff.replacement_count,
                  defaultValue: `${previewDiff.replacement_count} replacement(s)`,
                })}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleApply}
                disabled={isReplacing || previewDiff.replacement_count === 0}
                className="flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 transition-colors cursor-pointer"
              >
                <Check className="size-3.5" />
                <span>{t("search.applyReplace", "Apply Replace")}</span>
              </button>
              <button
                onClick={closePreview}
                className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors cursor-pointer"
                title={t("common.close", "Close")}
              >
                <X className="size-4" />
              </button>
            </div>
          </header>

          {/* Monaco Diff Editor Container */}
          <div className="flex-1 min-h-0 min-w-0 w-full" ref={containerRef} />
        </motion.div>
      </div>
    </AnimatePresence>
  );
}
