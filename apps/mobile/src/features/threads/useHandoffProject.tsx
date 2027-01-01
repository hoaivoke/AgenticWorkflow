import { StackActions, useNavigation } from "@react-navigation/native";
import {
  type HandoffProjectPick,
  handoffProjectStep,
} from "@t3tools/client-runtime/handoff-request";
import {
  getCloneDirectoryName,
  projectSubdirectory,
} from "@t3tools/client-runtime/operations/projects";
import {
  AuthOrchestrationOperateScope,
  AuthSourceControlWriteScope,
} from "@t3tools/contracts/auth";
import type { ProjectId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadHandoffOption } from "@t3tools/contracts/rpc";
import { withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { useProject, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { SettingsSection } from "../settings/components/SettingsSection";

export function useHandoffProject(
  threadRef: ScopedThreadRef,
  option: ThreadHandoffOption | undefined,
  disabled: boolean,
  suggested?: ProjectId,
  turnItemId?: TurnItemId,
) {
  const gt = useGT();
  const navigation = useNavigation();
  const thread = useThreadShell(threadRef);
  const source = useProject(
    thread ? { environmentId: threadRef.environmentId, projectId: thread.projectId } : null,
  );
  const targetId = option?.environmentId;
  const mayClone = useEnvironmentScope(targetId ?? null, AuthSourceControlWriteScope);
  const mayCreate = useEnvironmentScope(targetId ?? null, AuthOrchestrationOperateScope);
  const [picked, setPicked] = useState<HandoffProjectPick>();
  const { projects, project, needsProject, ...step } = handoffProjectStep(
    option,
    picked,
    suggested,
  );
  const remoteUrl = withoutRemoteUrlCredentials(
    source?.repositoryIdentity?.origin?.remoteUrl ??
      source?.repositoryIdentity?.locator.remoteUrl ??
      "",
  );

  return {
    projectId: project?.id,
    needsProject,
    clone:
      step.clone && targetId && mayClone && mayCreate && remoteUrl
        ? () =>
            navigation.dispatch(
              StackActions.push("AddProjectDestination", {
                environmentId: targetId,
                remoteUrl,
                repositoryTitle: source?.title,
                repositoryName: getCloneDirectoryName(remoteUrl),
                subdirectory: source
                  ? projectSubdirectory(source.repositoryIdentity?.rootPath, source.workspaceRoot)
                  : "",
                handoff: { ...threadRef, turnItemId },
              }),
            )
        : undefined,
    picker:
      projects.length > 0 ? (
        <SettingsSection title={gt`Choose a project`}>
          {projects.map((candidate, index) => (
            <ListChoiceRow
              key={candidate.id}
              label={candidate.title}
              description={candidate.workspaceRoot}
              selected={project?.id === candidate.id}
              separated={index > 0}
              disabled={disabled}
              onPress={() => {
                if (targetId) setPicked({ environmentId: targetId, projectId: candidate.id });
              }}
            />
          ))}
        </SettingsSection>
      ) : null,
  };
}
