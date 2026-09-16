import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/lib/i18n/en";
import vi from "@/lib/i18n/vi";
import { STORAGE_KEYS } from "@/lib/storageKeys";

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    vi: { translation: vi },
  },
  lng: localStorage.getItem(STORAGE_KEYS.LANG) ?? "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

// Automatically persist language changes to localStorage
i18n.on("languageChanged", (lng) => {
  localStorage.setItem(STORAGE_KEYS.LANG, lng);
});

export default i18n;
