import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const dispatch = vi.fn();
vi.mock("@react-navigation/native", () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
  useNavigation: () => ({ dispatch }),
}));
vi.mock("../../state/entities", () => ({
  useThreadShell: () => ({ projectId: "project-source" }),
  useProject: () => ({
    title: "web",
    workspaceRoot: "/home/me/repo/apps/web",
    repositoryIdentity: {
      canonicalKey: "github.com/acme/repo",
      rootPath: "/home/me/repo",
      locator: { remoteUrl: "https://github.com/acme/repo.git" },
    },
  }),
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({ label }: { label: string }) => <p>{label}</p>,
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children: ReactNode }) => children,
}));

const { useHandoffProject } = await import("./useHandoffProject");

it("clones a nested source project with its folder below the repository root", () => {
  let clone: (() => void) | undefined;
  function Probe() {
    const result = useHandoffProject(
      { environmentId: EnvironmentId.make("env-source"), threadId: ThreadId.make("thread-1") },
      {
        environmentId: EnvironmentId.make("env-target"),
        label: "Target",
        destination: { _tag: "clone", reason: "Not there yet." },
        projectId: null,
        reason: "Not there yet.",
      },
      false,
    );
    useLayoutEffect(() => {
      clone = result.clone;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<Probe />));
  clone!();
  act(() => root.unmount());

  expect(dispatch).toHaveBeenCalledWith({
    name: "AddProjectDestination",
    params: expect.objectContaining({
      environmentId: EnvironmentId.make("env-target"),
      remoteUrl: "https://github.com/acme/repo.git",
      subdirectory: "apps/web",
    }),
  });
});
