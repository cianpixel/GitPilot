import { useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { appUpdateChecks } from "@/lib/appUpdates";
import { showUpdateAvailable } from "@/lib/updateNotifications";
import { notify } from "@/lib/toast";

export function UpdateCheckButton({
  currentVersion,
}: {
  currentVersion: string;
}) {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(false);
  const checkingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function check() {
    if (checkingRef.current) return;
    checkingRef.current = true;
    setChecking(true);
    try {
      const info = await appUpdateChecks.checkManually(currentVersion);
      if (!mountedRef.current) return;
      if (info.update_available) {
        showUpdateAvailable(info, t);
      } else if (info.latest_version) {
        notify.success(t("updates.upToDate"), {
          description: t("updates.latestVersion", {
            version: info.latest_version,
          }),
        });
      } else {
        notify.info(t("updates.noReleases"));
      }
    } catch (error) {
      if (mountedRef.current)
        notify.error(t("updates.checkFailed"), {
          description: notify.fromError(error),
        });
    } finally {
      checkingRef.current = false;
      if (mountedRef.current) setChecking(false);
    }
  }

  const label = t(checking ? "updates.checking" : "updates.check");
  return (
    <button
      type="button"
      onClick={() => void check()}
      disabled={checking}
      title={`${label}. ${t("updates.autoCheckHint")}`}
      aria-label={label}
      aria-busy={checking}
      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-wait disabled:opacity-60"
    >
      {checking ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : (
        <RefreshCw className="size-3.5" />
      )}
    </button>
  );
}
