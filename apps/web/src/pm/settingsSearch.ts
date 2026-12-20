import { msg } from "gt-react";

export const PM_SETTINGS_PATH = "/settings/project-managers" as const;

/** Agent Space's entries in Settings search. */
export const PM_SETTINGS_SEARCH_ITEMS = [
  {
    id: "agent-space-default-mode",
    title: msg("Default mode"),
    to: PM_SETTINGS_PATH,
    searchTerms: [msg("swarm single agent solo coordinator workers new thread default mode")],
  },
  {
    id: "pm-app-update-checks",
    title: msg("Check for app updates automatically"),
    to: "/settings/maintenance",
    searchTerms: [msg("agent space desktop app new version release github auto update off")],
  },
] as const;

export const PM_SETTINGS_LABEL = msg("Agent Space");
