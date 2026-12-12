// t3code-pm: end4-pC is a Material 3 Expressive / Hyprland rice-inspired built-in theme.
import type { ThemeDefinition } from "@t3tools/shared/themePalettes";

import end4Css from "../../../../docs/pm/theme/pm3code-end4.css?raw";
import { ghostexColors } from "./ghostexTheme";

export const PM_END4_THEME: ThemeDefinition = {
  id: "pm-end4",
  label: "end4-pC",
  appearance: "dark",
  colors: ghostexColors(end4Css),
  css: end4Css,
};
