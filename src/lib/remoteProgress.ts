import i18n from "./i18n";
import { onRemoteProgress, remote } from "./ipc";
import { notify } from "./toast";
import { formatBytes } from "./utils";
import { pathsEqual } from "./path";

/** Subscribe before invoking Git and isolate simultaneous operations by request ID. */
export function notifyRemoteOperation<T>(
  operation: "fetch" | "pull" | "push",
  repoPath: string,
  run: (operationId: string) => Promise<T>,
  messages: { loading: string; success: string; error: string },
): Promise<T> {
  const operationId = crypto.randomUUID();
  let started = false;
  let settled = false;
  let cancelRequested = false;
  let updateLoading: ((text: string, description?: string) => void) | undefined;
  const action = {
    label: i18n.t("remoteProgress.cancel"),
    onClick: (event: { preventDefault: () => void }) => {
      // Sonner actions normally dismiss the toast. Keep progress visible until Git exits.
      event.preventDefault();
      if (settled || cancelRequested) return;
      cancelRequested = true;
      action.label = i18n.t("remoteProgress.cancelling");
      updateLoading?.(messages.loading, i18n.t("remoteProgress.cancelling"));
      if (!started) return;
      void (async () => {
        try {
          // The cancel command can arrive just before the original IPC command registers.
          for (let attempt = 0; attempt < 10 && !settled; attempt++) {
            if (await remote.cancel(repoPath, operationId)) return;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          if (settled) return;
          throw new Error(i18n.t("remoteProgress.cancelFailed"));
        } catch (error) {
          if (settled) return;
          cancelRequested = false;
          action.label = i18n.t("remoteProgress.cancel");
          updateLoading?.(messages.loading);
          notify.error(error);
        }
      })();
    },
  };
  return notify
    .promise(
      () => {
        if (cancelRequested) return Promise.reject({ kind: "Cancelled" });
        started = true;
        return run(operationId);
      },
      {
        ...messages,
        cancelled: i18n.t(
          operation === "fetch"
            ? "remoteProgress.fetchCancelled"
            : operation === "pull"
              ? "remoteProgress.pullCancelled"
              : "remoteProgress.pushCancelled",
        ),
      },
      (update) => {
        updateLoading = update;
        return onRemoteProgress((event) => {
          if (cancelRequested) return;
          if (
            event.operation_id !== operationId ||
            event.operation !== operation ||
            !pathsEqual(event.repo_path, repoPath)
          )
            return;
          const stage = i18n.t(`remoteProgress.${event.stage}`);
          const percent =
            event.percentage === null ? "" : ` ${event.percentage}%`;
          const count =
            event.total > 0 ? ` (${event.current}/${event.total})` : "";
          const size = event.bytes > 0 ? ` · ${formatBytes(event.bytes)}` : "";
          update(messages.loading, `${stage}${percent}${count}${size}`);
        });
      },
      { action },
    )
    .finally(() => {
      settled = true;
    });
}
