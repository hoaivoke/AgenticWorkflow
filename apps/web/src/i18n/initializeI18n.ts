import { initializeGT } from "gt-react";

import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";
import { loadPmTranslations } from "../pm/i18n/loadPmTranslations"; // t3code-pm:

// English is the source text, so it never loads a chunk.
async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const module: { default: object } = await loadOptionalChunk(
    () => import(`./translations/${locale}.json`),
  );
  return { ...module.default, ...(await loadPmTranslations(locale)) }; // t3code-pm: own catalogs
}

initializeGT({
  defaultLocale: DEFAULT_LOCALE,
  locales: [...SUPPORTED_LOCALES],
  loadTranslations,
});
