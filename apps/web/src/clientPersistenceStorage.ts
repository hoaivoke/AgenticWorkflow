import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts/settings";
import { SavedClientSettings } from "@t3tools/shared/clientSettingsFile";

import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  let raw: string | null;
  try {
    raw = window.localStorage.getItem(CLIENT_SETTINGS_STORAGE_KEY);
  } catch {
    return getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, SavedClientSettings);
  }
  if (raw === null) {
    return null;
  }

  const settings: ClientSettings | null = getLocalStorageItem(
    CLIENT_SETTINGS_STORAGE_KEY,
    SavedClientSettings,
  );
  if (settings === null) {
    return null;
  }

  // t3code-pm: persist the one-time math default migration so subsequent loads do not re-apply it.
  let needsMigrationWriteback = false;
  try {
    const parsed: unknown = JSON.parse(raw);
    needsMigrationWriteback =
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).pmMathDefaultMigrated !== true;
  } catch {
    needsMigrationWriteback = false;
  }
  if (needsMigrationWriteback) {
    try {
      setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
    } catch {
      // Read-only or quota-full storage still returns the migrated settings in memory.
    }
  }
  return settings;
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
export function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
