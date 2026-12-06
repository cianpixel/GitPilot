import { useState, useEffect, useCallback, useMemo, useRef } from "react";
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
import { cn, getFileName } from "@/lib/utils";
import { confirmAction } from "@/lib/confirm";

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

type BumpKind = "patch" | "minor" | "major" | "custom";

const CONVENTIONAL_COMMIT_CATEGORIES = [
  { title: "### ✨ New Features", pattern: /^(feat|feature)(\([^)]*\))?:\s*/i, emoji: "✨" },
  { title: "### 🐛 Bug Fixes", pattern: /^(fix|bugfix|patch)(\([^)]*\))?:\s*/i, emoji: "🐛" },
  { title: "### ⚡ Performance Improvements", pattern: /^(perf|performance)(\([^)]*\))?:\s*/i, emoji: "⚡" },
  { title: "### ♻️ Code Refactoring & Improvements", pattern: /^(refactor|style|cleanup)(\([^)]*\))?:\s*/i, emoji: "♻️" },
  { title: "### 📦 Maintenance & Build", pattern: /^(docs|ci|test|build|chore)(\([^)]*\))?:\s*/i, emoji: "📦" },
] as const;

function TagBadge({
  tag,
  t,
}: {
  tag: MergedTag;
  t: (key: string, def: string) => string;
}) {
  const isBoth = tag.isLocal && tag.isRemote;
  const config = isBoth
    ? {
        icon: Layers,
        label: t("release.localAndRemote", "Local & Remote"),
        className: "bg-emerald-500/10 text-emerald-500 border-emerald-500/20",
      }
    : tag.isLocal
      ? {
          icon: HardDrive,
          label: t("release.localTag", "Local"),
          className: "bg-blue-500/10 text-blue-500 border-blue-500/20",
        }
      : {
          icon: Globe,
          label: t("release.remoteTag", "Remote"),
          className: "bg-purple-500/10 text-purple-500 border-purple-500/20",
        };

  const Icon = config.icon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium border",
        config.className,
      )}
    >
      <Icon className="size-2.5" />
      {config.label}
    </span>
  );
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
  const [bumpKind, setBumpKind] = useState<BumpKind>("patch");
  const [customTag, setCustomTag] = useState<string>("");
  const [message, setMessage] = useState<string>("");
  const [autoBumpFiles, setAutoBumpFiles] = useState<boolean>(true);
  const [pushRemote, setPushRemote] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [pushingRelease, setPushingRelease] = useState<boolean>(false);
  const [releaseStep, setReleaseStep] = useState<string>("");
  const pushCancelledRef = useRef<boolean>(false);
  const [aiBusy, setAiBusy] = useState<boolean>(false);

  // Tag Manager State
  const [allTags, setAllTags] = useState<MergedTag[]>([]);
  const [loadingLocalTags, setLoadingLocalTags] = useState<boolean>(false);
  const [loadingTags, setLoadingTags] = useState<boolean>(false);
  const loadRequestIdRef = useRef<number>(0);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [showCreateForm, setShowCreateForm] = useState<boolean>(false);
  const [newTagName, setNewTagName] = useState<string>("");
  const [newTagMessage, setNewTagMessage] = useState<string>("");
  const [newTagPushRemote, setNewTagPushRemote] = useState<boolean>(true);

  const applyMergedTags = useCallback((tagMap: Map<string, MergedTag>) => {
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
  }, []);

  // Sync tags in 2 phases:
  // 1) Local tags immediately (<5ms) so target version is ready right when modal opens.
  // 2) Remote tags in parallel in the background, merging when network responds.
  const loadTags = useCallback(async () => {
    if (!repoPath) return;
    const reqId = ++loadRequestIdRef.current;
    setLoadingLocalTags(true);
    setLoadingTags(true);
    try {
      // Kick off both local and remote queries in parallel
      const localPromise = ipc.tags.list(repoPath).catch(() => []);
      const remotePromise = ipc.tags.listRemote(repoPath, "origin", accountId).catch(() => []);

      // Phase 1: Apply local tags immediately without waiting for network
      const localList = await localPromise;
      if (loadRequestIdRef.current !== reqId) return;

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
      applyMergedTags(tagMap);
      setLoadingLocalTags(false);

      // Phase 2: Merge remote tags once network request finishes
      const remoteList = await remotePromise;
      if (loadRequestIdRef.current !== reqId) return;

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
      applyMergedTags(tagMap);
    } catch {
      /* ignore */
    } finally {
      if (loadRequestIdRef.current === reqId) {
        setLoadingLocalTags(false);
        setLoadingTags(false);
      }
    }
  }, [repoPath, accountId, applyMergedTags]);

  useEffect(() => {
    if (!open || !repoPath) return;
    setBumpKind("patch");
    setCustomTag("");
    setMessage("");
    void loadTags();
  }, [open, repoPath, loadTags]);

  const parsed = useMemo(() => parseSemver(latestTag), [latestTag]);
  const prefix = parsed?.prefix ?? "v";
  const patchVersion = parsed ? `${prefix}${parsed.major}.${parsed.minor}.${parsed.patch + 1}` : "v0.1.1";
  const minorVersion = parsed ? `${prefix}${parsed.major}.${parsed.minor + 1}.0` : "v0.2.0";
  const majorVersion = parsed ? `${prefix}${parsed.major + 1}.0.0` : "v1.0.0";

  const effectiveTag = useMemo(
    () =>
      bumpKind === "patch"
        ? patchVersion
        : bumpKind === "minor"
          ? minorVersion
          : bumpKind === "major"
            ? majorVersion
            : customTag.trim(),
    [bumpKind, patchVersion, minorVersion, majorVersion, customTag]
  );

  // Keep generated release notes header synced if effectiveTag updates
  // (e.g. remote tags finish syncing or user switches Patch / Minor / Major)
  useEffect(() => {
    const tag = effectiveTag.trim();
    if (!tag) return;
    setMessage((prev) => {
      if (!prev) return prev;
      return prev.replace(/^## Release\s+\S+/m, `## Release ${tag}`);
    });
  }, [effectiveTag]);

  async function handleGenerateNotes() {
    if (!repoPath || aiBusy || loadingLocalTags) return;
    setAiBusy(true);
    try {
      // 1. Fetch recent commit history (up to 100 commits to cover the gap between releases)
      const log = await ipc.repos.commitLog(repoPath, 100, null);
      const prevTag = allTags.find((t) => t.name === latestTag);
      const prevOid = prevTag?.targetOid;
      const latestTagLower = latestTag.toLowerCase();
      const latestTagBare = latestTagLower.replace(/^v/, "");

      // Build a set of all known local tag commit OIDs so walking back from HEAD
      // always stops at the nearest tagged commit on this branch (even if a higher
      // tag exists on another branch or an orphaned/cancelled commit).
      const knownTagOids = new Set(
        allTags.map((t) => t.targetOid).filter((oid): oid is string => Boolean(oid)),
      );

      // 2. Filter only commits created since the previous release tag on this branch
      const commitsSinceLastTag: ipc.CommitInfo[] = [];
      for (const c of log.commits) {
        const summaryLower = c.summary.toLowerCase();
        const matchesPrevOid = Boolean(
          prevOid && (c.id === prevOid || c.short_id === prevOid || c.id.startsWith(prevOid)),
        );
        const matchesAnyTagOid = knownTagOids.has(c.id);
        const matchesReleaseCommit =
          /^chore:\s*release\s+v?\d/i.test(c.summary) ||
          Boolean(
            latestTag &&
              (summaryLower.includes(`release ${latestTagLower}`) ||
                summaryLower.includes(`release ${latestTagBare}`)),
          );

        // Stop as soon as we reach any previous release tag's commit or release commit
        if (matchesPrevOid || matchesAnyTagOid || matchesReleaseCommit) {
          break;
        }
        commitsSinceLastTag.push(c);
      }

      // Only fall back to recent commits when the repo has no tags yet
      const targetCommits =
        commitsSinceLastTag.length > 0
          ? commitsSinceLastTag
          : allTags.length === 0
            ? log.commits.slice(0, 10)
            : [];

      // 3. Categorize into structured Conventional Commits groups
      const categorized = new Map<string, string[]>();
      const others: string[] = [];

      for (const c of targetCommits) {
        const text = c.summary.trim();
        const matched = CONVENTIONAL_COMMIT_CATEGORIES.find(
          (cat) => cat.pattern.test(text) || text.startsWith(cat.emoji),
        );
        if (matched) {
          const list = categorized.get(matched.title) ?? [];
          list.push(text);
          categorized.set(matched.title, list);
        } else {
          others.push(text);
        }
      }

      const sections: string[] = [];
      for (const cat of CONVENTIONAL_COMMIT_CATEGORIES) {
        const items = categorized.get(cat.title);
        if (items && items.length > 0) {
          sections.push(`${cat.title}\n` + items.map((item) => `- ${item}`).join("\n"));
        }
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

  async function getPrimaryRemote() {
    const remotes = await ipc.git.remotes(repoPath);
    return remotes[0]?.name ?? "origin";
  }

  async function pushTagRef(branchRef: string) {
    const remoteName = await getPrimaryRemote();
    await ipc.remote.push({
      repo_path: repoPath,
      remote: remoteName,
      branch: branchRef,
      force: true,
      account_id: accountId ?? null,
    });
    return remoteName;
  }

  async function resolveReleaseAuthor(): Promise<{ name: string; email: string }> {
    // The commit identity picker persists the selected identity to repo config.
    const configured = await ipc.git.identity(repoPath);
    if (configured.name?.trim() && configured.email?.trim()) {
      return { name: configured.name.trim(), email: configured.email.trim() };
    }
    const identities = await ipc.gitIdentities.list();
    const preferred = identities.find((identity) => identity.is_default);
    if (preferred?.name.trim() && preferred.email.trim()) {
      return { name: preferred.name.trim(), email: preferred.email.trim() };
    }
    const global = await ipc.git.globalIdentity();
    if (global.name?.trim() && global.email?.trim()) {
      return { name: global.name.trim(), email: global.email.trim() };
    }
    throw new Error(t("release.identityRequired", "Configure a Git identity with a name and email before creating a release or annotated tag."));
  }

  async function handleCancelPush() {
    if (!pushingRelease) return;
    pushCancelledRef.current = true;
    setReleaseStep(t("release.stepCancelling", "Cancelling push…"));
    try {
      if (!await ipc.remote.cancelPush(repoPath)) {
        pushCancelledRef.current = false;
        setReleaseStep(t("release.stepPushing", "Pushing…"));
      }
    } catch {
      pushCancelledRef.current = false;
      notify.error(t("remoteProgress.cancelFailed", "Could not cancel the operation. Try again."));
    }
  }

  async function handleRelease() {
    const tag = effectiveTag.trim();
    if (!repoPath || !tag || busy) return;
    pushCancelledRef.current = false;
    setBusy(true);
    setReleaseStep(t("release.stepPreparing", "Preparing…"));
    try {
      // Resolve author + remote + branch in parallel to avoid sequential IPC round-trips
      const [author, remoteName, branchInfo] = await Promise.all([
        resolveReleaseAuthor(),
        pushRemote ? getPrimaryRemote() : Promise.resolve("origin"),
        pushRemote ? ipc.repos.branchInfo(repoPath).catch(() => null) : Promise.resolve(null),
      ]);

      const cleanVer = tag.replace(/^v/i, "");

      // 1. Auto bump config files and create release commit if enabled
      if (autoBumpFiles) {
        setReleaseStep(t("release.stepBumping", "Updating version…"));
        let updated: string[] = [];
        try {
          updated = await ipc.tags.bumpVersion(repoPath, cleanVer);
        } catch {
          /* ignore */
        }

        const uniqueToStage = Array.from(new Set(updated));
        if (uniqueToStage.length > 0) {
          setReleaseStep(t("release.stepCommitting", "Creating release commit…"));
          await ipc.repos.stage(repoPath, uniqueToStage);
          await ipc.repos.commit({
            repo_path: repoPath,
            message: `chore: release ${tag}`,
            author_name: author.name,
            author_email: author.email,
            amend: false,
            stage_all: false,
          });
        }
      }

      // 2. Create annotated tag on the new commit
      setReleaseStep(t("release.stepTagging", "Creating tag…"));
      await ipc.tags.create({
        repo_path: repoPath,
        name: tag,
        message: message.trim() || `Release ${tag}`,
        author_name: author.name,
        author_email: author.email,
      });

      // 3. Push branch + tag together in a single git push network transaction
      if (pushRemote) {
        setPushingRelease(true);
        setReleaseStep(t("release.stepPushing", "Pushing to {{remote}}…", { remote: remoteName }));
        const tagRefspec = `+refs/tags/${tag}:refs/tags/${tag}`;
        try {
          if (branchInfo?.name) {
            try {
              await ipc.remote.push({
                repo_path: repoPath,
                remote: remoteName,
                branch: branchInfo.name,
                force: false,
                extra_refspecs: [tagRefspec],
                account_id: accountId ?? null,
              });
            } catch (pushErr) {
              if (pushCancelledRef.current || (typeof pushErr === "object" && pushErr !== null && "kind" in pushErr && pushErr.kind === "Cancelled")) {
                throw pushErr;
              }
              // Fallback: if branch push fails (e.g. non-fast-forward), still push the tag
              await ipc.remote.push({
                repo_path: repoPath,
                remote: remoteName,
                branch: `refs/tags/${tag}`,
                force: true,
                account_id: accountId ?? null,
              });
            }
          } else {
            await ipc.remote.push({
              repo_path: repoPath,
              remote: remoteName,
              branch: `refs/tags/${tag}`,
              force: true,
              account_id: accountId ?? null,
            });
          }

          // Close modal immediately before triggering background UI refresh
          onClose();
          notify.success(t("release.pushedTag", "Pushed tag {{tag}} to {{remote}}", { tag, remote: remoteName }));
          onReleased?.();
          return;
        } catch (e) {
          if (typeof e === "object" && e !== null && "kind" in e && e.kind === "Cancelled") {
            notify.info(
              t(
                "release.pushCancelled",
                "Cancelled pushing {{tag}} to remote. Local tag and commit were kept.",
                { tag },
              ),
            );
            void loadTags();
            onReleased?.();
            return;
          }
          notify.error(t("release.pushTagFailed", "Created tag but failed to push to remote: {{err}}", { err: notify.fromError(e) }));
          onClose();
          onReleased?.();
          return;
        }
      } else {
        onClose();
        notify.success(t("release.createdTag", "Created tag {{tag}} locally", { tag }));
        onReleased?.();
        return;
      }
    } catch (e) {
      notify.error(e);
    } finally {
      setPushingRelease(false);
      setBusy(false);
      setReleaseStep("");
    }
  }

  // Tag Management Actions
  const runTagAction = async (action: () => Promise<void>) => {
    if (!repoPath || busy) return;
    setBusy(true);
    try {
      await action();
      await loadTags();
    } catch (e) {
      notify.error(e);
    } finally {
      setBusy(false);
    }
  };

  const handlePushTag = (tagName: string) =>
    runTagAction(async () => {
      const remoteName = await pushTagRef(`refs/tags/${tagName}`);
      notify.success(t("release.pushedTag", "Pushed tag {{tag}} to {{remote}}", { tag: tagName, remote: remoteName }));
    });

  const handleDeleteLocalTag = async (tagName: string) => {
    const ok = await confirmAction({
      title: t("release.confirmDeleteTagTitle", "Delete Tag"),
      description: t(
        "release.confirmDeleteLocalTagDesc",
        'Delete local tag "{{name}}"?',
        { name: tagName },
      ),
      confirmText: t("actions.delete", "Delete"),
      cancelText: t("actions.cancel", "Cancel"),
      variant: "danger",
    });
    if (!ok) return;
    return runTagAction(async () => {
      await ipc.tags.delete(repoPath, tagName);
      notify.success(t("release.localTagDeleted", "Deleted local tag {{tag}}", { tag: tagName }));
    });
  };

  const handleDeleteRemoteTag = async (tagName: string) => {
    const ok = await confirmAction({
      title: t("release.confirmDeleteTagTitle", "Delete Tag"),
      description: t(
        "release.confirmDeleteRemoteTagDesc",
        'Delete remote tag "{{name}}" from origin? This will also remove the tag on the remote server.',
        { name: tagName },
      ),
      confirmText: t("actions.delete", "Delete"),
      cancelText: t("actions.cancel", "Cancel"),
      variant: "danger",
    });
    if (!ok) return;
    return runTagAction(async () => {
      await pushTagRef(`:refs/tags/${tagName}`);
      notify.success(t("release.remoteTagDeleted", "Deleted remote tag {{tag}}", { tag: tagName }));
    });
  };

  const handleDeleteTagEverywhere = async (tagName: string) => {
    const ok = await confirmAction({
      title: t("release.confirmDeleteTagTitle", "Delete Tag"),
      description: t(
        "release.confirmDeleteEverywhereDesc",
        'Delete tag "{{name}}" both locally and remotely from origin?',
        { name: tagName },
      ),
      confirmText: t("actions.delete", "Delete"),
      cancelText: t("actions.cancel", "Cancel"),
      variant: "danger",
    });
    if (!ok) return;
    return runTagAction(async () => {
      await ipc.tags.delete(repoPath, tagName).catch(() => {});
      await pushTagRef(`:refs/tags/${tagName}`).catch(() => {});
      notify.success(t("release.tagDeletedEverywhere", "Deleted tag {{tag}} everywhere", { tag: tagName }));
    });
  };

  const handleCreateNewTag = () => {
    if (!newTagName.trim()) return;
    return runTagAction(async () => {
      const tag = newTagName.trim();
      const author = newTagMessage.trim() ? await resolveReleaseAuthor() : null;
      await ipc.tags.create({
        repo_path: repoPath,
        name: tag,
        message: newTagMessage.trim() || null,
        author_name: author?.name,
        author_email: author?.email,
      });
      if (newTagPushRemote) {
        await pushTagRef(`refs/tags/${tag}`);
      }
      notify.success(t("release.createdTag", "Created tag {{tag}}", { tag }));
      setNewTagName("");
      setNewTagMessage("");
      setShowCreateForm(false);
    });
  };

  const filteredTags = useMemo(
    () =>
      allTags.filter((t) =>
        t.name.toLowerCase().includes(searchQuery.toLowerCase())
      ),
    [allTags, searchQuery]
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
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      {loadingTags && <Loader2 className="size-3 animate-spin" />}
                      <span>
                        {t("release.currentLatestTag", "Current latest tag:")}{" "}
                        <strong className="font-mono text-foreground">
                          {loadingLocalTags ? "…" : latestTag}
                        </strong>
                      </span>
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { kind: "patch", label: t("release.patch", "Patch"), ver: patchVersion },
                      { kind: "minor", label: t("release.minor", "Minor"), ver: minorVersion },
                      { kind: "major", label: t("release.major", "Major"), ver: majorVersion },
                    ].map(({ kind, label, ver }) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setBumpKind(kind as BumpKind)}
                        className={cn(
                          "flex flex-col items-center justify-center rounded-lg border p-2.5 transition-all text-center",
                          bumpKind === kind
                            ? "border-primary bg-primary/10 font-semibold text-primary shadow-xs"
                            : "border-border hover:bg-accent hover:text-foreground text-muted-foreground",
                        )}
                      >
                        <span className="text-[11px] font-normal uppercase tracking-wider text-muted-foreground">
                          {label}
                        </span>
                        <span className="font-mono text-sm font-semibold">{ver}</span>
                      </button>
                    ))}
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
                      {t("release.autoBumpFiles", "Auto-update version in config & lock files (package.json, Cargo.toml, lockfiles…)")}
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
                      disabled={aiBusy || busy || loadingLocalTags}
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
                          placeholder={t("release.tagNamePlaceholder", "Tag Name (e.g. v1.0.1)")}
                          className="rounded-md border border-input bg-background px-2.5 py-1.5 text-xs font-mono outline-none focus:ring-2 focus:ring-ring"
                        />
                        <input
                          type="text"
                          value={newTagMessage}
                          onChange={(e) => setNewTagMessage(e.target.value)}
                          placeholder={t("release.tagMessagePlaceholder", "Tag Message (optional)")}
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
                          {busy ? <Loader2 className="size-3 animate-spin" /> : t("release.saveTagBtn", "Save Tag")}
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
                              <TagBadge tag={tag} t={t} />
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
                              {t("actions.push", "Push")}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              if (tag.isLocal && tag.isRemote) void handleDeleteTagEverywhere(tag.name);
                              else if (tag.isLocal) void handleDeleteLocalTag(tag.name);
                              else void handleDeleteRemoteTag(tag.name);
                            }}
                            disabled={busy}
                            className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[11px] text-red-500 hover:bg-red-500/20 transition-colors disabled:opacity-50"
                            title={
                              tag.isLocal && tag.isRemote
                                ? t("release.deleteEverywhere", "Delete Local & Remote")
                                : tag.isLocal
                                  ? t("release.deleteLocal", "Delete Local")
                                  : t("release.deleteRemote", "Delete Remote")
                            }
                          >
                            <Trash2 className="size-3" />
                            {tag.isLocal && tag.isRemote
                              ? t("release.deleteEverywhere", "Delete Local & Remote")
                              : tag.isLocal
                                ? t("actions.delete", "Delete")
                                : t("release.deleteRemote", "Delete Remote")}
                          </button>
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
              {t("repos.repo", "Repo")}: <span className="font-mono text-foreground">{getFileName(repoPath)}</span>
            </span>
            <div className="flex items-center gap-2">
              {pushingRelease ? (
                <button
                  type="button"
                  onClick={handleCancelPush}
                  className="inline-flex items-center gap-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/20 transition-colors cursor-pointer"
                >
                  <X className="size-3.5" />
                  {t("release.cancelPush", "Cancel Push")}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  disabled={busy}
                  className="rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent hover:text-foreground transition-colors disabled:opacity-50"
                >
                  {t("actions.close", "Close")}
                </button>
              )}
              {activeTab === "release" && (
                <button
                  type="button"
                  onClick={handleRelease}
                  disabled={busy || loadingLocalTags || !effectiveTag.trim()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-primary px-4 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 transition-opacity disabled:opacity-50 shadow-xs"
                >
                  {busy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Tag className="size-3.5" />
                  )}
                  {busy && releaseStep
                    ? releaseStep
                    : t("release.submitBtn", "Release {{tag}}", { tag: effectiveTag })}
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
