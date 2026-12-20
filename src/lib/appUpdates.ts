import { checkAppUpdate } from "./ipc";
import { STORAGE_KEYS } from "./storageKeys";
import { createUpdateChecker } from "./updateChecks";

export const appUpdateChecks = createUpdateChecker({
  check: checkAppUpdate,
  storage: () => window.localStorage,
  storageKey: STORAGE_KEYS.APP_UPDATE_LAST_CHECK,
});
