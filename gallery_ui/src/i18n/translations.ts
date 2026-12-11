import type { WorkspaceTab } from "../types/universal-gallery";

import zhCN from "./locales/zh-CN";

export type Locale = "zh-CN" | "en";
export type TranslationValue = string | Record<WorkspaceTab, string>;
export type TranslationDictionary = Record<string, TranslationValue>;

export const translations: Record<Locale, TranslationDictionary> = {
  "zh-CN": zhCN,
  en: {},
};

let enLoadPromise: Promise<TranslationDictionary> | null = null;

export const getLoadedLocaleDictionary = (locale: Locale): TranslationDictionary => translations[locale];

export const loadLocaleDictionary = async (locale: Locale): Promise<TranslationDictionary> => {
  if (locale === "zh-CN") {
    return zhCN;
  }
  if (Object.keys(translations.en).length > 0) {
    return translations.en;
  }
  if (!enLoadPromise) {
    enLoadPromise = import("./locales/en").then((module) => {
      translations.en = module.default;
      return module.default;
    });
  }
  return enLoadPromise;
};
