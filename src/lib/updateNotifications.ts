import type { TFunction } from "i18next";
import type { AppUpdateInfo } from "./ipc";
import { notify } from "./toast";

export function showUpdateAvailable(info: AppUpdateInfo, t: TFunction) {
  notify.success(t("updates.available", { version: info.latest_version }), {
    description: t("updates.autoAvailableHint"),
    duration: 12000,
    action: {
      label: t("updates.openDownload"),
      onClick: () => {
        void import("@tauri-apps/plugin-shell")
          .then(({ open }) => open(info.release_url))
          .catch(() => {
            notify.error(t("updates.openFailed"));
          });
      },
    },
  });
}
