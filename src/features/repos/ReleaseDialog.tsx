import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { motion, AnimatePresence } from "framer-motion";
import {
  Tag,
  Sparkles,
  X,
  Loader2,
  GitPullRequest,
  Rocket,
  FileCode2,
  Trash2,
  Upload,
  RefreshCw,
  Plus,
  Search,
  Globe,
  HardDrive,
  Layers,
} from "lucide-react";
import * as ipc from "@/lib/ipc";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";

interface ReleaseDialogProps {
  open: boolean;
  onClose: () => void;
  repoPath: string;
  accountId?: string | null;
  onReleased?: () => void;
}

interface MergedTag {
  name: string;
  isLocal: boolean;
  isRemote: boolean;
  targetOid?: string;
  message?: string | null;
  taggerName?: string | null;
}

function parseSemver(v: string): { major: number; minor: number; patch: number; prefix: string } | null {
  const clean = v.trim();
  const m = /^(v)?(\d+)\.(\d+)\.(\d+)(.*)$/i.exec(clean);
  if (!m) return null;
  return {
    prefix: m[1] ?? "v",
    major: parseInt(m[2], 10),
    minor: parseInt(m[3], 10),
    patch: parseInt(m[4], 10),
  };
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return a.localeCompare(b);
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

export function ReleaseDialog({
  open,
  onClose,
  repoPath,
  accountId,
  onReleased,
}: ReleaseDialogProps) {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState<"release" | "tags">("release");
  const [latestTag, setLatestTag] = useState<string>("v0.1.0");
  const [bumpKind, setBumpKind] = useState<"patch" | "minor" | "major" | "custom">("patch");
  const [customTag, setCustomTag] = useState<string>("");
  const [message, setMessage] = useState<string>("");
  const [autoBumpFiles, setAutoBumpFiles] = useState<boolean>(true);
  const [pushRemote, setPushRemote] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [aiBusy, setAiBusy] = useState<boolean>(false);

  // Tag Manager State
  const [allTags, setAllTags] = useState<MergedTag[]>([]);
  const [loadingTags, setLoadingTags] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [showCreateForm, setShowCreateForm] = useState<boolean>(false);
  const [newTagName, setNewTagName] = useState<string>("");
  const [newTagMessage, setNewTagMessage] = useState<string>("");
  const [newTagPushRemote, setNewTagPushRemote] = useState<boolean>(true);

  // Sync tags and auto-detect latest tag on open / refresh
  const loadTags = async () => {
    if (!repoPath) return;
    setLoadingTags(true);
    try {
      const localList = await ipc.tags.list(repoPath).catch(() => []);
      const remoteList = await ipc.tags.listRemote(repoPath, "origin", accountId).catch(() => []);

      const tagMap = new Map<string, MergedTag>();

      for (const lt of localList) {
        tagMap.set(lt.name, {
          name: lt.name,
          isLocal: true,
          isRemote: false,
          targetOid: lt.target_oid,
          message: lt.message,
          taggerName: lt.tagger_name,
        });
      }

      for (const rt of remoteList) {
        const existing = tagMap.get(rt);
        if (existing) {
          existing.isRemote = true;
        } else {
          tagMap.set(rt, {
            name: rt,
            isLocal: false,
            isRemote: true,
          });
        }
      }

      const merged = Array.from(tagMap.values());
      merged.sort((a, b) => compareSemver(b.name, a.name)); // highest semver first
      setAllTags(merged);

      // Pick maximum semver tag or fallback
      const semverTags = merged.filter((t) => parseSemver(t.name) !== null);
      if (semverTags.length > 0) {
        setLatestTag(semverTags[0].name);
      } else if (merged.length > 0) {
        setLatestTag(merged[0].name);
      } else {
        setLatestTag("v0.1.0");
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingTags(false);
    }
  };

  useEffect(() => {
    if (!open || !repoPath) return;
    setBumpKind("patch");
    setCustomTag("");
    setMessage("");
    void loadTags();
  }, [open, repoPath]);

  const parsed = parseSemver(latestTag);
  const prefix = parsed?.prefix ?? "v";
  const patchVersion = parsed ? `${prefix}${parsed.major}.${parsed.minor}.${parsed.patch + 1}` : "v0.1.1";
  const minorVersion = parsed ? `${prefix}${parsed.major}.${parsed.minor + 1}.0` : "v0.2.0";
  const majorVersion = parsed ? `${prefix}${parsed.major + 1}.0.0` : "v1.0.0";

  const effectiveTag =
    bumpKind === "patch"
      ? patchVersion
      : bumpKind === "minor"
        ? minorVersion
        : bumpKind === "major"
          ? majorVersion
          : customTag.trim();

  async function handleGenerateNotes() {
    if (!repoPath || aiBusy) return;
    setAiBusy(true);
    try {
      // 1. Fetch recent commit history (up to 100 commits to cover the gap between releases)
      const log = await ipc.repos.commitLog(repoPath, 100, null);
      const prevTag = allTags.find((t) => t.name === latestTag);
      const prevOid = prevTag?.targetOid;

      // 2. Filter only commits created since the previous release tag
      const commitsSinceLastTag: ipc.CommitInfo[] = [];
      for (const c of log.commits) {
        // Stop if we reach the previous release tag's commit or its release commit
        if (
          (prevOid && (c.id === prevOid || c.short_id === prevOid)) ||
          (latestTag && c.summary.toLowerCase().includes(`release ${latestTag.toLowerCase()}`))
        ) {
          break;
        }
        // Exclude internal release tag bump commits
        if (/^chore:\s*release\s+v/i.test(c.summary)) {
          continue;
        }
        commitsSinceLastTag.push(c);
      }

      // If no new commits found, fallback to the latest commits
      const targetCommits =
        commitsSinceLastTag.length > 0 ? commitsSinceLastTag : log.commits.slice(0, 10);

      // 3. Categorize into structured Conventional Commits groups
      const features: string[] = [];
      const fixes: string[] = [];
      const perf: string[] = [];
      const refactoring: string[] = [];
      const maintenance: string[] = [];
      const others: string[] = [];

      for (const c of targetCommits) {
        const text = c.summary.trim();
        if (/^(feat|feature)(\([^)]*\))?:\s*/i.test(text) || text.startsWith("✨")) {
          features.push(text);
        } else if (/^(fix|bugfix|patch)(\([^)]*\))?:\s*/i.test(text) || text.startsWith("🐛")) {
          fixes.push(text);
        } else if (/^(perf|performance)(\([^)]*\))?:\s*/i.test(text) || text.startsWith("⚡")) {
          perf.push(text);
        } else if (/^(refactor|style|cleanup)(\([^)]*\))?:\s*/i.test(text) || text.startsWith("♻️")) {
          refactoring.push(text);
        } else if (/^(docs|ci|test|build|chore)(\([^)]*\))?:\s*/i.test(text) || text.startsWith("📦")) {
          maintenance.push(text);
        } else {
          others.push(text);
        }
      }

      const sections: string[] = [];
      if (features.length > 0) {
        sections.push(`### ✨ New Features\n` + features.map((f) => `- ${f}`).join("\n"));
      }
      if (fixes.length > 0) {
        sections.push(`### 🐛 Bug Fixes\n` + fixes.map((f) => `- ${f}`).join("\n"));
      }
      if (perf.length > 0) {
        sections.push(`### ⚡ Performance Improvements\n` + perf.map((p) => `- ${p}`).join("\n"));
      }
      if (refactoring.length > 0) {
        sections.push(`### ♻️ Code Refactoring & Improvements\n` + refactoring.map((r) => `- ${r}`).join("\n"));
      }
      if (maintenance.length > 0) {
        sections.push(`### 📦 Maintenance & Build\n` + maintenance.map((m) => `- ${m}`).join("\n"));
      }
      if (others.length > 0) {
        sections.push(`### 🚀 Other Changes\n` + others.map((o) => `- ${o}`).join("\n"));
      }

      const generatedNotes = `## Release ${effectiveTag}\n\n${
        sections.length > 0
          ? sections.join("\n\n")
          : "### 🚀 Changes\n- General improvements and bug fixes."
      }`;

      setMessage(generatedNotes);
      notify.success(t("release.aiSuccess", "Generated release notes with AI"));
    } catch {
      notify.error(t("release.aiError", "Could not generate notes"));
    } finally {
      setAiBusy(false);
    }
  }

  async function handleRelease() {
    if (!repoPath || !effectiveTag.trim() || busy) return;
    setBusy(true);
    try {
      const cleanVer = effectiveTag.replace(/^v/i, "");
      const filesToStage: string[] = [];

      // Auto bump config files if enabled
      if (autoBumpFiles) {
        try {
          const updated = await ipc.tags.bumpVersion(repoPath, cleanVer);
          filesToStage.push(...updated);
        } catch {
          /* ignore */
        }
      }

      // Deduplicate files to stage and create unified release commit
      const uniqueToStage = Array.from(new Set(filesToStage));
      if (uniqueToStage.length > 0) {
        await ipc.repos.stage(repoPath, uniqueToStage);

        let authorName = "GitPilot User";
        let authorEmail = "user@gitpilot.app";
        try {
          const ident = await ipc.git.identity(repoPath);
          if (ident.name) authorName = ident.name;
          if (ident.email) authorEmail = ident.email;
        } catch {
          /* ignore */
        }

        await ipc.repos.commit({
          repo_path: repoPath,
          message: `chore: release ${effectiveTag.trim()}`,
          author_name: authorName,
          author_email: authorEmail,
          amend: false,
          stage_all: false,
        });

        notify.info(
          t("release.updatedFiles", "Created release commit with version {{tag}}", {
            tag: effectiveTag,
          }),
        );
      }

      // 2. Create annotated tag on the new commit
      await ipc.tags.create({
        repo_path: repoPath,
        name: effectiveTag.trim(),
        message: message.trim() || `Release ${effectiveTag}`,
      });

      // 3. Push branch and tag to remote if enabled
      if (pushRemote) {
        try {
          const remotes = await ipc.git.remotes(repoPath);
          const remoteName = remotes[0]?.name ?? "origin";

          // Push branch commits first
          const branchInfo = await ipc.repos.branchInfo(repoPath);
          if (branchInfo?.name) {
            try {
              await ipc.remote.push({
                repo_path: repoPath,
                remote: remoteName,
                branch: branchInfo.name,
                force: false,
                account_id: accountId ?? null,
              });
            } catch {
              /* branch might already be up to date */
            }
          }

          // Push tag
          await ipc.remote.push({
            repo_path: repoPath,
            remote: remoteName,
            branch: `refs/tags/${effectiveTag.trim()}`,
            force: true,
            account_id: accountId ?? null,
          });
          notify.success(t("release.pushedTag", "Pushed tag {{tag}} to {{remote}}", { tag: effectiveTag, remote: remoteName }));
        } catch (e) {
          notify.error(t("release.pushTagFailed", "Created tag but failed to push to remote: {{err}}", { err: notify.fromError(e) }));
        }
      } else {
        notify.success(t("release.createdTag", "Created tag {{tag}} locally", { tag: effectiveTag }));
      }

      onReleased?.();
      onClose();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  // Tag Management Actions
  async function handlePushTag(tagName: string) {
    if (!repoPath || busy) return;
    setBusy(true);
    try {
      const remotes = await ipc.git.remotes(repoPath);
      const remoteName = remotes[0]?.name ?? "origin";
      await ipc.remote.push({
        repo_path: repoPath,
        remote: remoteName,
        branch: `refs/tags/${tagName}`,
        force: true,
        account_id: accountId ?? null,
      });
      notify.success(t("release.pushedTag", "Pushed tag {{tag}} to {{remote}}", { tag: tagName, remote: remoteName }));
      await loadTags();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteLocalTag(tagName: string) {
    if (!repoPath || busy) return;
    setBusy(true);
    try {
      await ipc.tags.delete(repoPath, tagName);
      notify.success(t("toast.refreshed", "Deleted local tag {{tag}}", { tag: tagName }));
      await loadTags();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRemoteTag(tagName: string) {
    if (!repoPath || busy) return;
    setBusy(true);
    try {
      const remotes = await ipc.git.remotes(repoPath);
      const remoteName = remotes[0]?.name ?? "origin";
      await ipc.remote.push({
        repo_path: repoPath,
        remote: remoteName,
        branch: `:refs/tags/${tagName}`,
        force: true,
        account_id: accountId ?? null,
      });
      notify.success(t("release.remoteTagDeleted", "Deleted remote tag {{tag}}", { tag: tagName }));
      await loadTags();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTagEverywhere(tagName: string) {
    if (!repoPath || busy) return;
    setBusy(true);
    try {
      await ipc.tags.delete(repoPath, tagName).catch(() => {});
      const remotes = await ipc.git.remotes(repoPath);
      const remoteName = remotes[0]?.name ?? "origin";
      await ipc.remote.push({
        repo_path: repoPath,
        remote: remoteName,
        branch: `:refs/tags/${tagName}`,
        force: true,
        account_id: accountId ?? null,
      }).catch(() => {});
      notify.success(t("release.tagDeletedEverywhere", "Deleted tag {{tag}} everywhere", { tag: tagName }));
      await loadTags();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateNewTag() {
    if (!repoPath || !newTagName.trim() || busy) return;
    setBusy(true);
    try {
      await ipc.tags.create({
        repo_path: repoPath,
        name: newTagName.trim(),
        message: newTagMessage.trim() || null,
      });
      if (newTagPushRemote) {
        const remotes = await ipc.git.remotes(repoPath);
        const remoteName = remotes[0]?.name ?? "origin";
        await ipc.remote.push({
          repo_path: repoPath,
          remote: remoteName,
          branch: `refs/tags/${newTagName.trim()}`,
          force: true,
          account_id: accountId ?? null,
        });
      }
      notify.success(t("release.createdTag", "Created tag {{tag}}", { tag: newTagName.trim() }));
      setNewTagName("");
      setNewTagMessage("");
      setShowCreateForm(false);
      await loadTags();
    } catch (e) {
      notify.error(notify.humanize(notify.fromError(e)));
    } finally {
      setBusy(false);
    }
  }

  const filteredTags = allTags.filter((t) =>
    t.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="release-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
      >
        <motion.div
          className="relative w-full max-w-xl overflow-hidden rounded-xl border border-border bg-card shadow-2xl text-card-foreground flex flex-col max-h-[85vh]"
          initial={{ scale: 0.95, opacity: 0, y: 10 }}
          animate={{ scale: 1, opacity: 1, y: 0 }}
          exit={{ scale: 0.95, opacity: 0, y: 10 }}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b px-5 py-3.5 bg-muted/30 shrink-0">
            <div className="flex items-center gap-2.5">
              <div className="flex size-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Rocket className="size-5" />
              </div>
              <div>
                <h3 className="font-semibold text-base leading-none">
                  {t("release.title", "Release & Tag Manager")}
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("release.subtitle", "Bump version, manage tags, and trigger release workflows")}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="flex items-center border-b px-5 bg-muted/10 shrink-0 text-xs">
            <button
              type="button"
              onClick={() => setActiveTab("release")}
              className={cn(
                "flex items-center gap-2 border-b-2 py-2.5 px-3 font-medium transition-colors",
                activeTab === "release"
                  ? "border-primary text-primary font-semibold"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              <Rocket className="size-3.5" />
              {t("release.tabRelease", "Create Release")}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("tags")}
              className={cn(
                "flex items-center gap-2 border-b-2 py-2.5 px-3 font-medium transition-colors",
                activeTab === "tags"
                  ? "border-primary text-primary font-semibold"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              <Tag className="size-3.5" />
              {t("release.tabTags", "Tag Manager (Local & Remote)")}
              <span className="ml-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] tabular-nums font-mono">
                {allTags.length}
              </span>
            </button>
          </div>

          {/* Body Content */}
          <div className="flex-1 overflow-y-auto p-5 text-xs">
            {activeTab === "release" ? (
              <div className="space-y-4">
                {/* Tag / Version Selection */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="font-medium text-foreground">
                      {t("release.targetVersion", "Target Release Version")}
                    </label>
                    <span className="text-[11px] text-muted-foreground">
                      Current latest tag: <strong className="font-mono text-foreground">{latestTag}</strong>
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setBumpKind("patch")}
                      className={cn(
                        "flex flex-col items-center justify-center rounded-lg border p-2.5 transition-all text-center",
                        bumpKind === "patch"
                          ? "border-primary bg-primary/10 font-semibold text-primary shadow-xs"
                          : "border-border hover:bg-accent hover:text-foreground text-muted-foreground"
                      )}
                    >
                      <span className="text-[11px] font-normal uppercase tracking-wider text-muted-foreground">
                        Patch
                      </span>
                      <span className="font-mono text-sm font-semibold">{patchVersion}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBumpKind("minor")}
                      className={cn(
                        "flex flex-col items-center justify-center rounded-lg border p-2.5 transition-all text-center",
                        bumpKind === "minor"
                          ? "border-primary bg-primary/10 font-semibold text-primary shadow-xs"
                          : "border-border hover:bg-accent hover:text-foreground text-muted-foreground"
                      )}
                    >
                      <span className="text-[11px] font-normal uppercase tracking-wider text-muted-foreground">
                        Minor
                      </span>
                      <span className="font-mono text-sm font-semibold">{minorVersion}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBumpKind("major")}
                      className={cn(
                        "flex flex-col items-center justify-center rounded-lg border p-2.5 transition-all text-center",
                        bumpKind === "major"
                          ? "border-primary bg-primary/10 font-semibold text-primary shadow-xs"
                          : "border-border hover:bg-accent hover:text-foreground text-muted-foreground"
                      )}
                    >
                      <span className="text-[11px] font-normal uppercase tracking-wider text-muted-foreground">
                        Major
                      </span>
                      <span className="font-mono text-sm font-semibold">{majorVersion}</span>
                    </button>
                  </div>

                  {bumpKind === "custom" && (
                    <input
                      type="text"
                      value={customTag}
                      onChange={(e) => setCustomTag(e.target.value)}
                      placeholder="v1.0.0-beta.1"
                      className="mt-2.5 w-full rounded-md border border-input bg-background px-3 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring font-mono"
                    />
                  )}
                </div>

                {/* Options */}
                <div className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3">

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoBumpFiles}
                      onChange={(e) => setAutoBumpFiles(e.target.checked)}
                      className="size-3.5 rounded border-muted-foreground/40 accent-foreground cursor-pointer"
                    />
                    <span className="flex items-center gap-1.5 font-medium">
                      <FileCode2 className="size-3.5 text-muted-foreground" />
                      {t("release.autoBumpFiles", "Auto-update version in package.json, tauri.conf.json & Cargo.toml")}
                    </span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pushRemote}
                      onChange={(e) => setPushRemote(e.target.checked)}
                      className="size-3.5 rounded border-muted-foreground/40 accent-foreground cursor-pointer"
                    />
                    <span className="flex items-center gap-1.5 font-medium">
                      <GitPullRequest className="size-3.5 text-muted-foreground" />
                      {t("release.pushRemote", "Push tag to remote to trigger GitHub Release workflow")}
                    </span>
                  </label>
                </div>

                {/* Release Notes */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label className="font-medium text-foreground">
                      {t("release.notesLabel", "Release Notes (Optional)")}
                    </label>
                    <button
                      type="button"
                      onClick={handleGenerateNotes}
                      disabled={aiBusy || busy}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 transition-colors disabled:opacity-50"
                    >
                      {aiBusy ? (
                        <Loader2 className="size-3 animate-spin" />
                      ) : (
                        <Sparkles className="size-3" />
                      )}
                      {t("release.aiBtn", "Generate with AI")}
                    </button>
                  </div>
                  <textarea
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder={t("release.notesPlaceholder", "Summarize changes in this release…")}
                    rows={4}
                    className="w-full resize-none rounded-md border border-input bg-background p-2.5 text-xs leading-relaxed outline-none focus:ring-2 focus:ring-ring font-mono"
                  />
                </div>
              </div>
            ) : (
              /* TAG MANAGER TAB */
              <div className="space-y-3">
                {/* Search & Actions Bar */}
                <div className="flex items-center justify-between gap-2">
                  <div className="relative flex-1">
                    <Search className="absolute left-2.5 top-2 size-3.5 text-muted-foreground" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={t("release.searchTags", "Search tags…")}
                      className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => loadTags()}
                    disabled={loadingTags}
                    className="rounded-md border border-input bg-background p-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
                    title={t("actions.refresh", "Refresh tags")}
                  >
                    <RefreshCw className={cn("size-3.5", loadingTags && "animate-spin")} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateForm((s) => !s)}
                    className="inline-flex items-center gap-1 rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
                  >
                    <Plus className="size-3.5" />
                    {t("release.createTagBtn", "Create New Tag")}
                  </button>
                </div>

                {/* Create Tag Form */}
                <AnimatePresence>
                  {showCreateForm && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: "auto" }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden rounded-lg border border-border bg-muted/30 p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between font-semibold text-xs text-foreground">
                        <span>{t("release.createTagBtn", "Create New Tag")}</span>
                        <button
                          type="button"
                          onClick={() => setShowCreateForm(false)}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={newTagName}
                          onChange={(e) => setNewTagName(e.target.value)}
                          placeholder="Tag Name (e.g. v1.0.1)"
                          className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs font-mono outline-none focus:ring-2 focus:ring-ring"
                        />
                        <input
                          type="text"
                          value={newTagMessage}
                          onChange={(e) => setNewTagMessage(e.target.value)}
                          placeholder="Tag Message (optional)"
                          className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs outline-none focus:ring-2 focus:ring-ring"
                        />
                      </div>
                      <div className="flex items-center justify-between">
                        <label className="flex items-center gap-2 cursor-pointer text-muted-foreground text-[11px]">
                          <input
                            type="checkbox"
                            checked={newTagPushRemote}
                            onChange={(e) => setNewTagPushRemote(e.target.checked)}
                            className="size-3 rounded border-muted-foreground/40 accent-foreground cursor-pointer"
                          />
                          <span>{t("release.pushRemote", "Push tag to remote")}</span>
                        </label>
                        <button
                          type="button"
                          onClick={handleCreateNewTag}
                          disabled={busy || !newTagName.trim()}
                          className="rounded-md bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground hover:bg-primary/90 transition-opacity disabled:opacity-50"
                        >
                          {busy ? <Loader2 className="size-3 animate-spin" /> : "Save Tag"}
                        </button>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Tags List */}
                {loadingTags && filteredTags.length === 0 ? (
                  <div className="flex items-center justify-center py-10 text-muted-foreground">
                    <Loader2 className="size-5 animate-spin mr-2" />
                    <span>{t("common.loading", "Loading tags…")}</span>
                  </div>
                ) : filteredTags.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center text-muted-foreground">
                    <Tag className="size-8 mb-2 text-muted-foreground/50" />
                    <p>{t("release.noTagsFound", "No tags found in repository")}</p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {filteredTags.map((tag) => (
                      <div
                        key={tag.name}
                        className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 p-2.5 hover:bg-accent/40 transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Tag className="size-4 shrink-0 text-primary" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-semibold text-sm truncate text-foreground">
                                {tag.name}
                              </span>
                              {tag.isLocal && tag.isRemote ? (
                                <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-500 border border-emerald-500/20">
                                  <Layers className="size-2.5" />
                                  {t("release.localAndRemote", "Local & Remote")}
                                </span>
                              ) : tag.isLocal ? (
                                <span className="inline-flex items-center gap-1 rounded bg-blue-500/10 px-1.5 py-0.5 text-[10px] font-medium text-blue-500 border border-blue-500/20">
                                  <HardDrive className="size-2.5" />
                                  {t("release.localTag", "Local")}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 rounded bg-purple-500/10 px-1.5 py-0.5 text-[10px] font-medium text-purple-500 border border-purple-500/20">
                                  <Globe className="size-2.5" />
                                  {t("release.remoteTag", "Remote")}
                                </span>
                              )}
                            </div>
                            {tag.message && (
                              <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                                {tag.message}
                              </p>
                            )}
                            {tag.targetOid && (
                              <span className="font-mono text-[10px] text-muted-foreground/70">
                                {tag.targetOid.slice(0, 7)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Action buttons per tag */}
                        <div className="flex items-center gap-1 shrink-0">
                          {tag.isLocal && !tag.isRemote && (
                            <button
                              type="button"
                              onClick={() => handlePushTag(tag.name)}
                              disabled={busy}
                              className="inline-flex items-center gap-1 rounded border border-input bg-background px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
                              title={t("release.pushTag", "Push tag to remote")}
                            >
                              <Upload className="size-3 text-blue-500" />
                              Push
                            </button>
                          )}

                          {tag.isLocal && tag.isRemote ? (
                            <button
                              type="button"
                              onClick={() => handleDeleteTagEverywhere(tag.name)}
                              disabled={busy}
                              className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[11px] text-red-500 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                              title={t("release.deleteEverywhere", "Delete Local & Remote")}
                            >
                              <Trash2 className="size-3" />
                              Delete
                            </button>
                          ) : tag.isLocal ? (
                            <button
                              type="button"
                              onClick={() => handleDeleteLocalTag(tag.name)}
                              disabled={busy}
                              className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[11px] text-red-500 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                              title={t("release.deleteLocal", "Delete Local")}
                            >
                              <Trash2 className="size-3" />
                              Delete
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleDeleteRemoteTag(tag.name)}
                              disabled={busy}
                              className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[11px] text-red-500 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                              title={t("release.deleteRemote", "Delete Remote")}
                            >
                              <Trash2 className="size-3" />
                              Delete Remote
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t px-5 py-3 bg-muted/20 shrink-0">
            <span className="text-[11px] text-muted-foreground">
              Repo: <span className="font-mono text-foreground">{repoPath.split(/[/\\]/).pop()}</span>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                className="rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
              >
                {t("common.cancel", "Close")}
              </button>
              {activeTab === "release" && (
                <button
                  type="button"
                  onClick={handleRelease}
                  disabled={busy || !effectiveTag.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 transition-opacity disabled:opacity-50 shadow-xs"
                >
                  {busy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Tag className="size-3.5" />
                  )}
                  {t("release.submitBtn", "Release {{tag}}", { tag: effectiveTag })}
                </button>
              )}
            </div>
          </div>
        </motion.div>
      </motion.div>
      )}
    </AnimatePresence>
  );
}
