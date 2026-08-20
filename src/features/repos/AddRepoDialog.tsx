import { useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { FolderGit2, X } from "lucide-react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useRepoStore } from "@/features/repos/store";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  onClose: () => void;
  onAdded?: () => void;
}

export function AddRepoDialog({ open, onClose, onAdded }: Props) {
  const { t } = useTranslation();
  const addRepo = useRepoStore((s) => s.addRepo);
  const addRepos = useRepoStore((s) => s.addRepos);
  const [url, setUrl] = useState("");
  const [dest, setDest] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"local" | "clone">("local");

  async function pickFolder() {
    const picked = await openDialog({ directory: true, multiple: true });
    if (typeof picked === "string") {
      setDest(picked);
    } else if (Array.isArray(picked)) {
      const arr = (picked as string[]).filter(Boolean);
      if (arr.length === 1) {
        setDest(arr[0]!);
      } else if (arr.length > 1) {
        setDest(arr.join("; "));
      }
    }
  }

  async function addLocal() {
    const raw = dest.trim();
    if (!raw) {
      notify.warning(t("empty.destHint", "Pick a folder first"));
      return;
    }
    setBusy(true);
    try {
      const paths = raw.split(/[;\n]/).map((p) => p.trim()).filter(Boolean);
      if (paths.length > 1) {
        const added = await addRepos(paths);
        if (added.length > 0) {
          notify.success(
            t("toast.multipleReposAdded", `Added ${added.length} repositories`),
          );
        }
      } else if (paths.length === 1) {
        await addRepo(paths[0]!);
        notify.success(t("toast.repoAdded", "Repository added"));
      }
      onAdded?.();
      onClose();
      setDest("");
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  async function cloneUrl() {
    if (!url.trim() || !dest.trim()) {
      notify.warning(t("empty.cloneHint", "URL and destination are required"));
      return;
    }
    setBusy(true);
    try {
      await ipc.repos.clone(url.trim(), dest.trim());
      await addRepo(dest.trim());
      notify.success(t("toast.repoCloned", "Repository cloned"));
      onAdded?.();
      onClose();
      setUrl("");
      setDest("");
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <div className="absolute inset-0 bg-background/70 backdrop-blur-sm" />
          <motion.div
            className="relative w-full max-w-lg rounded-xl border bg-card shadow-2xl"
            initial={{ y: 16, opacity: 0, scale: 0.97 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 8, opacity: 0, scale: 0.98 }}
            transition={{ type: "spring", duration: 0.25, bounce: 0.1 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b px-5 py-3">
              <h2 className="flex items-center gap-2 font-semibold">
                <FolderGit2 className="size-4" />
                {t("addRepo.title", "Add repository")}
              </h2>
              <button
                onClick={onClose}
                className="rounded-md p-1 text-muted-foreground hover:bg-accent"
                aria-label="Close"
              >
                <X className="size-4" />
              </button>
            </header>

            <div className="flex gap-1 border-b bg-muted/30 px-5 pt-3">
              {(["local", "clone"] as const).map((k) => (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className={cn(
                    "rounded-t-md px-3 py-1.5 text-xs font-medium transition-colors",
                    tab === k
                      ? "border-b-2 border-primary text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {k === "local"
                    ? t("addRepo.tabLocal", "Local folder")
                    : t("addRepo.tabClone", "Clone URL")}
                </button>
              ))}
            </div>

            <div className="space-y-4 p-5">
              {tab === "local" ? (
                <div className="space-y-2">
                  <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {t("addRepo.path", "Folder path")}
                  </label>
                  <div className="flex gap-2">
                    <input
                      value={dest}
                      onChange={(e) => setDest(e.target.value)}
                      placeholder="C:\path\to\repo"
                      className="flex-1 rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                    />
                    <button
                      onClick={pickFolder}
                      className="rounded-md border bg-background px-3 py-2 text-sm hover:bg-accent"
                    >
                      {t("actions.browse", "Browse…")}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {t("addRepo.url", "Repository URL")}
                    </label>
                    <input
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://github.com/owner/repo.git"
                      className="w-full rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      {t("addRepo.dest", "Destination")}
                    </label>
                    <div className="flex gap-2">
                      <input
                        value={dest}
                        onChange={(e) => setDest(e.target.value)}
                        placeholder="C:\path\to\parent"
                        className="flex-1 rounded-md border bg-background px-3 py-2 font-mono text-sm outline-none ring-ring focus:ring-2"
                      />
                      <button
                        onClick={pickFolder}
                        className="rounded-md border bg-background px-3 py-2 text-sm hover:bg-accent"
                      >
                        {t("actions.browse", "Browse…")}
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            <footer className="flex items-center justify-end gap-2 border-t bg-muted/30 px-5 py-3">
              <button
                onClick={onClose}
                className="rounded-md px-3 py-1.5 text-sm hover:bg-accent"
              >
                {t("actions.cancel")}
              </button>
              <button
                onClick={tab === "local" ? addLocal : cloneUrl}
                disabled={busy}
                className="rounded-md bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {tab === "local"
                  ? t("actions.add")
                  : t("actions.clone")}
              </button>
            </footer>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
