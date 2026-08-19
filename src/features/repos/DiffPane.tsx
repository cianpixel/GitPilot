import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ChevronRight, Loader2, Plus, Minus, Info } from "lucide-react";
import * as ipc from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { useTranslation } from "react-i18next";

interface Props {
    repoPath: string;
  refreshKey: number;
  /** Diff target — defaults to "working_tree_vs_head" (full diff). */
  target?: ipc.DiffTarget;
  /** When set, only this file's diff block is rendered. Useful when the
   *  user clicks a file row in ChangesPane to drill in. Pass null/undefined
   *  to render the full repo diff. */
  focusPath?: string | null;
  isRepoReady?: boolean;
}

export function DiffPane({
  repoPath,
  refreshKey,
  target = "working_tree_vs_head",
  focusPath,
  isRepoReady = false,
}: Props) {
  const [diff, setDiff] = useState<ipc.FileDiff[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const { t } = useTranslation();

  // When focused on a single file we need a diff target that contains
  // *all* changes (staged + unstaged + untracked) so the file is always
  // present, regardless of whether the user has staged it yet.
  const effectiveTarget: ipc.DiffTarget = focusPath
    ? "working_tree_vs_head"
    : target;

  useEffect(() => {
    if (!repoPath || !isRepoReady) {
      setDiff(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    ipc.repos
      .diff(repoPath, effectiveTarget)
      .then((d) => !cancelled && setDiff(d))
      .catch((e) => !cancelled && notify.error(notify.humanize(notify.fromError(e))))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [repoPath, refreshKey, effectiveTarget, isRepoReady]);

  async function stage(file: ipc.FileDiff) {
    if (!repoPath) return;
    const path = file.old_path ?? file.path;
    setBusyPath(file.path);
    try {
      await ipc.repos.stage(repoPath, [path]);
      notify.success(`+ ${path}`);
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusyPath(null);
    }
  }

  async function unstage(file: ipc.FileDiff) {
    if (!repoPath) return;
    const path = file.path;
    setBusyPath(file.path);
    try {
      await ipc.repos.unstage(repoPath, [path]);
      notify.success(`- ${path}`);
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusyPath(null);
    }
  }

  const filtered: ipc.FileDiff[] = focusPath
    ? (diff ?? []).filter((f) => {
        const focus = focusPath.replace(/\\/g, "/");
        const newPath = f.path.replace(/\\/g, "/");
        const oldPath = (f.old_path ?? "").replace(/\\/g, "/");
        return newPath === focus || oldPath === focus;
      })
    : (diff ?? []);

  if (loading && (!diff || diff.length === 0)) {
    return <DiffSkeleton />;
  }
  if (!diff || diff.length === 0) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {t("diff.noDiff")}
      </div>
    );
  }

  // Focus requested but no matching file in the current diff.
  // Either the file is fully committed (no longer in target diff), or the
  // path doesn't exist. Tell the user instead of showing an empty pane.
  if (focusPath && filtered.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
        <span className="text-center">
          {t(
            "diff.noFileDiff",
            "No diff for this file in the current target.",
          )}
        </span>
        <span className="font-mono text-xs">{focusPath}</span>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto scrollbar-thin">
      {filtered.map((file) => (
        <FileBlock
          key={`${file.old_path ?? file.path}-${file.status}`}
          file={file}
          busy={busyPath === file.path}
          onStage={() => stage(file)}
          onUnstage={() => unstage(file)}
        />
      ))}
    </div>
  );
}

function FileBlock({
  file,
  busy,
  onStage,
  onUnstage,
}: {
  file: ipc.FileDiff;
  busy: boolean;
  onStage: () => void;
  onUnstage: () => void;
}) {
  const [open, setOpen] = useState(true);
  const { t } = useTranslation();
  const statusColor = {
    added: "text-emerald-600 dark:text-emerald-400",
    deleted: "text-red-500",
    modified: "text-amber-500",
    renamed: "text-sky-500",
    copied: "text-sky-500",
    untracked: "text-violet-500",
  }[file.status];

  const isStaged =
    file.status !== "untracked" && file.status !== "modified";

  return (
    <div className="border-b">
      <div className="group flex items-center gap-2 px-4 py-2 font-mono text-xs hover:bg-accent">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex flex-1 items-center gap-2 text-left"
        >
          <ChevronRight
            className={cn(
              "size-3 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
          />
          <span className={cn("font-semibold uppercase", statusColor)}>
            {file.status}
          </span>
          <span className="truncate text-foreground/90">{file.path}</span>
          {file.old_path && (
            <span className="truncate text-muted-foreground">
              ← {file.old_path}
            </span>
          )}
        </button>
        <button
          onClick={isStaged ? onUnstage : onStage}
          disabled={busy}
          className="rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground group-hover:opacity-100"
          title={isStaged ? "Unstage file" : "Stage file"}
          aria-label={isStaged ? "Unstage file" : "Stage file"}
        >
          {busy ? (
            <Loader2 className="size-3 animate-spin" />
          ) : isStaged ? (
            <Minus className="size-3" />
          ) : (
            <Plus className="size-3" />
          )}
        </button>
      </div>
      {open && (
        file.hunks.length === 0 ? (
          file.status === "modified" || file.status === "renamed" || file.status === "copied" ? (
            <div className="flex flex-col gap-1 p-4 bg-muted/20 text-xs font-mono">
              <div className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-medium">
                <Info className="size-3.5 shrink-0" />
                <span>
                  {t(
                    "diff.lineEndingsOnly",
                    "Only line endings (CRLF / LF) or file attributes differ",
                  )}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground leading-relaxed pl-5">
                {t(
                  "diff.lineEndingsDesc",
                  "The text content is identical to the repository version, but uses different line endings (CRLF vs LF) or file permissions.",
                )}
              </p>
            </div>
          ) : file.status === "deleted" ? (
            <div className="px-4 py-2.5 font-mono text-xs italic text-muted-foreground bg-muted/20">
              {t("diff.emptyDeleted", "Empty file deleted")}
            </div>
          ) : (
            <div className="px-4 py-2.5 font-mono text-xs italic text-muted-foreground bg-muted/20">
              {t("diff.emptyFile", "Empty file (0 bytes)")}
            </div>
          )
        ) : (
          <motion.pre
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="overflow-x-auto bg-muted/30 px-4 py-2 font-mono text-xs leading-relaxed"
          >
            {file.hunks.flatMap((h) =>
              h.lines.map((l, i) => (
                <div
                  key={`${h.old_start}-${i}`}
                  className={cn(
                    "flex",
                    l.kind === "add" &&
                      "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                    l.kind === "delete" &&
                      "bg-red-500/10 text-red-700 dark:text-red-300",
                  )}
                >
                  <span className="mr-2 inline-block w-10 select-none text-right text-muted-foreground">
                    {l.old_lineno ?? ""}
                  </span>
                  <span className="mr-2 inline-block w-10 select-none text-right text-muted-foreground">
                    {l.new_lineno ?? ""}
                  </span>
                  <span className="flex-1 whitespace-pre">
                    {l.kind === "add" ? "+" : l.kind === "delete" ? "-" : " "}
                    {l.content}
                  </span>
                </div>
              )),
            )}
          </motion.pre>
        )
      )}
    </div>
  );
}

function DiffSkeleton() {
  return (
    <div className="h-full overflow-y-auto p-2 scrollbar-thin">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="border-b p-4">
          <div className="mb-2 h-3 w-40 animate-pulse rounded bg-muted" />
          <div className="space-y-1.5">
            {Array.from({ length: 6 }).map((__, j) => (
              <div
                key={j}
                className="h-2.5 animate-pulse rounded bg-muted"
                style={{ width: `${40 + ((j * 17) % 55)}%` }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
