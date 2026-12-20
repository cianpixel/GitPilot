import { useState } from "react";
import {
  ArrowRight,
  FolderGit2,
  FolderOpen,
  GitBranch,
  GitPullRequest,
  Loader2,
  TerminalSquare,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { AddRepoDialog } from "@/features/repos/AddRepoDialog";

interface Props {
  loading: boolean;
  onAdded: () => void;
}

export function WorkspaceWelcome({ loading, onAdded }: Props) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"local" | "clone" | null>(null);

  if (loading) {
    return (
      <div
        role="status"
        className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <Loader2 className="size-4 animate-spin" />
        {t("welcome.loading")}
      </div>
    );
  }

  return (
    <section
      aria-labelledby="workspace-welcome-title"
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-gradient-to-br from-primary/[0.03] via-background to-background"
    >
      <div className="m-auto w-full max-w-3xl px-6 py-10 sm:px-10">
        <div className="mb-7 flex size-14 items-center justify-center rounded-2xl border border-border/70 bg-card shadow-sm">
          <FolderGit2 aria-hidden="true" className="size-7 text-primary" />
        </div>
        <p className="mb-2 text-xs font-medium uppercase tracking-widest text-muted-foreground">
          GitPilot
        </p>
        <h1
          id="workspace-welcome-title"
          className="text-3xl font-semibold tracking-tight"
        >
          {t("welcome.title")}
        </h1>
        <p className="mt-3 max-w-lg text-sm leading-relaxed text-muted-foreground">
          {t("welcome.description")}
        </p>

        <div className="mt-8 grid gap-3 sm:grid-cols-2">
          {(
            [
              {
                id: "local",
                icon: FolderOpen,
                title: "welcome.openLocal",
                description: "welcome.openLocalHint",
              },
              {
                id: "clone",
                icon: GitBranch,
                title: "welcome.clone",
                description: "welcome.cloneHint",
              },
            ] as const
          ).map(({ id, icon: Icon, title, description }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className="group flex cursor-pointer items-start gap-3 rounded-xl border bg-card/70 p-5 text-left transition-colors hover:border-primary/40 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                <Icon aria-hidden="true" className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2 text-sm font-medium">
                  {t(title)}
                  <ArrowRight
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                  />
                </span>
                <span className="mt-1.5 block text-xs leading-relaxed text-muted-foreground">
                  {t(description)}
                </span>
              </span>
            </button>
          ))}
        </div>

        <div className="mt-8 grid gap-5 border-t pt-6 sm:grid-cols-3">
          {(
            [
              {
                icon: GitPullRequest,
                title: "welcome.changes",
                description: "welcome.changesHint",
              },
              {
                icon: GitBranch,
                title: "welcome.history",
                description: "welcome.historyHint",
              },
              {
                icon: TerminalSquare,
                title: "welcome.terminal",
                description: "welcome.terminalHint",
              },
            ] as const
          ).map(({ icon: Icon, title, description }) => (
            <div key={title}>
              <div className="flex items-center gap-2 text-xs font-medium">
                <Icon
                  aria-hidden="true"
                  className="size-3.5 text-muted-foreground"
                />
                {t(title)}
              </div>
              <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                {t(description)}
              </p>
            </div>
          ))}
        </div>
      </div>
      <AddRepoDialog
        open={tab !== null}
        initialTab={tab ?? "local"}
        onClose={() => setTab(null)}
        onAdded={onAdded}
      />
    </section>
  );
}
