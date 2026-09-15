import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { X, Server, Key, Lock, Folder, CheckCircle, AlertCircle, Loader2 } from "lucide-react";
import type { SftpProfile, SftpAuthType } from "@/lib/ipc";
import { confirmAction } from "@/lib/confirm";
import { useSftpStore } from "./store";

interface SftpProfileModalProps {
  repoId: string | null;
  isOpen: boolean;
  onClose: () => void;
}

export function SftpProfileModal({ repoId, isOpen, onClose }: SftpProfileModalProps) {
  const { t } = useTranslation();
  const { editingProfile, saveProfile, deleteProfile, testConnection, isConnecting } =
    useSftpStore();

  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState("");
  const [authType, setAuthType] = useState<SftpAuthType>("password");
  const [password, setPassword] = useState("");
  const [keyPath, setKeyPath] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [remotePath, setRemotePath] = useState("/");
  const [ignorePatterns, setIgnorePatterns] = useState(
    ".git,node_modules,target,dist,.DS_Store,.vscode,.idea",
  );
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(
    null,
  );

  useEffect(() => {
    if (editingProfile) {
      setName(editingProfile.name);
      setHost(editingProfile.host);
      setPort(editingProfile.port);
      setUsername(editingProfile.username);
      setAuthType(editingProfile.auth_type);
      setPassword(editingProfile.password || "");
      setKeyPath(editingProfile.key_path || "");
      setPassphrase(editingProfile.passphrase || "");
      setRemotePath(editingProfile.remote_path || "/");
      setIgnorePatterns(
        editingProfile.ignore_patterns ||
          ".git,node_modules,target,dist,.DS_Store,.vscode,.idea",
      );
    } else {
      setName("");
      setHost("");
      setPort(22);
      setUsername("");
      setAuthType("password");
      setPassword("");
      setKeyPath("");
      setPassphrase("");
      setRemotePath("/");
      setIgnorePatterns(".git,node_modules,target,dist,.DS_Store,.vscode,.idea");
    }
    setTestResult(null);
  }, [editingProfile, isOpen]);

  if (!isOpen) return null;

  const buildProfileData = (): SftpProfile => {
    const now = new Date().toISOString();
    return {
      id: editingProfile ? editingProfile.id : crypto.randomUUID(),
      repo_id: repoId,
      name: name.trim() || host.trim() || "SFTP Server",
      host: host.trim(),
      port: Number(port) || 22,
      username: username.trim(),
      auth_type: authType,
      password: password ? password : null,
      key_path: keyPath ? keyPath.trim() : null,
      passphrase: passphrase ? passphrase : null,
      remote_path: remotePath.trim() || "/",
      ignore_patterns: ignorePatterns.trim(),
      created_at: editingProfile ? editingProfile.created_at : now,
      updated_at: now,
    };
  };

  const handleTest = async () => {
    if (!host || !username) {
      setTestResult({
        success: false,
        message: t("sftp.enterHostAndUser", "Please enter Host and Username"),
      });
      return;
    }
    const profile = buildProfileData();
    const ok = await testConnection(profile);
    setTestResult({
      success: ok,
      message: ok
        ? t("sftp.connectedSuccess", "Connected successfully!")
        : t("sftp.connectedFailed", "Connection failed. Please check credentials."),
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!host || !username) return;
    const profile = buildProfileData();
    await saveProfile(profile);
    onClose();
  };

  const handleDelete = async () => {
    if (!editingProfile) return;
    const ok = await confirmAction({
      title: t("sftp.deleteProfileTitle", "Delete SFTP Profile"),
      description: t("sftp.confirmDelete", 'Delete SFTP profile "{{name}}"?', { name: editingProfile.name }),
      confirmText: t("actions.delete", "Delete"),
      variant: "danger",
    });
    if (!ok) return;
    await deleteProfile(editingProfile.id);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg rounded-xl border border-border bg-card shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/60 px-5 py-4 bg-muted/20">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              <Server className="size-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                {editingProfile
                  ? t("sftp.editProfile", "Edit SFTP Profile")
                  : t("sftp.newProfile", "New SFTP Profile")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {t("sftp.profileDesc", "Configure SSH / SFTP remote server credentials")}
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
          <div>
            <label className="block font-medium text-foreground mb-1">
              {t("sftp.profileName", "Profile Name")}
            </label>
            <input
              type="text"
              placeholder="e.g. Production Web Server, Staging VPS"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="block font-medium text-foreground mb-1">
                {t("sftp.host", "Host / IP")} <span className="text-destructive">*</span>
              </label>
              <input
                type="text"
                required
                placeholder="e.g. 192.168.1.100 or server.domain.com"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label className="block font-medium text-foreground mb-1">
                {t("sftp.port", "Port")}
              </label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-foreground mb-1">
              {t("sftp.username", "Username")} <span className="text-destructive">*</span>
            </label>
            <input
              type="text"
              required
              placeholder="e.g. root, ubuntu, deploy"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* Auth Method */}
          <div className="space-y-2">
            <label className="block font-medium text-foreground">
              {t("sftp.authMethod", "Authentication Method")}
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setAuthType("password")}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  authType === "password"
                    ? "border-primary bg-primary/10 text-primary font-semibold"
                    : "border-border bg-background hover:bg-muted text-muted-foreground"
                }`}
              >
                <Lock className="size-3.5" />
                <span>{t("sftp.password", "Password")}</span>
              </button>
              <button
                type="button"
                onClick={() => setAuthType("private_key")}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  authType === "private_key"
                    ? "border-primary bg-primary/10 text-primary font-semibold"
                    : "border-border bg-background hover:bg-muted text-muted-foreground"
                }`}
              >
                <Key className="size-3.5" />
                <span>{t("sftp.privateKey", "SSH Private Key")}</span>
              </button>
            </div>
          </div>

          {authType === "password" ? (
            <div>
              <label className="block font-medium text-foreground mb-1">
                {t("sftp.password", "Password")}
              </label>
              <input
                type="password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block font-medium text-foreground mb-1">
                  {t("sftp.keyPath", "Private Key Path")} <span className="text-destructive">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. C:/Users/name/.ssh/id_rsa or /home/user/.ssh/id_ed25519"
                  value={keyPath}
                  onChange={(e) => setKeyPath(e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
                />
              </div>
              <div>
                <label className="block font-medium text-foreground mb-1">
                  {t("sftp.passphrase", "Passphrase (optional)")}
                </label>
                <input
                  type="password"
                  placeholder="Leave empty if no passphrase"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>
          )}

          <div>
            <label className="block font-medium text-foreground mb-1">
              {t("sftp.remotePath", "Remote Base Directory")}
            </label>
            <div className="relative">
              <Folder className="absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
              <input
                type="text"
                placeholder="e.g. /var/www/html or /home/ubuntu/app"
                value={remotePath}
                onChange={(e) => setRemotePath(e.target.value)}
                className="w-full rounded-md border border-input bg-background pl-8 pr-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-foreground mb-1">
              {t("sftp.ignorePatterns", "Ignore Patterns (comma separated)")}
            </label>
            <input
              type="text"
              value={ignorePatterns}
              onChange={(e) => setIgnorePatterns(e.target.value)}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs font-mono focus:outline-hidden focus:ring-1 focus:ring-primary"
            />
          </div>

          {/* Test result feedback */}
          {testResult && (
            <div
              className={`p-2.5 rounded-lg border flex items-center gap-2 ${
                testResult.success
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500"
                  : "bg-destructive/10 border-destructive/30 text-destructive"
              }`}
            >
              {testResult.success ? (
                <CheckCircle className="size-4 shrink-0" />
              ) : (
                <AlertCircle className="size-4 shrink-0" />
              )}
              <span className="text-xs font-medium">{testResult.message}</span>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-between pt-3 border-t border-border/60">
            <div>
              {editingProfile && (
                <button
                  type="button"
                  onClick={handleDelete}
                  className="px-3 py-1.5 rounded-md text-destructive hover:bg-destructive/10 text-xs font-medium transition-colors cursor-pointer"
                >
                  {t("actions.delete", "Delete")}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isConnecting}
                onClick={handleTest}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-background hover:bg-muted text-foreground text-xs font-medium transition-colors cursor-pointer"
              >
                {isConnecting ? (
                  <Loader2 className="size-3.5 animate-spin text-primary" />
                ) : (
                  <Server className="size-3.5 text-muted-foreground" />
                )}
                <span>{t("sftp.testConnection", "Test Connection")}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-md border border-border bg-background hover:bg-muted text-foreground text-xs font-medium transition-colors cursor-pointer"
              >
                {t("actions.cancel", "Cancel")}
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium transition-colors shadow-xs cursor-pointer"
              >
                {t("actions.save", "Save")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
