import type { PmPipelineDefinition } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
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
});
