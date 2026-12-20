import { useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { useTranslation } from "react-i18next";
import { appUpdateChecks } from "@/lib/appUpdates";
import { showUpdateAvailable } from "@/lib/updateNotifications";
import { useAppVersion } from "@/lib/version";

export function useAutoUpdateCheck() {
  const { t } = useTranslation();
  const version = useAppVersion();
  const translateRef = useRef(t);

  useEffect(() => {
    translateRef.current = t;
  }, [t]);

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    // Let the workspace and toast host finish mounting before making the request.
    const timer = window.setTimeout(() => {
      void appUpdateChecks
        .checkAutomatically(version)
        .then((info) => {
          if (cancelled || !info?.update_available) return;
          showUpdateAvailable(info, translateRef.current);
        })
        .catch(() => {
          // Background checks are silent when offline or rate limited.
        });
    }, 3000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [version]);
}
