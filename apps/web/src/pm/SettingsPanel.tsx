import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { type AgentSpaceDefaultMode } from "@t3tools/contracts/pm";
import { useGT } from "gt-react";

import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { usePrimaryEnvironment } from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { runPmCommand } from "./actions";
import { pmCommands, pmSettingsQuery } from "./state";

/** Settings, Agent Space: default mode for new threads. */
export function PmSettingsPanel() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const primary = usePrimaryEnvironment();
  const environmentId = primary?.environmentId ?? null;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const query = useEnvironmentQuery(
    environmentId === null ? null : pmSettingsQuery({ environmentId, input: {} }),
  );
  const settings = query.data;
  const save = async (input: { readonly defaultMode?: AgentSpaceDefaultMode }) => {
    if (environmentId === null) return;
    const saved = await runPmCommand(
      pmCommands.settingsSet,
      { environmentId, input },
      gt`Could not save the setting`,
    );
    if (saved !== null) query.refresh();
  };
  const modeItems: ReadonlyArray<{ value: AgentSpaceDefaultMode; label: string }> = [
    { value: "swarm", label: gt`Swarm` },
    { value: "single", label: gt`Single agent` },
  ];
  return (
    <SettingsPageContainer>
      <SettingsSection id="agent-space-mode" title={gt`New threads`}>
        <SettingsRow
          {...searchableSetting("agent-space-default-mode")}
          description={gt`Swarm: the first message makes the thread a coordinator that does small work itself and starts worker agents when the task splits. Single agent: one agent does the work. Start a message with /solo or /swarm to choose for one thread.`}
          control={
            <Select
              items={modeItems}
              value={settings?.defaultMode ?? "swarm"}
              disabled={settings === null || !canWrite}
              onValueChange={(mode) => {
                if (mode === null) return;
                void save({ defaultMode: mode });
              }}
            >
              <SelectTrigger size="xs" className="w-32" aria-label={gt`Default mode`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {modeItems.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          }
        />
      </SettingsSection>
    </SettingsPageContainer>
  );
}
