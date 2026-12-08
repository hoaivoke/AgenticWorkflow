import type { PmPipelineDefinition, PmWorkspacePipelinesSnapshot } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  autoMatchedCatalogSkills,
  draftToPipeline,
  pipelineToDraft,
  removeStage,
  renameStage,
} from "./pipelinesStudio.logic";

const pipeline: PmPipelineDefinition = {
  name: "feature",
  description: "Build a feature",
  escalateAfter: 2,
  stages: [
    { id: "build", role: "builder", goal: "Build it", workspace: "worktree", parallel: 3 },
    { id: "check", goal: "Run checks", run: ["pnpm test"], onFail: "build" },
    { id: "review", role: "reviewer", goal: "Review", differentProviderFrom: "build" },
  ],
};

describe("pipeline drafts", () => {
  it("saves every field the editor does not show", () => {
    expect(draftToPipeline(pipelineToDraft(pipeline))).toEqual(pipeline);
  });

  it("keeps references when a stage is renamed and clears them when it is removed", () => {
    const stages = pipelineToDraft(pipeline).stages;
    const renamed = renameStage(stages, 0, "implement");
    expect(renamed.map((stage) => [stage.onFail, stage.differentProviderFrom])).toEqual([
      [undefined, undefined],
      ["implement", undefined],
      [undefined, "implement"],
    ]);
    const removed = draftToPipeline({
      ...pipelineToDraft(pipeline),
      stages: removeStage(stages, 0),
    });
    expect(removed?.stages).toEqual([
      { id: "check", goal: "Run checks", run: ["pnpm test"] },
      { id: "review", role: "reviewer", goal: "Review" },
    ]);
  });

  it("finds auto-matched catalog skills for a role without duplicating explicit ones", () => {
    const snapshot = {
      skillCatalog: [
        {
          name: "architecture-planning",
          title: "Architecture & Task Decomposition",
          description: "Plan cleanly.",
          category: "architecture",
          roles: ["architect", "product"],
          families: ["claude", "codex", "gemini"],
          instructions: "Plan first.",
          source: "built-in",
          hasDiskSkill: false,
        },
        {
          name: "tdd-verification",
          title: "TDD & Behavioral Verification",
          description: "Test first.",
          category: "testing",
          roles: ["builder"],
          families: ["claude", "codex", "gemini"],
          instructions: "Run tests.",
          source: "built-in",
          hasDiskSkill: false,
        },
      ],
    } as unknown as PmWorkspacePipelinesSnapshot;

    expect(autoMatchedCatalogSkills(snapshot, "architect", []).map((s) => s.name)).toEqual([
      "architecture-planning",
    ]);
    expect(
      autoMatchedCatalogSkills(snapshot, "architect", ["architecture-planning"]).map((s) => s.name),
    ).toEqual([]);
  });
});
