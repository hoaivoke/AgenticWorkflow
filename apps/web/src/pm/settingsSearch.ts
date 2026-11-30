import { msg } from "gt-react";

export const PM_SETTINGS_PATH = "/settings/project-managers" as const;

/** The PM page's entries in Settings search. */
export const PM_SETTINGS_SEARCH_ITEMS = [
  {
    id: "agent-space-default-mode",
    title: msg("Default mode"),
    to: PM_SETTINGS_PATH,
    searchTerms: [msg("swarm single agent solo coordinator workers new thread default mode")],
  },
  {
    id: "project-managers",
    title: msg("Project Managers (Agent Space)"),
    to: PM_SETTINGS_PATH,
    searchTerms: [msg("pm project manager coordinator workers turn off on")],
  },
  {
    id: "pm-playbook-overrides",
    title: msg("Playbook overrides"),
    to: PM_SETTINGS_PATH,
    searchTerms: [msg("pm project manager playbook rules every pm")],
  },
  {
    id: "pm-t3-import",
    title: msg("Import from T3 Code"),
    to: PM_SETTINGS_PATH,
    searchTerms: [msg("t3 code import threads replace projects settings follow launch")],
  },
  {
    id: "pm-app-update-checks",
    title: msg("Check for app updates automatically"),
    to: "/settings/maintenance",
    searchTerms: [msg("pm3code desktop app new version release github auto update off")],
  },
] as const;

/** The keybinding's label in Settings, Keybindings. */
export const PM_NEW_COMMAND_LABEL = msg("Project Manager: New");
export const PM_FOCUS_INBOX_COMMAND_LABEL = msg("Project Manager: Focus Inbox");

export const PM_SETTINGS_LABEL = msg("Project managers");
