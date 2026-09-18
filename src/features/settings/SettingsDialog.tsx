import { useEffect, useRef, useState } from "react";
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
  Database,
  Sun,
  Moon,
  Monitor,
  Check,
  Cpu,
  MousePointer2,
  AlertTriangle,
  PlusCircle,
  DownloadCloud,
  CheckCircle2,
  TextCursor,
  Hand,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import * as ipc from "@/lib/ipc";
import { useThemeStore } from "@/app/theme";
import { useGitIdentityStore } from "@/features/identities/store";
import { GitIdentityManagerDialog } from "@/features/identities/GitIdentityManagerDialog";
import { BackupSettingsSection } from "@/features/settings/BackupSettingsSection";
import { useSettingsStore, SftpBadgeStyle } from "@/app/settings";
import { cn } from "@/lib/utils";
import { notify } from "@/lib/toast";
import { useAppVersion } from "@/lib/version";

interface Props {
  open: boolean;
  onClose: () => void;
}

type SettingsTab = "appearance" | "identities" | "ai" | "backup";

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
    id: "cerebras",
    label: "Cerebras (free trial)",
    defaultModel: "gpt-oss-120b",
    defaultBaseUrl: "https://api.cerebras.ai/v1",
    keyPlaceholder: "csk-…",
    free: true,
    freeNote: "cloud.cerebras.ai — $5 credit, 30 days",
  },
  {
    id: "mistral",
    label: "Mistral (experimental)",
    defaultModel: "mistral-small-latest",
    defaultBaseUrl: "https://api.mistral.ai/v1",
    keyPlaceholder: "ms-…",
    free: true,
    freeNote: "console.mistral.ai — experimental tier, limits vary",
  },
  {
    id: "nvidia",
    label: "NVIDIA NIM (free tier)",
    defaultModel: "meta/llama-3.1-70b-instruct",
    defaultBaseUrl: "https://integrate.api.nvidia.com/v1",
    keyPlaceholder: "nvapi-…",
    free: true,
    freeNote: "build.nvidia.com — 40 RPM",
  },
  {
    id: "cloudflare",
    label: "Cloudflare Workers AI (free)",
    defaultModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    defaultBaseUrl:
      "https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1",
    keyPlaceholder: "cf-…",
    free: true,
    freeNote: "dash.cloudflare.com — 10K neurons/day",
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

interface ProviderFormState {
  model: string;
  baseUrl: string;
  apiKey: string;
  hasApiKey: boolean;
  fromDb: boolean;
}

function freshProviderState(p: ProviderConfig): ProviderFormState {
  return {
    model: p.defaultModel,
    baseUrl: p.defaultBaseUrl,
    apiKey: "",
    hasApiKey: false,
    fromDb: false,
  };
}

export function SettingsDialog({ open, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const appVersion = useAppVersion();
  const [activeTab, setActiveTab] = useState<SettingsTab>("appearance");
  const sftpBadgeStyle = useSettingsStore((s) => s.sftpBadgeStyle);
  const setSftpBadgeStyle = useSettingsStore((s) => s.setSftpBadgeStyle);
  const customCursors = useSettingsStore((s) => s.customCursors);
  const setCustomCursors = useSettingsStore((s) => s.setCustomCursors);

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
  const [maxDiffChars, setMaxDiffChars] = useState<number>(8192);
  const [styleLearningEnabled, setStyleLearningEnabled] = useState(true);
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
    if (open) loadIdentities();
  }, [open, loadIdentities]);

  // Initial DB load on dialog open
  useEffect(() => {
    if (!open) {
      setLoaded(false);
      return;
    }
    let cancelled = false;
    ipc.ai
      .listSettings()
      .then((bundle) => {
        if (cancelled) return;
        const initialProvider =
          bundle.active_provider ?? bundle.providers[0]?.provider ?? "";
        const next: Record<string, ProviderFormState> = {};
        for (const row of bundle.providers) {
          const match = PROVIDERS.find((p) => p.id === row.provider);
          next[row.provider] = {
            model: row.model || match?.defaultModel || "",
            baseUrl: row.base_url ?? match?.defaultBaseUrl ?? "",
            apiKey: "",
            hasApiKey: row.has_api_key,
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
        const activeRow = bundle.providers.find(
          (r) => r.provider === initialProvider,
        );
        if (activeRow) {
          setMaxDiffChars(activeRow.max_diff_chars);
          setStyleLearningEnabled(activeRow.style_learning_enabled);
        }
        setLoaded(true);
      })
      .catch((e) => {
        if (!cancelled) notify.error(notify.humanize(notify.fromError(e)));
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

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
      notify.error(notify.humanize(notify.fromError(e)));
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
      id: "ai" as const,
      label: t("settings.ai.title", "AI Commit Messages"),
      icon: Sparkles,
      subtitle: t("settings.ai.subtitle", "LLM providers, models & keys"),
    },
    {
      id: "backup" as const,
      label: t("settings.backup.sectionTitle", "Backup & Restore"),
      icon: Database,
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
              className="flex h-[600px] max-h-[90vh] w-[880px] max-w-[96vw] overflow-hidden rounded-xl border border-border bg-background shadow-2xl"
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
                      GitPilot Preferences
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
                            ? "bg-primary/10 text-primary font-medium shadow-2xs"
                            : "text-muted-foreground hover:bg-muted/70 hover:text-foreground"
                        )}
                      >
                        {isActive && (
                          <div className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-primary" />
                        )}
                        <Icon
                          className={cn(
                            "size-4.5 shrink-0 transition-colors",
                            isActive
                              ? "text-primary"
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
                                    ? "bg-primary/20 text-primary"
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
                                ? "text-primary/70"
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
              <div className="flex flex-1 flex-col min-w-0 bg-background">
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
                                desc: "Clean and bright interface",
                                bg: "bg-white border-zinc-200 text-zinc-900",
                              },
                              {
                                id: "dark" as const,
                                label: t("settings.appearance.dark", "Dark"),
                                icon: Moon,
                                desc: "Easy on the eyes at night",
                                bg: "bg-zinc-900 border-zinc-800 text-zinc-100",
                              },
                              {
                                id: "system" as const,
                                label: t("settings.appearance.system", "System"),
                                icon: Monitor,
                                desc: "Follow OS light/dark schedule",
                                bg: "bg-linear-to-r from-white to-zinc-900 border-zinc-300",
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
                                      ? "border-primary bg-primary/5 ring-2 ring-primary/20 shadow-xs"
                                      : "border-border bg-card/40 hover:bg-accent/40 hover:border-border/80"
                                  )}
                                >
                                  {isSelected && (
                                    <div className="absolute right-3 top-3 flex size-4.5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                                      <Check className="size-3 stroke-3" />
                                    </div>
                                  )}
                                  <div
                                    className={cn(
                                      "flex size-8 items-center justify-center rounded-lg",
                                      isSelected
                                        ? "bg-primary text-primary-foreground"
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
                                      ? "border-primary bg-primary/5 ring-2 ring-primary/20"
                                      : "border-border bg-card/40 hover:bg-accent/40"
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
                                    <div className="flex size-4.5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                                      <Check className="size-3 stroke-3" />
                                    </div>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* SFTP Status Badge Style Section */}
                        <div className="space-y-3 pt-4 border-t border-border/70">
                          <div>
                            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                              {t("sftp.badgeStyle", "Kiểu nhãn trạng thái SFTP")}
                            </h4>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {t(
                                "sftp.badgeStyleHint",
                                "Tùy chỉnh độ dài nhãn trạng thái tệp trong bảng so sánh SFTP"
                              )}
                            </p>
                          </div>

                          <div className="grid grid-cols-3 gap-3">
                            {[
                              {
                                id: "full" as SftpBadgeStyle,
                                label: t("sftp.badgeStyleFull", "Đầy đủ (Full)"),
                                desc: t(
                                  "sftp.badgeStyleFullDesc",
                                  "Hiển thị đầy đủ icon và tên trạng thái"
                                ),
                                preview: (
                                  <div className="flex items-center gap-1.5 flex-wrap min-h-6">
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0">
                                      <AlertTriangle className="size-3 shrink-0" />
                                      <span>Modified</span>
                                    </span>
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20 shrink-0">
                                      <PlusCircle className="size-3 shrink-0" />
                                      <span>Local Only</span>
                                    </span>
                                  </div>
                                ),
                              },
                              {
                                id: "compact" as SftpBadgeStyle,
                                label: t("sftp.badgeStyleCompact", "Rút gọn (Compact)"),
                                desc: t(
                                  "sftp.badgeStyleCompactDesc",
                                  "Tiết kiệm diện tích với tên viết tắt ngắn"
                                ),
                                preview: (
                                  <div className="flex items-center gap-1.5 flex-wrap min-h-6">
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0">
                                      <AlertTriangle className="size-3 shrink-0" />
                                      <span>Mod</span>
                                    </span>
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20 shrink-0">
                                      <PlusCircle className="size-3 shrink-0" />
                                      <span>Local</span>
                                    </span>
                                  </div>
                                ),
                              },
                              {
                                id: "icon_only" as SftpBadgeStyle,
                                label: t("sftp.badgeStyleIconOnly", "Chỉ biểu tượng (Icon only)"),
                                desc: t(
                                  "sftp.badgeStyleIconOnlyDesc",
                                  "Siêu gọn gàng, hiển thị tối đa tên file"
                                ),
                                preview: (
                                  <div className="flex items-center gap-1.5 flex-wrap min-h-6">
                                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-amber-500/10 text-amber-500 border border-amber-500/20 shrink-0">
                                      <AlertTriangle className="size-3 shrink-0" />
                                    </span>
                                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-blue-500/10 text-blue-500 border border-blue-500/20 shrink-0">
                                      <PlusCircle className="size-3 shrink-0" />
                                    </span>
                                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-purple-500/10 text-purple-500 border border-purple-500/20 shrink-0">
                                      <DownloadCloud className="size-3 shrink-0" />
                                    </span>
                                    <span className="inline-flex items-center justify-center p-1 rounded text-[10px] font-medium bg-emerald-500/10 text-emerald-500 border border-emerald-500/20 shrink-0">
                                      <CheckCircle2 className="size-3 shrink-0" />
                                    </span>
                                  </div>
                                ),
                              },
                            ].map((styleItem) => {
                              const isSelected = sftpBadgeStyle === styleItem.id;
                              return (
                                <button
                                  key={styleItem.id}
                                  type="button"
                                  onClick={() => setSftpBadgeStyle(styleItem.id)}
                                  className={cn(
                                    "relative flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-all cursor-pointer",
                                    isSelected
                                      ? "border-primary bg-primary/5 ring-2 ring-primary/20 shadow-xs"
                                      : "border-border bg-card/40 hover:bg-accent/40 hover:border-border/80"
                                  )}
                                >
                                  {isSelected && (
                                    <div className="absolute right-3 top-3 flex size-4.5 items-center justify-center rounded-full bg-primary text-primary-foreground">
                                      <Check className="size-3 stroke-3" />
                                    </div>
                                  )}
                                  <div className="w-full flex items-center min-h-6">
                                    {styleItem.preview}
                                  </div>
                                  <div className="min-w-0">
                                    <div className="text-xs font-semibold text-foreground">
                                      {styleItem.label}
                                    </div>
                                    <div className="text-[10px] text-muted-foreground line-clamp-2 mt-0.5">
                                      {styleItem.desc}
                                    </div>
                                  </div>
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
                                <MousePointer2 className="size-3.5 text-primary" />
                                <span>{t("settings.appearance.customCursors", "Con trỏ chuột tùy chỉnh (High-Contrast)")}</span>
                              </h4>
                              <p className="text-xs text-muted-foreground mt-0.5 max-w-md">
                                {t(
                                  "settings.appearance.customCursorsHint",
                                  "Sử dụng bộ con trỏ SVG thanh mảnh, có viền tương phản cao để chống lỗi tàng hình / sai màu trên theme sáng Windows."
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
                                customCursors ? "bg-primary" : "bg-muted-foreground/30"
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
                              className="group flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/80 bg-muted/20 p-3.5 text-center cursor-text transition-all hover:bg-accent/40 hover:border-border select-none"
                              title={t("settings.appearance.cursorTextDemo", "Di chuột vào đây để thử con trỏ văn bản")}
                            >
                              <div className="flex size-7 items-center justify-center rounded-lg bg-muted text-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                                <TextCursor className="size-4" />
                              </div>
                              <span className="text-[11px] font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                                {t("settings.appearance.cursorTextLabel", "Văn bản (I-Beam)")}
                              </span>
                            </div>

                            <div
                              className="group flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border/80 bg-muted/20 p-3.5 text-center cursor-grab active:cursor-grabbing transition-all hover:bg-accent/40 hover:border-border select-none"
                              title={t("settings.appearance.cursorGrabDemo", "Di chuột và nhấn giữ để thử con trỏ kéo thả")}
                            >
                              <div className="flex size-7 items-center justify-center rounded-lg bg-muted text-foreground transition-colors group-hover:bg-primary/10 group-hover:text-primary">
                                <Hand className="size-4" />
                              </div>
                              <span className="text-[11px] font-medium text-muted-foreground group-hover:text-foreground transition-colors">
                                {t("settings.appearance.cursorGrabLabel", "Kéo thả (Grab / Pan)")}
                              </span>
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
                                {identityCount} {identityCount === 1 ? "profile" : "profiles"}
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
                                            Default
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
                            Switch smoothly between your work and personal GitHub / GitLab / Bitbucket accounts without manually configuring <code className="rounded bg-muted px-1 py-0.5 text-[10px] font-mono">git config user.name</code> for each repo.
                          </p>
                        </div>
                      </motion.div>
                    )}

                    {/* TAB 3: AI COMMIT MESSAGES */}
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
                                      Free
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

                        {/* Advanced Toggles: Style learning & Max diff */}
                        <div className="pt-3 border-t border-border/70 space-y-3">
                          <label className="flex items-start gap-2.5 text-xs text-foreground cursor-pointer">
                            <input
                              type="checkbox"
                              className="mt-0.5 rounded border-border text-primary focus:ring-primary"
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
                                  "Extracts patterns from your last 5 commits to match tone and conventions.",
                                )}
                              </span>
                            </div>
                          </label>

                          <div className="flex items-center justify-between gap-4">
                            <div>
                              <span className="text-xs font-medium text-foreground block">
                                {t("settings.ai.maxDiff", "Max diff context size")}
                              </span>
                              <span className="text-[11px] text-muted-foreground">
                                Limit diff length sent to the LLM to prevent context overflow.
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <input
                                type="number"
                                min={1024}
                                max={65536}
                                step={1024}
                                className="w-24 rounded-lg border border-input bg-background px-2.5 py-1 text-xs text-right font-mono"
                                value={maxDiffChars}
                                onChange={(e) => setMaxDiffChars(Number(e.target.value))}
                              />
                              <span className="text-xs text-muted-foreground">chars</span>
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
                                ? t("actions.saved", "Saved ✓")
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
                        <BackupSettingsSection />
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
