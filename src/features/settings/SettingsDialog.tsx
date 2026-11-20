import { useEffect, useRef, useState, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Settings,
  X,
  Sparkles,
  Eye,
  EyeOff,
  UserCircle2,
  ChevronRight,
  Palette,
  Archive,
  Server,
  Sun,
  Moon,
  Monitor,
  Check,
  Cpu,
  MousePointer2,
  TextCursor,
  Hand,
  CheckSquare,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useThemeStore } from "@/app/theme";
import { useGitIdentityStore } from "@/features/identities/store";
import { GitIdentityManagerDialog } from "@/features/identities/GitIdentityManagerDialog";
import { BackupSettingsSection } from "@/features/settings/BackupSettingsSection";
import { SftpSettingsSection } from "@/features/settings/SftpSettingsSection";
import { useSftpStore } from "@/features/sftp/store";
import { useSettingsStore } from "@/app/settings";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { useAppVersion } from "@/lib/version";

interface Props {
  open: boolean;
  onClose: () => void;
}

type SettingsTab = "appearance" | "identities" | "sftp" | "ai" | "backup";

interface ProviderConfig {
  id: string;
  label: string;
  defaultModel: string;
  defaultBaseUrl: string;
  keyPlaceholder: string;
  /** True if the provider has a no-cost tier suitable for personal use. */
  free: boolean;
  /** Short human-readable note shown under the selected free option,
   *  pointing at where to grab an API key and what the limits are. */
  freeNote?: string;
}

const PROVIDERS: readonly ProviderConfig[] = [
  {
    id: "openai",
    label: "OpenAI",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyPlaceholder: "sk-…",
    free: false,
  },
  {
    id: "openai_compatible",
    label: "OpenAI Compatible",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyPlaceholder: "sk-…",
    free: false,
  },
  {
    id: "anthropic",
    label: "Anthropic",
    defaultModel: "claude-3-5-sonnet-20241022",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    keyPlaceholder: "sk-ant-…",
    free: false,
  },
  {
    id: "gemini",
    label: "Google Gemini",
    defaultModel: "gemini-2.5-flash",
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    keyPlaceholder: "AIza…",
    free: true,
    freeNote: "aistudio.google.com — 15 RPM, 1M TPM, 1.5K RPD",
  },
  {
    id: "groq",
    label: "Groq (free tier)",
    defaultModel: "llama-3.3-70b-versatile",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    keyPlaceholder: "gsk_…",
    free: true,
    freeNote: "console.groq.com — 30 RPM, no credit card",
  },
  {
    id: "openrouter",
    label: "OpenRouter (free models)",
    defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-…",
    free: true,
    freeNote: "openrouter.ai — 50 free req/day",
  },
  {
    id: "ollama",
    label: "Ollama (local)",
    defaultModel: "qwen2.5-coder:7b",
    defaultBaseUrl: "http://localhost:11434",
    keyPlaceholder: "",
    free: true,
    freeNote: "local — no limits",
  },
];

export const DEFAULT_USER_AGENT =
  "User-Agent: codex_cli_rs/0.100.0 (Windows 11.0.26100; x86_64) WindowsTerminal";

interface ProviderFormState {
  model: string;
  baseUrl: string;
  apiKey: string;
  hasApiKey: boolean;
  userAgentEnabled: boolean;
  userAgent: string;
  apiType: string;
  fromDb: boolean;
}

function freshProviderState(p: ProviderConfig): ProviderFormState {
  return {
    model: p.defaultModel,
    baseUrl: p.defaultBaseUrl,
    apiKey: "",
    hasApiKey: false,
    userAgentEnabled: true,
    userAgent: DEFAULT_USER_AGENT,
    apiType: "chat_completions",
    fromDb: false,
  };
}

export function SettingsDialog({ open, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const appVersion = useAppVersion();
  const [activeTab, setActiveTab] = useState<SettingsTab>("appearance");
  const sftpServers = useSftpStore((s) => s.servers);
  const sftpServerCount = sftpServers.length;
  const loadSftpServers = useSftpStore((s) => s.loadServers);
  const customCursors = useSettingsStore((s) => s.customCursors);
  const setCustomCursors = useSettingsStore((s) => s.setCustomCursors);
  const explorerShowCheckboxes = useSettingsStore((s) => s.explorerShowCheckboxes);
  const setExplorerShowCheckboxes = useSettingsStore((s) => s.setExplorerShowCheckboxes);
  const sftpRemoteTreeShowCheckboxes = useSettingsStore((s) => s.sftpRemoteTreeShowCheckboxes);
  const setSftpRemoteTreeShowCheckboxes = useSettingsStore((s) => s.setSftpRemoteTreeShowCheckboxes);
  const browseUninitialized = useSettingsStore((s) => s.browseUninitialized);
  const setBrowseUninitialized = useSettingsStore((s) => s.setBrowseUninitialized);

  // AI State
  const [provider, setProvider] = useState<string>("");
  const [formByProvider, setFormByProvider] = useState<
    Record<string, ProviderFormState>
  >({});
  const formByProviderRef = useRef(formByProvider);
  formByProviderRef.current = formByProvider;
  const [showKeyByProvider, setShowKeyByProvider] = useState<
    Record<string, boolean>
  >({});
  const [maxDiffChars, setMaxDiffChars] = useState<number>(16384);
  const [styleLearningEnabled, setStyleLearningEnabled] = useState(true);
  // Seeded from the backend's `defaults` block the moment settings load,
  // so the initial render matches what Rust will actually use.
  const [styleHistoryCount, setStyleHistoryCount] = useState<number>(0);
  const [styleHistoryBounds, setStyleHistoryBounds] = useState<{
    min: number;
    max: number;
  }>({ min: 1, max: 50 });
  const [styleIncludeBodies, setStyleIncludeBodies] = useState(true);
  // Diff payload shape. `diffContextLines` = unchanged lines kept around
  // each change (0 = changed lines only). `diffMaxNewFileLines` caps how
  // much of a brand-new file is dumped into the prompt (0 = no cap).
  const [diffContextLines, setDiffContextLines] = useState<number>(0);
  const [diffContextBounds, setDiffContextBounds] = useState<{
    min: number;
    max: number;
  }>({ min: 0, max: 20 });
  const [diffMaxNewFileLines, setDiffMaxNewFileLines] = useState<number>(0);
  const [diffMaxNewFileLinesMax, setDiffMaxNewFileLinesMax] = useState(5000);
  const [commitMessageLanguage, setCommitMessageLanguage] = useState<string>(
    "auto",
  );
  const [saving, setSaving] = useState(false);
  const [justSavedByProvider, setJustSavedByProvider] = useState<
    Record<string, boolean>
  >({});
  const [loaded, setLoaded] = useState(false);

  // Appearance & Identity State
  const themeMode = useThemeStore((s) => s.mode);
  const setTheme = useThemeStore((s) => s.set);
  const identities = useGitIdentityStore((s) => s.identities);
  const identityCount = identities.length;
  const loadIdentities = useGitIdentityStore((s) => s.load);
  const [managerOpen, setManagerOpen] = useState(false);

  useEffect(() => {
    if (open) {
      loadIdentities();
      loadSftpServers();
    }
  }, [open, loadIdentities, loadSftpServers]);

  const reloadAiSettings = useCallback(async () => {
    try {
      const bundle = await ipc.ai.listSettings();
      const initialProvider =
        bundle.active_provider ?? bundle.providers[0]?.provider ?? "";
      const next: Record<string, ProviderFormState> = {};
      const defaultUa = bundle.defaults?.default_user_agent ?? DEFAULT_USER_AGENT;
      for (const row of bundle.providers) {
        const match = PROVIDERS.find((p) => p.id === row.provider);
        next[row.provider] = {
          model: row.model || match?.defaultModel || "",
          baseUrl: row.base_url ?? match?.defaultBaseUrl ?? "",
          apiKey: "",
          hasApiKey: row.has_api_key,
          userAgentEnabled: row.user_agent_enabled ?? true,
          userAgent: row.user_agent ?? defaultUa,
          apiType: row.api_type || "chat_completions",
          fromDb: true,
        };
      }
      for (const p of PROVIDERS) {
        if (!next[p.id]) {
          next[p.id] = freshProviderState(p);
        }
      }
      setProvider(initialProvider);
      setFormByProvider(next);
      // The backend owns the canonical bounds and default. Adopt them
      // before touching any per-field fallback below so the two can never
      // disagree.
      const fallbackHistory = bundle.defaults?.style_history_count ?? 5;
      setStyleHistoryBounds({
        min: bundle.defaults?.style_history_min ?? 1,
        max: bundle.defaults?.style_history_max ?? 50,
      });
      const fallbackContext = bundle.defaults?.diff_context_lines ?? 3;
      setDiffContextBounds({
        min: bundle.defaults?.diff_context_lines_min ?? 0,
        max: bundle.defaults?.diff_context_lines_max ?? 20,
      });
      setDiffMaxNewFileLinesMax(
        bundle.defaults?.diff_max_new_file_lines_max ?? 5000,
      );
      const activeRow = bundle.providers.find(
        (r) => r.provider === initialProvider,
      );
      if (activeRow) {
        setMaxDiffChars(activeRow.max_diff_chars);
        setStyleLearningEnabled(activeRow.style_learning_enabled);
        setStyleHistoryCount(activeRow.style_history_count ?? fallbackHistory);
        setStyleIncludeBodies(activeRow.style_include_bodies ?? true);
        setDiffContextLines(activeRow.diff_context_lines ?? fallbackContext);
        setDiffMaxNewFileLines(
          activeRow.diff_max_new_file_lines ??
            bundle.defaults?.diff_max_new_file_lines ??
            0,
        );
        setCommitMessageLanguage(activeRow.commit_message_language ?? "auto");
      } else {
        setStyleHistoryCount(fallbackHistory);
        setDiffContextLines(fallbackContext);
      }
      setLoaded(true);
    } catch (e) {
      notify.error(e);
    }
  }, []);

  // Initial DB load on dialog open
  useEffect(() => {
    if (!open) {
      setLoaded(false);
      return;
    }
    void reloadAiSettings();
  }, [open, reloadAiSettings]);

  const handleImportSuccess = useCallback(() => {
    loadIdentities();
    loadSftpServers();
    void reloadAiSettings();
  }, [loadIdentities, loadSftpServers, reloadAiSettings]);

  // Esc closes the dialog
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !managerOpen) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, managerOpen]);

  // Safety net for unseeded provider
  useEffect(() => {
    if (!loaded) return;
    if (!provider) return;
    if (formByProviderRef.current[provider]) return;
    const match = PROVIDERS.find((p) => p.id === provider);
    if (!match) return;
    setFormByProvider((prev) => ({
      ...prev,
      [provider]: freshProviderState(match),
    }));
  }, [provider, loaded]);

  // Probe keyring for saved key state
  useEffect(() => {
    if (!loaded) return;
    if (!provider) return;
    const existing = formByProviderRef.current[provider];
    if (existing && existing.hasApiKey) return;
    let cancelled = false;
    ipc.ai
      .hasApiKey(provider)
      .then((v) => {
        if (cancelled) return;
        setFormByProvider((prev) => {
          const cur = prev[provider];
          if (!cur) return prev;
          if (cur.hasApiKey === v) return prev;
          return { ...prev, [provider]: { ...cur, hasApiKey: v } };
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [provider, loaded]);

  const activeProvider =
    PROVIDERS.find((p) => p.id === provider) ?? PROVIDERS[0];
  const form = provider ? formByProvider[provider] : undefined;
  const showKey = provider ? !!showKeyByProvider[provider] : false;
  const justSaved = provider ? !!justSavedByProvider[provider] : false;

  function updateForm(patch: Partial<ProviderFormState>) {
    if (!provider) return;
    setFormByProvider((prev) => {
      const cur =
        prev[provider] ??
        (activeProvider ? freshProviderState(activeProvider) : null);
      if (!cur) return prev;
      return { ...prev, [provider]: { ...cur, ...patch } };
    });
  }

  function setShowKey(v: boolean) {
    if (!provider) return;
    setShowKeyByProvider((prev) => ({ ...prev, [provider]: v }));
  }

  const canSaveAndWarn =
    provider === "ollama" ||
    !!(form?.apiKey.trim() || form?.hasApiKey);

  async function saveAiSettings() {
    if (!provider || !loaded || !form) return;
    const trimmedKey = form.apiKey.trim();
    setSaving(true);
    setJustSavedByProvider((prev) => ({ ...prev, [provider]: false }));
    try {
      await ipc.ai.setSettings({
        provider,
        model: form.model.trim(),
        base_url: form.baseUrl.trim() || null,
        api_key: trimmedKey || null,
        style_learning_enabled: styleLearningEnabled,
        max_diff_chars: maxDiffChars,
        style_history_count: styleHistoryCount,
        style_include_bodies: styleIncludeBodies,
        diff_context_lines: diffContextLines,
        diff_max_new_file_lines: diffMaxNewFileLines,
        commit_message_language:
          commitMessageLanguage === "auto" ? null : commitMessageLanguage,
        user_agent_enabled: form.userAgentEnabled,
        user_agent: form.userAgent.trim() || null,
        api_type: form.apiType,
        make_active: true,
      });
      notify.success(t("settings.ai.saved", "AI settings saved"));
      updateForm({
        fromDb: true,
        apiKey: trimmedKey ? "" : form.apiKey,
        hasApiKey: trimmedKey ? true : form.hasApiKey,
      });
      setJustSavedByProvider((prev) => ({ ...prev, [provider]: true }));
      window.setTimeout(
        () =>
          setJustSavedByProvider((prev) => ({
            ...prev,
            [provider]: false,
          })),
        1500,
      );
    } catch (e) {
      notify.error(e);
    } finally {
      setSaving(false);
    }
  }

  const tabsConfig = [
    {
      id: "appearance" as const,
      label: t("settings.appearance.title", "Appearance"),
      icon: Palette,
      subtitle: t("settings.appearance.subtitle", "Theme & display preferences"),
    },
    {
      id: "identities" as const,
      label: t("settings.identities.title", "Git Identities"),
      icon: UserCircle2,
      subtitle: t("settings.identities.subtitle", "Author profiles & credentials"),
      badge: identityCount > 0 ? identityCount : undefined,
    },
    {
      id: "sftp" as const,
      label: t("sftp.title", "SFTP Sync"),
      icon: Server,
      subtitle: t("sftp.tabSubtitle", "Remote servers, compare & transfer options"),
      badge: sftpServerCount > 0 ? sftpServerCount : undefined,
    },
    {
      id: "ai" as const,
      label: t("settings.ai.title", "AI Commit Messages"),
      icon: Sparkles,
      subtitle: t("settings.ai.subtitle", "LLM providers, models & keys"),
    },
    {
      id: "backup" as const,
      label: t("settings.backup.sectionTitle", "Backup & Restore"),
      icon: Archive,
      subtitle: t("settings.backup.subtitle", "Export & import workspace data"),
    },
  ];

  const handleClose = () => {
    setManagerOpen(false);
    onClose();
  };

  useEffect(() => {
    if (!open) {
      setManagerOpen(false);
    }
  }, [open]);

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            key="settings-dialog"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            onClick={handleClose}
          >
            <motion.div
              className="flex h-[600px] max-h-[90vh] w-[880px] max-w-[96vw] overflow-hidden rounded-xl border border-border bg-card shadow-2xl"
              initial={{ scale: 0.97, opacity: 0, y: 6 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.97, opacity: 0, y: 6 }}
              transition={{ duration: 0.15, ease: "easeOut" }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Left Sidebar Tabs */}
              <div className="flex w-60 shrink-0 flex-col border-r border-border bg-muted/20">
                {/* Header */}
                <div className="flex h-16 shrink-0 items-center gap-3 border-b border-border/70 px-4 bg-muted/30">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Settings className="size-4.5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-semibold text-foreground truncate leading-tight">
                      {t("settings.title", "Settings")}
                    </h2>
                    <p className="text-[11px] text-muted-foreground truncate">
                      {t("settings.preferencesSubtitle", "GitPilot Preferences")}
                    </p>
                  </div>
                </div>

                {/* Vertical Tab List */}
                <nav className="flex-1 space-y-1 overflow-y-auto p-2 scrollbar-none">
                  {tabsConfig.map((tab) => {
                    const Icon = tab.icon;
                    const isActive = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setActiveTab(tab.id)}
                        className={cn(
                          "group relative flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-all duration-150 cursor-pointer",
                          isActive
                            ? "bg-accent text-foreground font-medium shadow-2xs"
                            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                        )}
                      >
                        {isActive && (
                          <div className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-foreground" />
                        )}
                        <Icon
                          className={cn(
                            "size-4.5 shrink-0 transition-colors",
                            isActive
                              ? "text-foreground"
                              : "text-muted-foreground group-hover:text-foreground"
                          )}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-xs font-medium">
                              {tab.label}
                            </span>
                            {tab.badge !== undefined && (
                              <span
                                className={cn(
                                  "rounded-full px-1.5 py-0.2 text-[10px] font-semibold tabular-nums",
                                  isActive
                                    ? "bg-foreground/15 text-foreground"
                                    : "bg-muted text-muted-foreground"
                                )}
                              >
                                {tab.badge}
                              </span>
                            )}
                          </div>
                          <p
                            className={cn(
                              "truncate text-[10px] leading-normal",
                              isActive
                                ? "text-muted-foreground"
                                : "text-muted-foreground/70"
                            )}
                          >
                            {tab.subtitle}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </nav>

                {/* Footer Info */}
                <div className="border-t border-border/70 p-3 text-[11px] text-muted-foreground/60 flex items-center justify-between">
                  <span>GitPilot v{appVersion}</span>
                  <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded font-mono">
                    Tauri
                  </span>
                </div>
              </div>

              {/* Right Content Area */}
              <div className="flex flex-1 flex-col min-w-0 bg-card">
                {/* Top Bar with Title & Close Button */}
                <div className="flex h-16 shrink-0 items-center justify-between border-b border-border/70 px-6">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-foreground">
                      {tabsConfig.find((t) => t.id === activeTab)?.label}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {tabsConfig.find((t) => t.id === activeTab)?.subtitle}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
                    aria-label="Close"
                  >
                    <X className="size-4" />
                  </button>
                </div>

                {/* Scrollable Tab Body */}
                <div className="flex-1 overflow-y-auto p-6 scrollbar-thin">
                  <AnimatePresence mode="wait">
                    {/* TAB 1: APPEARANCE */}
                    {activeTab === "appearance" && (
                      <motion.div
                        key="tab-appearance"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.15 }}
                        className="space-y-6"
                      >
                        {/* Theme Section */}
                        <div className="space-y-3">
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              {t("settings.appearance.theme", "Theme")}
                            </h4>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {t(
                                "settings.appearance.themeHint",
                                "Select your preferred color theme or match system settings."
                              )}
                            </p>
                          </div>

                          <div className="grid grid-cols-3 gap-3">
                            {[
                              {
                                id: "light" as const,
                                label: t("settings.appearance.light", "Light"),
                                icon: Sun,
                                desc: t("settings.appearance.lightDesc", "Clean and bright interface"),
                              },
                              {
                                id: "dark" as const,
                                label: t("settings.appearance.dark", "Dark"),
                                icon: Moon,
                                desc: t("settings.appearance.darkDesc", "Easy on the eyes at night"),
                              },
                              {
                                id: "system" as const,
                                label: t("settings.appearance.system", "System"),
                                icon: Monitor,
                                desc: t("settings.appearance.systemDesc", "Follow OS light/dark schedule"),
                              },
                            ].map((item) => {
                              const Icon = item.icon;
                              const isSelected = themeMode === item.id;
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => setTheme(item.id)}
                                  className={cn(
                                    "relative flex flex-col items-start gap-2.5 rounded-xl border p-4 text-left transition-all cursor-pointer",
                                    isSelected
                                      ? "border-foreground/50 bg-accent/60 ring-1 ring-foreground/20 shadow-xs"
                                      : "border-border bg-muted/20 hover:bg-muted/40 hover:border-border/80"
                                  )}
                                >
                                  {isSelected && (
                                    <div className="absolute right-3 top-3 flex size-4.5 items-center justify-center rounded-full bg-foreground text-background">
                                      <Check className="size-3 stroke-3" />
                                    </div>
                                  )}
                                  <div
                                    className={cn(
                                      "flex size-8 items-center justify-center rounded-lg",
                                      isSelected
                                        ? "bg-foreground text-background"
                                        : "bg-muted text-muted-foreground"
                                    )}
                                  >
                                    <Icon className="size-4" />
                                  </div>
                                  <div>
                                    <span className="text-sm font-semibold block text-foreground">
                                      {item.label}
                                    </span>
                                    <span className="text-[11px] text-muted-foreground line-clamp-1">
                                      {item.desc}
                                    </span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Language Section */}
                        <div className="space-y-3 pt-4 border-t border-border/70">
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              {t("settings.language", "Language")}
                            </h4>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {t(
                                "settings.languageHint",
                                "Choose interface language for GitPilot."
                              )}
                            </p>
                          </div>

                          <div className="grid grid-cols-2 gap-3">
                            {[
                              {
                                code: "vi",
                                title: "Tiếng Việt",
                                subtitle: "Vietnamese",
                                flag: "🇻🇳",
                              },
                              {
                                code: "en",
                                title: "English",
                                subtitle: "United States",
                                flag: "🇺🇸",
                              },
                            ].map((lang) => {
                              const isSelected = i18n.language.startsWith(lang.code);
                              return (
                                <button
                                  key={lang.code}
                                  type="button"
                                  onClick={() => i18n.changeLanguage(lang.code)}
                                  className={cn(
                                    "relative flex items-center gap-3.5 rounded-xl border p-3.5 text-left transition-all cursor-pointer",
                                    isSelected
                                      ? "border-foreground/50 bg-accent/60 ring-1 ring-foreground/20 shadow-xs"
                                      : "border-border bg-muted/20 hover:bg-muted/40 hover:border-border/80"
                                  )}
                                >
                                  <span className="text-2xl">{lang.flag}</span>
                                  <div className="min-w-0 flex-1">
                                    <div className="text-xs font-semibold text-foreground">
                                      {lang.title}
                                    </div>
                                    <div className="text-[11px] text-muted-foreground">
                                      {lang.subtitle}
                                    </div>
                                  </div>
                                  {isSelected && (
                                    <div className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
                                      <Check className="size-3 stroke-3" />
                                    </div>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Custom Cursor Section */}
                        <div className="space-y-3 pt-4 border-t border-border/70">
                          <div className="flex items-center justify-between gap-4">
                            <div>
                              <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                                <MousePointer2 className="size-3.5 text-foreground" />
                                <span>{t("settings.appearance.customCursors", "Custom Cursors (High-Contrast)")}</span>
                              </h4>
                              <p className="text-xs text-muted-foreground mt-0.5 max-w-md">
                                {t(
                                  "settings.appearance.customCursorsHint",
                                  "Use handcrafted slender SVG cursors with high-contrast outlines to fix invisible/white cursor issues on Windows Light theme."
                                )}
                              </p>
                            </div>

                            {/* Toggle Switch */}
                            <button
                              type="button"
                              role="switch"
                              aria-checked={customCursors}
                              onClick={() => setCustomCursors(!customCursors)}
                              className={cn(
                                "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                                customCursors ? "bg-foreground" : "bg-muted-foreground/30"
                              )}
                            >
                              <span
                                className={cn(
                                  "pointer-events-none inline-block size-5 transform rounded-full bg-background shadow-lg ring-0 transition duration-200 ease-in-out",
                                  customCursors ? "translate-x-5" : "translate-x-0"
                                )}
                              />
                            </button>
                          </div>

                          {/* Interactive Cursor Demo Preview */}
                          <div className="grid grid-cols-2 gap-3 pt-1">
                            <div
                              className="group flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-muted/20 p-3.5 text-center cursor-text transition-all hover:bg-accent/40 hover:border-primary/40 select-none"
                              title={t("settings.appearance.cursorTextDemo", "Hover here to test text cursor")}
                            >
                              <div className="flex size-7 items-center justify-center rounded-lg bg-muted text-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                                <TextCursor className="size-4" />
                              </div>
                              <span className="text-[11px] font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                                {t("settings.appearance.cursorTextLabel", "Text (I-Beam)")}
                              </span>
                            </div>

                            <div
                              className="group flex flex-col items-center justify-center gap-2 rounded-xl border border-border bg-muted/20 p-3.5 text-center cursor-grab active:cursor-grabbing transition-all hover:bg-accent/40 hover:border-primary/40 select-none"
                              title={t("settings.appearance.cursorGrabDemo", "Hover & hold click to test grab cursor")}
                            >
                              <div className="flex size-7 items-center justify-center rounded-lg bg-muted text-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                                <Hand className="size-4" />
                              </div>
                              <span className="text-[11px] font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                                {t("settings.appearance.cursorGrabLabel", "Grab / Pan")}
                              </span>
                            </div>
                          </div>
                        </div>

                        {/* File Explorers & Tree Views Section */}
                        <div className="space-y-4 pt-4 border-t border-border/70">
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                              <CheckSquare className="size-3.5 text-primary" />
                              <span>{t("settings.appearance.explorers", "Explorers & Tree Views")}</span>
                            </h4>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {t(
                                "settings.appearance.explorersHint",
                                "Configure item selection and batch operation displays in tree explorers."
                              )}
                            </p>
                          </div>

                          <div className="space-y-3">
                            {/* File Explorer Checkboxes Toggle */}
                            <div className="flex items-center justify-between gap-4 p-3 rounded-xl border border-border/80 bg-card/40">
                              <div>
                                <span className="text-xs font-semibold text-foreground block">
                                  {t("editor.checkboxesTitle", "Project Explorer Checkboxes")}
                                </span>
                                <span className="text-[11px] text-muted-foreground block mt-0.5">
                                  {t("editor.checkboxesHint", "Show selection checkboxes next to items in Project Explorer for easy multi-selection and batch actions")}
                                </span>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={explorerShowCheckboxes}
                                onClick={() => setExplorerShowCheckboxes(!explorerShowCheckboxes)}
                                className={cn(
                                  "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                                  explorerShowCheckboxes ? "bg-primary" : "bg-muted-foreground/30"
                                )}
                              >
                                <span
                                  className={cn(
                                    "pointer-events-none inline-block size-5 transform rounded-full bg-background shadow-lg ring-0 transition duration-200 ease-in-out",
                                    explorerShowCheckboxes ? "translate-x-5" : "translate-x-0"
                                  )}
                                />
                              </button>
                            </div>

                            {/* SFTP Remote Explorer Checkboxes Toggle */}
                            <div className="flex items-center justify-between gap-4 p-3 rounded-xl border border-border/80 bg-card/40">
                              <div>
                                <span className="text-xs font-semibold text-foreground block">
                                  {t("sftp.checkboxesTitle", "Remote Explorer Checkboxes")}
                                </span>
                                <span className="text-[11px] text-muted-foreground block mt-0.5">
                                  {t("sftp.checkboxesHint", "Show selection checkboxes next to items in Remote Explorer for batch download and delete")}
                                </span>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={sftpRemoteTreeShowCheckboxes}
                                onClick={() => setSftpRemoteTreeShowCheckboxes(!sftpRemoteTreeShowCheckboxes)}
                                className={cn(
                                  "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                                  sftpRemoteTreeShowCheckboxes ? "bg-primary" : "bg-muted-foreground/30"
                                )}
                              >
                                <span
                                  className={cn(
                                    "pointer-events-none inline-block size-5 transform rounded-full bg-background shadow-lg ring-0 transition duration-200 ease-in-out",
                                    sftpRemoteTreeShowCheckboxes ? "translate-x-5" : "translate-x-0"
                                  )}
                                />
                              </button>
                            </div>

                            {/* Uninitialized Repository Mode */}
                            <div className="flex items-center justify-between gap-4 p-3 rounded-xl border border-border/80 bg-card/40">
                              <div>
                                <span className="text-xs font-semibold text-foreground block">
                                  {t("init.settingTitle", "Browse Files in Uninitialized Folders")}
                                </span>
                                <span className="text-[11px] text-muted-foreground block mt-0.5">
                                  {t(
                                    "init.settingHint",
                                    "When enabled (default), list files in Changes & Diff panes for 1-click Initialize & Commit. Turn off to show a clean Initialize Repository screen without scanning files first."
                                  )}
                                </span>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={browseUninitialized}
                                onClick={() => setBrowseUninitialized(!browseUninitialized)}
                                className={cn(
                                  "relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-hidden",
                                  browseUninitialized ? "bg-primary" : "bg-muted-foreground/30"
                                )}
                              >
                                <span
                                  className={cn(
                                    "pointer-events-none inline-block size-5 transform rounded-full bg-background shadow-lg ring-0 transition duration-200 ease-in-out",
                                    browseUninitialized ? "translate-x-5" : "translate-x-0"
                                  )}
                                />
                              </button>
                            </div>
                          </div>
                        </div>
                      </motion.div>
                    )}

                    {/* TAB 2: GIT IDENTITIES */}
                    {activeTab === "identities" && (
                      <motion.div
                        key="tab-identities"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.15 }}
                        className="space-y-6"
                      >
                        <div className="rounded-xl border border-border bg-card/50 p-4 space-y-3">
                          <div className="flex items-start justify-between gap-4">
                            <div className="flex items-center gap-3">
                              <div className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                                <UserCircle2 className="size-5" />
                              </div>
                              <div>
                                <h4 className="text-sm font-semibold text-foreground">
                                  {t("settings.identities.manage", "Manage Git Identities")}
                                </h4>
                                <p className="text-xs text-muted-foreground">
                                  {t(
                                    "settings.identities.manageHint",
                                    "Quick-pick author profiles and commit signers across multiple repositories."
                                  )}
                                </p>
                              </div>
                            </div>

                            <button
                              type="button"
                              onClick={() => setManagerOpen(true)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground shadow-2xs hover:opacity-90 transition-opacity cursor-pointer shrink-0"
                            >
                              <span>{t("settings.identities.openManager", "Open Manager")}</span>
                              <ChevronRight className="size-3.5" />
                            </button>
                          </div>

                          {/* Identity List Preview */}
                          <div className="mt-3 pt-3 border-t border-border/60">
                            <div className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider mb-2 flex items-center justify-between">
                              <span>{t("settings.identities.savedList", "Saved Profiles")}</span>
                              <span className="text-xs font-normal">
                                {t("identities.count", "{{count}} identity", { count: identityCount })}
                              </span>
                            </div>

                            {identities.length === 0 ? (
                              <div className="rounded-lg border border-dashed border-border/80 p-4 text-center text-xs text-muted-foreground">
                                {t(
                                  "settings.identities.empty",
                                  "No Git identities configured yet. Click 'Open Manager' to add your profiles."
                                )}
                              </div>
                            ) : (
                              <div className="grid grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-1">
                                {identities.map((id) => (
                                  <div
                                    key={id.id}
                                    className="flex items-center gap-2.5 rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-left text-xs"
                                  >
                                    <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent font-semibold text-foreground text-[10px]">
                                      {id.name.slice(0, 2).toUpperCase()}
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate font-medium text-foreground flex items-center gap-1.5">
                                        <span className="truncate">{id.name}</span>
                                        {id.is_default && (
                                          <span className="rounded bg-primary/10 px-1 py-0.2 text-[9px] font-semibold text-primary">
                                            {t("identities.defaultBadge", "Default")}
                                          </span>
                                        )}
                                      </div>
                                      <div className="truncate text-[11px] text-muted-foreground">
                                        {id.email}
                                      </div>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="rounded-xl border border-border/60 bg-muted/20 p-4 text-xs text-muted-foreground space-y-1.5">
                          <div className="font-semibold text-foreground flex items-center gap-1.5">
                            <Cpu className="size-3.5 text-primary" />
                            <span>{t("settings.identities.tipTitle", "Why use Git Identities?")}</span>
                          </div>
                          <p>
                            {t("settings.identities.tipDesc", "Switch smoothly between your work and personal GitHub / GitLab / Bitbucket accounts without manually configuring git config user.name for each repo.")}
                          </p>
                        </div>
                      </motion.div>
                    )}

                    {/* TAB 3: SFTP */}
                    {activeTab === "sftp" && (
                      <motion.div
                        key="tab-sftp"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.15 }}
                        className="space-y-4"
                      >
                        <SftpSettingsSection />
                      </motion.div>
                    )}

                    {/* TAB 4: AI COMMIT MESSAGES */}
                    {activeTab === "ai" && (
                      <motion.div
                        key="tab-ai"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.15 }}
                        className="space-y-5"
                      >
                        {/* Provider Selection */}
                        <div className="space-y-2">
                          <label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground block">
                            {t("settings.ai.provider", "LLM Provider")}
                          </label>
                          <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto pr-1">
                            {PROVIDERS.map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => setProvider(p.id)}
                                className={cn(
                                  "flex flex-col items-start gap-1 rounded-lg border p-2.5 text-left text-xs transition-all cursor-pointer",
                                  provider === p.id
                                    ? "border-primary bg-primary/10 text-primary shadow-2xs font-medium"
                                    : "border-border bg-card/30 hover:bg-muted hover:text-foreground"
                                )}
                              >
                                <div className="flex w-full items-center justify-between gap-1.5">
                                  <span className="font-medium truncate">{p.label}</span>
                                  {p.free && (
                                    <span
                                      className={cn(
                                        "shrink-0 rounded px-1.5 py-0.2 text-[9px] font-semibold uppercase tracking-wide",
                                        provider === p.id
                                          ? "bg-primary/20 text-primary"
                                          : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                      )}
                                    >
                                      {t("settings.ai.freeBadge", "Free")}
                                    </span>
                                  )}
                                </div>
                                {p.freeNote && provider === p.id && (
                                  <span className="text-[10px] font-normal text-muted-foreground line-clamp-1">
                                    {p.freeNote}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        </div>

                        {/* Model & Base URL */}
                        <div className="grid grid-cols-2 gap-3 pt-2">
                          <div>
                            <label className="mb-1 text-xs font-medium text-muted-foreground block">
                              {t("settings.ai.model", "Model Name")}
                            </label>
                            <input
                              className="w-full rounded-lg border border-input bg-background px-3 py-1.5 text-xs focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none"
                              value={form?.model ?? ""}
                              onChange={(e) => updateForm({ model: e.target.value })}
                              placeholder={activeProvider?.defaultModel}
                            />
                          </div>

                          <div>
                            <label className="mb-1 text-xs font-medium text-muted-foreground block">
                              {t("settings.ai.baseUrl", "Base URL (optional)")}
                            </label>
                            <input
                              className="w-full rounded-lg border border-input bg-background px-3 py-1.5 text-xs focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none"
                              value={form?.baseUrl ?? ""}
                              onChange={(e) => updateForm({ baseUrl: e.target.value })}
                              placeholder={activeProvider?.defaultBaseUrl}
                            />
                          </div>
                        </div>

                        {/* API Key */}
                        <div>
                          <label className="mb-1 text-xs font-medium text-muted-foreground block">
                            {t("settings.ai.apiKey", "API Key (OS Keyring)")}
                          </label>
                          <div className="relative">
                            <input
                              type={showKey ? "text" : "password"}
                              className="w-full rounded-lg border border-input bg-background px-3 py-1.5 pr-9 text-xs focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none font-mono"
                              value={form?.apiKey ?? ""}
                              onChange={(e) => {
                                const next = e.target.value;
                                updateForm({
                                  apiKey: next,
                                  hasApiKey: next.length > 0 ? false : form?.hasApiKey ?? false,
                                });
                              }}
                              placeholder={
                                form?.hasApiKey
                                  ? t(
                                      "settings.apiKeySavedPlaceholder",
                                      "••• saved in keychain — type to replace",
                                    )
                                  : activeProvider?.keyPlaceholder ?? ""
                              }
                            />
                            <button
                              type="button"
                              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted cursor-pointer"
                              onClick={() => setShowKey(!showKey)}
                              aria-label={showKey ? "Hide key" : "Show key"}
                            >
                              {showKey ? (
                                <EyeOff className="size-3.5" />
                              ) : (
                                <Eye className="size-3.5" />
                              )}
                            </button>
                          </div>
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            {form?.hasApiKey
                              ? t(
                                  "settings.apiKeySavedHint",
                                  "A key for this provider is stored securely in your OS keychain. Leave blank to keep it.",
                                )
                              : t(
                                  "settings.apiKeyHint",
                                  `Leave blank to keep stored key for ${activeProvider?.label ?? "this provider"}. Keys are isolated per provider.`,
                                )}
                          </p>
                        </div>

                        {/* Custom User-Agent */}
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center justify-between">
                            <label className="flex items-center gap-2 text-xs font-medium text-foreground cursor-pointer">
                              <input
                                type="checkbox"
                                className="rounded border-border accent-foreground cursor-pointer"
                                checked={form?.userAgentEnabled ?? true}
                                onChange={(e) =>
                                  updateForm({ userAgentEnabled: e.target.checked })
                                }
                              />
                              <span>{t("settings.ai.userAgent", "Custom User-Agent")}</span>
                            </label>
                            {(form?.userAgentEnabled ?? true) && (
                              <button
                                type="button"
                                className="text-[11px] text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                onClick={() =>
                                  updateForm({ userAgent: DEFAULT_USER_AGENT })
                                }
                              >
                                {t("settings.ai.userAgentReset", "Reset default")}
                              </button>
                            )}
                          </div>
                          {(form?.userAgentEnabled ?? true) && (
                            <input
                              className="w-full rounded-lg border border-input bg-background px-3 py-1.5 text-xs focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none font-mono"
                              value={form?.userAgent ?? DEFAULT_USER_AGENT}
                              onChange={(e) => updateForm({ userAgent: e.target.value })}
                              placeholder={DEFAULT_USER_AGENT}
                            />
                          )}
                          <p className="text-[11px] text-muted-foreground">
                            {t(
                              "settings.ai.userAgentHint",
                              "Custom User-Agent header sent to AI endpoints. Useful for proxy gateways or API compatibility.",
                            )}
                          </p>
                        </div>

                        {/* API Protocol Type (Chat Completions vs Responses) */}
                        {(provider === "openai" || provider === "openai_compatible") && (
                          <div className="space-y-1.5 pt-1">
                            <label className="text-xs font-medium text-muted-foreground block">
                              {t("settings.ai.apiType", "API Protocol / Type")}
                            </label>
                            <select
                              className="w-full rounded-lg border border-input bg-background px-3 py-1.5 text-xs focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none"
                              value={form?.apiType ?? "chat_completions"}
                              onChange={(e) => updateForm({ apiType: e.target.value })}
                            >
                              <option value="chat_completions">
                                {t(
                                  "settings.ai.apiTypeChatCompletions",
                                  "Chat Completions (/v1/chat/completions)",
                                )}
                              </option>
                              <option value="responses">
                                {t(
                                  "settings.ai.apiTypeResponses",
                                  "Responses (/v1/responses)",
                                )}
                              </option>
                            </select>
                            <p className="text-[11px] text-muted-foreground">
                              {t(
                                "settings.ai.apiTypeHint",
                                "Select Responses if your API proxy requires the /v1/responses endpoint (e.g. Codex CLI).",
                              )}
                            </p>
                          </div>
                        )}

                        {/* Advanced Toggles: Style learning & Max diff */}
                        <div className="pt-3 border-t border-border/70 space-y-3">
                          <label className="flex items-start gap-2.5 text-xs text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              className="mt-0.5 rounded border-border accent-foreground cursor-pointer"
                              checked={styleLearningEnabled}
                              onChange={(e) =>
                                setStyleLearningEnabled(e.target.checked)
                              }
                            />
                            <div>
                              <span className="font-medium block">
                                {t("settings.ai.styleLearning", "Learn commit style from repository history")}
                              </span>
                              <span className="text-muted-foreground text-[11px]">
                                {t(
                                  "settings.styleLearningHint",
                                  "Extracts patterns from your recent commits (subject and body) to match tone and conventions.",
                                )}
                              </span>
                            </div>
                          </label>

                          {/* Style sample size + body policy. Both only
                              matter when style learning is on, so they
                              stay disabled until the toggle is active. */}
                          {styleLearningEnabled && (
                            <div className="pl-7 space-y-3">
                              <div className="flex items-center justify-between gap-4">
                                <div className="min-w-0">
                                  <span className="text-xs font-medium text-foreground block">
                                    {t(
                                      "settings.ai.styleHistoryCount",
                                      "Commits sampled for style",
                                    )}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground">
                                    {t(
                                      "settings.ai.styleHistoryHint",
                                      "How many recent commits are sent to the LLM. More gives a better sense of convention but costs tokens.",
                                    )}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <input
                                    type="number"
                                    min={styleHistoryBounds.min}
                                    max={styleHistoryBounds.max}
                                    step={1}
                                    className="w-16 rounded-lg border border-input bg-background px-2 py-1 text-xs text-right font-mono"
                                    value={styleHistoryCount}
                                    onChange={(e) =>
                                      setStyleHistoryCount(
                                        Math.min(
                                          Math.max(
                                            Number(e.target.value) ||
                                              styleHistoryBounds.min,
                                            styleHistoryBounds.min,
                                          ),
                                          styleHistoryBounds.max,
                                        ),
                                      )
                                    }
                                  />
                                  <span className="text-xs text-muted-foreground">
                                    {t("settings.ai.commitsUnit", "commits")}
                                  </span>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-4">
                                <div className="min-w-0">
                                  <span className="text-xs font-medium text-foreground block">
                                    {t(
                                      "settings.ai.styleIncludeBodies",
                                      "Include commit bodies",
                                    )}
                                  </span>
                                  <span className="text-[11px] text-muted-foreground">
                                    {t(
                                      "settings.ai.styleIncludeBodiesHint",
                                      "Bodies teach how this repo explains changes, but cost the most tokens. Turn off for subject-only style learning.",
                                    )}
                                  </span>
                                </div>
                                <input
                                  type="checkbox"
                                  className="shrink-0 rounded border-border accent-foreground cursor-pointer"
                                  checked={styleIncludeBodies}
                                  onChange={(e) =>
                                    setStyleIncludeBodies(e.target.checked)
                                  }
                                />
                              </div>
                            </div>
                          )}

                          {/* Diff payload shape. These two knobs control how
                              much of the diff actually reaches the model —
                              the dominant token cost in most generations. */}
                          <div className="pl-7 space-y-3">
                            <div className="flex items-center justify-between gap-4">
                              <div className="min-w-0">
                                <span className="text-xs font-medium text-foreground block">
                                  {t(
                                    "settings.ai.diffContextLines",
                                    "Diff context lines",
                                  )}
                                </span>
                                <span className="text-[11px] text-muted-foreground">
                                  {t(
                                    "settings.ai.diffContextLinesHint",
                                    "Unchanged lines kept around each change. 0 = only the changed lines. Git defaults to 3; 1 usually keeps the model accurate while roughly halving the diff.",
                                  )}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <input
                                  type="number"
                                  min={diffContextBounds.min}
                                  max={diffContextBounds.max}
                                  step={1}
                                  className="w-16 rounded-lg border border-input bg-background px-2 py-1 text-xs text-right font-mono"
                                  value={diffContextLines}
                                  onChange={(e) =>
                                    setDiffContextLines(
                                      Math.min(
                                        Math.max(
                                          Number(e.target.value) || 0,
                                          diffContextBounds.min,
                                        ),
                                        diffContextBounds.max,
                                      ),
                                    )
                                  }
                                />
                                <span className="text-xs text-muted-foreground">
                                  {t("settings.ai.linesUnit", "lines")}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-4">
                              <div className="min-w-0">
                                <span className="text-xs font-medium text-foreground block">
                                  {t(
                                    "settings.ai.diffMaxNewFileLines",
                                    "New file line cap",
                                  )}
                                </span>
                                <span className="text-[11px] text-muted-foreground">
                                  {t(
                                    "settings.ai.diffMaxNewFileLinesHint",
                                    "How many lines of a brand-new file to show. 0 = the whole file. A new 500-line file becomes 500 prompt lines, so a cap is the single biggest saving here.",
                                  )}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <input
                                  type="number"
                                  min={0}
                                  max={diffMaxNewFileLinesMax}
                                  step={10}
                                  className="w-20 rounded-lg border border-input bg-background px-2 py-1 text-xs text-right font-mono"
                                  value={diffMaxNewFileLines}
                                  onChange={(e) =>
                                    setDiffMaxNewFileLines(
                                      Math.min(
                                        Math.max(Number(e.target.value) || 0, 0),
                                        diffMaxNewFileLinesMax,
                                      ),
                                    )
                                  }
                                />
                                <span className="text-xs text-muted-foreground">
                                  {t("settings.ai.linesUnit", "lines")}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Commit message language */}
                          <div className="flex items-center justify-between gap-4">
                            <div className="min-w-0">
                              <span className="text-xs font-medium text-foreground block">
                                {t("settings.ai.commitLanguage", "Commit message language")}
                              </span>
                              <span className="text-[11px] text-muted-foreground">
                                {t(
                                  "settings.ai.commitLanguageHint",
                                  "Language for generated commit messages. Independent of the interface language.",
                                )}
                              </span>
                            </div>
                            <select
                              className="rounded-lg border border-input bg-background px-2 py-1 text-xs focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none"
                              value={commitMessageLanguage}
                              onChange={(e) =>
                                setCommitMessageLanguage(e.target.value)
                              }
                            >
                              <option value="auto">
                                {t("settings.ai.commitLanguageAuto", "Auto (match repo)")}
                              </option>
                              <option value="en">English</option>
                              <option value="vi">Tiếng Việt</option>
                              <option value="zh">中文</option>
                              <option value="ja">日本語</option>
                              <option value="ko">한국어</option>
                              <option value="fr">Français</option>
                              <option value="de">Deutsch</option>
                              <option value="es">Español</option>
                              <option value="pt">Português</option>
                              <option value="ru">Русский</option>
                            </select>
                          </div>

                          <div className="flex items-center justify-between gap-4">
                            <div>
                              <span className="text-xs font-medium text-foreground block">
                                {t("settings.ai.maxDiff", "Max diff context size")}
                              </span>
                              <span className="text-[11px] text-muted-foreground">
                                {t("settings.ai.maxDiffHint", "Limit diff length sent to the LLM to prevent context overflow. Whole files are dropped when the budget is exceeded.")}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min={1024}
                                max={262144}
                                step={1024}
                                className="w-24 rounded-lg border border-input bg-background px-2.5 py-1 text-xs text-right font-mono"
                                value={maxDiffChars}
                                onChange={(e) => setMaxDiffChars(Number(e.target.value))}
                              />
                              <span className="text-xs text-muted-foreground">{t("settings.ai.charsUnit", "chars")}</span>
                            </div>
                          </div>
                        </div>

                        {/* Save Action Bar */}
                        <div className="pt-4 flex items-center justify-between border-t border-border/70">
                          <div>
                            {!canSaveAndWarn && (
                              <span className="text-[11px] text-amber-600 dark:text-amber-400">
                                {t(
                                  "settings.ai.missingKey",
                                  `Enter an API key for ${activeProvider?.label ?? "this provider"}.`,
                                )}
                              </span>
                            )}
                          </div>
                          <button
                            type="button"
                            className="flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-medium text-primary-foreground shadow-xs hover:opacity-90 disabled:opacity-50 transition-all cursor-pointer"
                            onClick={saveAiSettings}
                            disabled={saving || !loaded || !provider || !canSaveAndWarn}
                          >
                            <Sparkles className="size-3.5" />
                            {saving
                              ? t("common.saving", "Saving…")
                              : justSaved
                                ? t("common.saved", "Saved")
                                : t("actions.save", "Save Changes")}
                          </button>
                        </div>
                      </motion.div>
                    )}

                    {/* TAB 4: BACKUP & RESTORE */}
                    {activeTab === "backup" && (
                      <motion.div
                        key="tab-backup"
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.15 }}
                        className="space-y-4"
                      >
                        <BackupSettingsSection onImportSuccess={handleImportSuccess} />
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {open && managerOpen && (
        <GitIdentityManagerDialog
          open={managerOpen}
          onClose={() => setManagerOpen(false)}
        />
      )}
    </>
  );
}
