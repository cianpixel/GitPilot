import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "@/lib/i18n/en";
import vi from "@/lib/i18n/vi";

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    vi: { translation: vi },
  },
  lng: localStorage.getItem("gitpilot.lang") ?? "en",
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});

export default i18n;
