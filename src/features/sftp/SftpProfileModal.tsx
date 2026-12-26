import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  X,
  Server,
  Folder,
  Copy,
  FolderSearch,
  Globe,
  FolderGit2,
  Plus,
  Settings,
} from "lucide-react";
import type { SftpProfile, SftpServer } from "@/lib/ipc";
import { confirmAction } from "@/lib/confirm";
import { useSettingsStore } from "@/app/settings";
import { useRepoStore } from "@/features/repos/store";
import { useSftpStore } from "./store";
import { SftpFolderBrowserModal } from "./SftpFolderBrowserModal";
import { SftpLocalFolderBrowserModal } from "./SftpLocalFolderBrowserModal";
import { SftpServerModal } from "./SftpServerModal";
import { normalizeSftpLocalPath } from "./editorPaths";
import {
  cleanPath,
  cleanRelPath,
  getEffectiveLocalPath,
  getFileName,
} from "@/lib/utils";

interface SftpProfileModalProps {
  repoId: string | null;
  repoPath?: string | null;
  isOpen: boolean;
  onClose: () => void;
}

const DEFAULT_IGNORE_PATTERNS = [
  ".git",
  "node_modules",
  "target",
  "dist",
  ".DS_Store",
  ".vscode",
  ".idea",
  ".well-known",
  ".user.ini",
].join("\n");

export function SftpProfileModal({ isOpen, onClose, repoId, repoPath }: SftpProfileModalProps) {
  const { t } = useTranslation();
  const repos = useRepoStore((s) => s.repos);
  const {
    servers,
    editingProfile,
    saveProfile,
    duplicateProfile,
    deleteProfile,
    isServerModalOpen,
    setIsServerModalOpen,
    setEditingServer,
  } = useSftpStore();

  const [name, setName] = useState("");
  const [serverId, setServerId] = useState<string>("");
  const [remotePath, setRemotePath] = useState("/");
  const [localPath, setLocalPath] = useState("");
  const defaultRespectGitignore = useSettingsStore((s) => s.sftpRespectGitignore);
  const [respectGitignore, setRespectGitignore] = useState(defaultRespectGitignore);
  const [ignorePatterns, setIgnorePatterns] = useState(DEFAULT_IGNORE_PATTERNS);
  const [targetRepoId, setTargetRepoId] = useState<string | null>(repoId);
  const [isFolderBrowserOpen, setIsFolderBrowserOpen] = useState(false);
  const [isLocalFolderBrowserOpen, setIsLocalFolderBrowserOpen] = useState(false);

  const matchedRepo = repos.find((r) => r.id === (targetRepoId || repoId));
  const currentRepoPath = repoPath || matchedRepo?.path || "";

  useEffect(() => {
    if (editingProfile) {
      setRespectGitignore(editingProfile.respect_gitignore ?? defaultRespectGitignore);
      setName(editingProfile.name);
      setServerId(editingProfile.server_id || servers[0]?.id || "");
      setRemotePath(editingProfile.remote_path || "/");
      setLocalPath(editingProfile.local_path || "");
      setTargetRepoId(editingProfile.repo_id);
      const raw = editingProfile.ignore_patterns || DEFAULT_IGNORE_PATTERNS;
      const formatted = raw
        .split(/[\r\n,]+/)
        .map((p) => p.trim())
        .filter(Boolean)
        .join("\n");
      setIgnorePatterns(formatted);
    } else {
      setRespectGitignore(defaultRespectGitignore);
      setName("");
      setServerId(servers[0]?.id || "");
      setRemotePath("/");
      setLocalPath("");
      setTargetRepoId(repoId);
      setIgnorePatterns(DEFAULT_IGNORE_PATTERNS);
    }
    setIsFolderBrowserOpen(false);
    setIsLocalFolderBrowserOpen(false);
  }, [editingProfile, isOpen, repoId, servers, defaultRespectGitignore]);

  if (!isOpen) return null;

  const selectedServer = servers.find((s) => s.id === serverId);

  const handleBrowseLocal = () => {
    setIsLocalFolderBrowserOpen(true);
  };

  const buildProfileData = (): SftpProfile | null => {
    if (!selectedServer) return null;
    const now = new Date().toISOString();
    const cleanIgnore = ignorePatterns
      .split(/[\r\n,]+/)
      .map((p) => cleanRelPath(p))
      .filter(Boolean)
      .join("\n");

    const normalizedRemotePath = cleanPath(remotePath) || "/";

    const normalizedLocalPath = normalizeSftpLocalPath(currentRepoPath ?? "", localPath);

    return {
      id: editingProfile ? editingProfile.id : crypto.randomUUID(),
      server_id: selectedServer.id,
      repo_id: targetRepoId,
      name: name.trim() || `${selectedServer.name} (${normalizedRemotePath})`,
      remote_path: normalizedRemotePath,
      local_path: normalizedLocalPath,
      ignore_patterns: cleanIgnore,
      respect_gitignore: respectGitignore,
      created_at: editingProfile ? editingProfile.created_at : now,
      updated_at: now,

      // Populated server fields
      server_name: selectedServer.name,
      host: selectedServer.host,
      port: selectedServer.port,
      username: selectedServer.username,
      auth_type: selectedServer.auth_type,
      key_path: selectedServer.key_path,
      password: selectedServer.password,
      passphrase: selectedServer.passphrase,
    };
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const profile = buildProfileData();
    if (!profile) return;
    await saveProfile(profile);
    onClose();
  };

  const handleDelete = async () => {
    if (!editingProfile) return;
    const ok = await confirmAction({
      title: t("sftp.deleteProfileTitle", "Delete SFTP Profile"),
      description: t("sftp.confirmDelete", 'Delete SFTP profile "{{name}}"?', {
        name: editingProfile.name,
      }),
      confirmText: t("actions.delete", "Delete"),
      variant: "danger",
    });
    if (!ok) return;
    await deleteProfile(editingProfile.id);
    onClose();
  };

  const currentProfileData = buildProfileData();

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-200 select-none">
        <div className="relative w-full max-w-lg rounded-xl border border-border bg-card shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border/60 px-5 py-4 bg-muted/20">
            <div className="flex items-center gap-2.5">
              <div className="p-2 rounded-lg bg-primary/10 text-primary">
                <Folder className="size-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-foreground">
                  {editingProfile
                    ? t("sftp.editProfile", "Edit SFTP Folder Profile")
                    : t("sftp.newProfile", "New SFTP Folder Profile")}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {t("sftp.profileDesc", "Map a repository or folder to a target directory on an SFTP server")}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
            >
              <X className="size-4" />
            </button>
          </div>

          {/* Form Body */}
          <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
            {/* 1. Select Server */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="font-semibold text-foreground flex items-center gap-1.5">
                  <Server className="size-3.5 text-primary" />
                  <span>{t("sftp.targetServer", "SFTP Server")}</span>
                  <span className="text-destructive">*</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setEditingServer(null);
                    setIsServerModalOpen(true);
                  }}
                  className="flex items-center gap-1 text-[11px] text-primary hover:underline font-medium cursor-pointer"
                >
                  <Plus className="size-3" />
                  <span>{t("sftp.addNewServer", "Add New Server")}</span>
                </button>
              </div>

              {servers.length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-3 text-center space-y-2 bg-muted/20">
                  <p className="text-xs text-muted-foreground">
                    {t("sftp.noServersYet", "No servers configured yet. Please add a server connection first.")}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingServer(null);
                      setIsServerModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold shadow-xs"
                  >
                    <Plus className="size-3.5" />
                    <span>{t("sftp.addServer", "Add Server")}</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <select
                    required
                    value={serverId}
                    onChange={(e) => {
                      setServerId(e.target.value);
                      if (!name) {
                        const found = servers.find((s) => s.id === e.target.value);
                        if (found) setName(`${found.name} (${remotePath || "/"})`);
                      }
                    }}
                    className="flex-1 rounded-md border border-input bg-background px-3 py-2 text-xs text-foreground font-medium focus:outline-hidden focus:ring-1 focus:ring-primary cursor-pointer"
                  >
                    {servers.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.username}@{s.host}:{s.port})
                      </option>
                    ))}
                  </select>
                  {selectedServer && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingServer(selectedServer);
                        setIsServerModalOpen(true);
                      }}
                      className="p-2 rounded-md border border-input bg-background hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                      title={t("sftp.editServer", "Edit Server Connection")}
                    >
                      <Settings className="size-3.5" />
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 2. Profile Name */}
            <div>
              <label className="block font-medium text-foreground mb-1">
                {t("sftp.profileName", "Profile Name / Description")}
              </label>
              <input
                type="text"
                placeholder="e.g. Production Web Frontend, API Microservice"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
              />
            </div>

            {/* 3. Local Directory (Repository Subfolder) + Browse Button */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-medium text-foreground flex items-center gap-1.5">
                  <FolderGit2 className="size-3.5 text-primary" />
                  <span>{t("sftp.localPath", "Local Source Directory")}</span>
                </label>
                <span className="text-[10px] text-muted-foreground">
                  {t("sftp.localPathHint", "Subfolder in repository to sync (leave blank for repository root)")}
                </span>
              </div>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Folder className="absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    placeholder={
                      currentRepoPath
                        ? `e.g. dist, build, public (leave blank for ${getFileName(currentRepoPath) || "repo root"})`
                        : "e.g. dist, build, or leave blank for repo root"
                    }
                    value={localPath}
                    onChange={(e) => setLocalPath(e.target.value)}
                    className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleBrowseLocal}
                  disabled={!currentRepoPath}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-md border border-input bg-background hover:bg-accent text-xs font-medium text-foreground disabled:opacity-50 transition-colors shrink-0 shadow-2xs cursor-pointer"
                  title={t("sftp.browseLocal", "Browse local folder in repository...")}
                >
                  <FolderSearch className="size-3.5 text-primary" />
                  <span>{t("common.browse", "Browse...")}</span>
                </button>
              </div>
              {currentRepoPath && (
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono truncate">
                  <span className="text-[10px] uppercase font-semibold text-muted-foreground/80 tracking-wider">
                    {t("sftp.targetLocal", "Mapped Path")}:
                  </span>
                  <span className="text-foreground/90 font-medium truncate">
                    {getEffectiveLocalPath(currentRepoPath, localPath)}
                  </span>
                </div>
              )}
            </div>

            {/* 4. Remote Path + Browse Button */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-medium text-foreground">
                  {t("sftp.remotePath", "Remote Target Directory")}
                  <span className="text-destructive"> *</span>
                </label>
                <span className="text-[10px] text-muted-foreground">
                  {t("sftp.remotePathHint", "Destination folder on server")}
                </span>
              </div>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Folder className="absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
                  <input
                    type="text"
                    required
                    placeholder="e.g. /var/www/html or /home/ubuntu/project"
                    value={remotePath}
                    onChange={(e) => setRemotePath(e.target.value)}
                    className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setIsFolderBrowserOpen(true)}
                  disabled={!selectedServer}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-md border border-input bg-background hover:bg-accent text-xs font-medium text-foreground disabled:opacity-50 transition-colors shrink-0 shadow-2xs cursor-pointer"
                  title={t("sftp.browseRemote", "Browse remote directory on server...")}
                >
                  <FolderSearch className="size-3.5 text-primary" />
                  <span>{t("common.browse", "Browse...")}</span>
                </button>
              </div>
            </div>

            {/* 4. Scope: Global vs Repo Only */}
            <div className="rounded-lg border border-border/70 p-3 bg-muted/10 space-y-2">
              <label className="block font-medium text-foreground">
                {t("sftp.scopeTitle", "Profile Availability")}
              </label>
              <div className="flex items-center gap-4 text-xs">
                <label className="flex items-center gap-2 cursor-pointer text-muted-foreground hover:text-foreground">
                  <input
                    type="radio"
                    name="profile_scope"
                    checked={targetRepoId !== null}
                    onChange={() => setTargetRepoId(repoId)}
                    className="text-primary focus:ring-primary"
                  />
                  <FolderGit2 className="size-3.5 text-primary" />
                  <span>{t("sftp.currentRepoOnly", "Current Repository Only")}</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-muted-foreground hover:text-foreground">
                  <input
                    type="radio"
                    name="profile_scope"
                    checked={targetRepoId === null}
                    onChange={() => setTargetRepoId(null)}
                    className="text-primary focus:ring-primary"
                  />
                  <Globe className="size-3.5 text-emerald-500" />
                  <span>{t("sftp.globalAllRepos", "All Repositories (Global)")}</span>
                </label>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 rounded-lg border border-border/60 p-3">
              <div>
                <div id="profile-gitignore-label" className="font-medium text-foreground">
                  {t("sftp.respectGitignoreTitle", "Exclude files matched by .gitignore")}
                </div>
                <p id="profile-gitignore-hint" className="mt-1 text-xs text-muted-foreground">
                  {t("sftp.profileGitignoreHint", "Hide matching local and remote files from this profile's comparison. SFTP ignore patterns below always apply.")}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-labelledby="profile-gitignore-label"
                aria-describedby="profile-gitignore-hint"
                aria-checked={respectGitignore}
                onClick={() => setRespectGitignore(!respectGitignore)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-primary ${respectGitignore ? "bg-primary" : "bg-muted-foreground/30"}`}
              >
                <span className={`pointer-events-none inline-block size-5 rounded-full bg-background shadow-lg transition-transform ${respectGitignore ? "translate-x-5" : "translate-x-0"}`} />
              </button>
            </div>

            {/* 5. Ignore Patterns */}
            <div>
              <label className="block font-medium text-foreground mb-1">
                {t("sftp.ignorePatterns", "Ignore Patterns (one per line)")}
              </label>
              <textarea
                rows={5}
                value={ignorePatterns}
                onChange={(e) => setIgnorePatterns(e.target.value)}
                placeholder={DEFAULT_IGNORE_PATTERNS}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs font-mono focus:outline-hidden focus:ring-1 focus:ring-primary resize-y leading-relaxed"
              />
            </div>

            {/* Footer Actions */}
            <div className="flex items-center justify-between pt-3 border-t border-border/60">
              <div className="flex items-center gap-2">
                {editingProfile && (
                  <>
                    <button
                      type="button"
                      onClick={handleDelete}
                      className="px-3 py-1.5 rounded-md text-destructive hover:bg-destructive/10 text-xs font-medium transition-colors cursor-pointer"
                    >
                      {t("actions.delete", "Delete")}
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicateProfile(editingProfile)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background hover:bg-accent text-xs font-medium text-foreground transition-colors cursor-pointer"
                      title={t("sftp.duplicateThisProfile", "Duplicate to create new path profile")}
                    >
                      <Copy className="size-3.5 text-muted-foreground" />
                      <span>{t("actions.duplicate", "Duplicate")}</span>
                    </button>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-md border border-border bg-background hover:bg-muted text-foreground text-xs font-medium transition-colors cursor-pointer"
                >
                  {t("actions.cancel", "Cancel")}
                </button>
                <button
                  type="submit"
                  disabled={!selectedServer}
                  className="px-4 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium transition-colors shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {t("actions.save", "Save Profile")}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>

      {/* Remote Folder Browser Modal */}
      {isFolderBrowserOpen && currentProfileData && (
        <SftpFolderBrowserModal
          isOpen={isFolderBrowserOpen}
          profile={currentProfileData}
          initialPath={remotePath}
          onClose={() => setIsFolderBrowserOpen(false)}
          onSelect={(selected) => {
            setRemotePath(selected);
            setIsFolderBrowserOpen(false);
          }}
        />
      )}

      {/* Local Folder Browser Modal */}
      {isLocalFolderBrowserOpen && currentRepoPath && (
        <SftpLocalFolderBrowserModal
          isOpen={isLocalFolderBrowserOpen}
          repoPath={currentRepoPath}
          initialPath={localPath}
          onClose={() => setIsLocalFolderBrowserOpen(false)}
          onSelect={(selected) => {
            setLocalPath(selected);
            setIsLocalFolderBrowserOpen(false);
          }}
        />
      )}

      {/* Add / Edit Server Modal */}
      {isServerModalOpen && (
        <SftpServerModal
          isOpen={isServerModalOpen}
          onClose={() => setIsServerModalOpen(false)}
          onSaved={(newSrv: SftpServer) => {
            setServerId(newSrv.id);
          }}
        />
      )}
    </>
  );
}
