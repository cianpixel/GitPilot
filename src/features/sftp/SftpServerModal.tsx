import { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  X,
  Server,
  Key,
  Lock,
  CheckCircle,
  AlertCircle,
  Loader2,
} from "lucide-react";
import type { SftpServer, SftpAuthType } from "@/lib/ipc";
import { confirmAction } from "@/lib/confirm";
import { useSftpStore } from "./store";

interface SftpServerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: (savedServer: SftpServer) => void;
}

export function SftpServerModal({ isOpen, onClose, onSaved }: SftpServerModalProps) {
  const { t } = useTranslation();
  const { editingServer, saveServer, deleteServer, testServerConnection, isConnecting } =
    useSftpStore();

  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState(22);
  const [username, setUsername] = useState("");
  const [authType, setAuthType] = useState<SftpAuthType>("password");
  const [password, setPassword] = useState("");
  const [keyPath, setKeyPath] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(
    null,
  );

  useEffect(() => {
    if (editingServer) {
      setName(editingServer.name);
      setHost(editingServer.host);
      setPort(editingServer.port);
      setUsername(editingServer.username);
      setAuthType(editingServer.auth_type);
      setPassword(editingServer.password || "");
      setKeyPath(editingServer.key_path || "");
      setPassphrase(editingServer.passphrase || "");
    } else {
      setName("");
      setHost("");
      setPort(22);
      setUsername("");
      setAuthType("password");
      setPassword("");
      setKeyPath("");
      setPassphrase("");
    }
    setTestResult(null);
  }, [editingServer, isOpen]);

  if (!isOpen) return null;

  const buildServerData = (): SftpServer => {
    const now = new Date().toISOString();
    return {
      id: editingServer ? editingServer.id : crypto.randomUUID(),
      name: name.trim() || host.trim() || "SFTP Server",
      host: host.trim(),
      port: Number(port) || 22,
      username: username.trim(),
      auth_type: authType,
      password: password ? password : null,
      key_path: keyPath ? keyPath.trim() : null,
      passphrase: passphrase ? passphrase : null,
      created_at: editingServer ? editingServer.created_at : now,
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
    const srv = buildServerData();
    const ok = await testServerConnection(srv);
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
    const srv = buildServerData();
    await saveServer(srv);
    onSaved?.(srv);
    onClose();
  };

  const handleDelete = async () => {
    if (!editingServer) return;
    const ok = await confirmAction({
      title: t("sftp.deleteServerTitle", "Delete SFTP Server"),
      description: t(
        "sftp.confirmDeleteServer",
        'Delete server "{{name}}"? All associated folder profiles will also be deleted.',
        { name: editingServer.name }
      ),
      confirmText: t("actions.delete", "Delete"),
      variant: "danger",
    });
    if (!ok) return;
    await deleteServer(editingServer.id);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 animate-in fade-in duration-200 select-none">
      <div className="relative w-full max-w-md rounded-xl border border-border bg-card shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border/60 px-5 py-4 bg-muted/20">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-primary/10 text-primary">
              <Server className="size-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">
                {editingServer
                  ? t("sftp.editServer", "Edit SFTP Server")
                  : t("sftp.newServer", "Add SFTP Server")}
              </h2>
              <p className="text-xs text-muted-foreground">
                {t("sftp.serverDesc", "Manage server credentials & SSH connection")}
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
              {t("sftp.serverName", "Server Name / Label")}
            </label>
            <input
              type="text"
              placeholder="e.g. Production VPS, AWS EC2 Staging"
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
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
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
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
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
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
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
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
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
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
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
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus:outline-hidden focus:ring-1 focus:ring-primary font-mono"
                />
              </div>
            </div>
          )}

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
              {editingServer && (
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
                <span>{t("sftp.testConnection", "Test")}</span>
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
                {t("actions.save", "Save Server")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
