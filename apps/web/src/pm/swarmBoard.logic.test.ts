import type { PmSwarmBoard, PmSwarmMember } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { pipelineStageRows } from "./swarmBoard.logic";

const member = (
  name: string,
  role: string | null,
  state: PmSwarmMember["state"],
): PmSwarmMember => ({
  swarmId: "swarm-1",
  name,
  threadId: `thread:${name}`,
  role,
  workspaceMode: "inherit",
  channels: ["main"],
  primaryChannel: "main",
  addedBy: "coordinator",
  state,
  waitSinceSeq: 0,
  mentionsOnly: true,
  createdAt: "2026-11-30T00:00:00.000Z",
});

const board = (members: ReadonlyArray<PmSwarmMember>, doneBy: ReadonlyArray<string>) =>
  ({
    swarm: {
      swarmId: "swarm-1",
      projectId: "project-1",
      coordinatorThreadId: "thread:coord",
      title: "Swarm",
      status: "active",
      nextSeq: doneBy.length + 1,
      createdAt: "2026-11-30T00:00:00.000Z",
      updatedAt: "2026-11-30T00:00:00.000Z",
    },
    members,
    channels: [],
    posts: doneBy.map((sender, index) => ({
      swarmId: "swarm-1",
      seq: index + 1,
      channel: "main",
      sender,
      text: "@coordinator [done] finished",
      mentions: ["coordinator"],
      createdAt: "2026-11-30T00:00:00.000Z",
    })),
    pipeline: {
      name: "quick-fix",
      stages: [
        { id: "build", role: "builder", goal: "Build it." },
        { id: "gates", role: "gatekeeper", goal: "Run checks." },
        { id: "review", role: "reviewer", goal: "Review it." },
      ],
    },
    viewerRole: "coordinator",
    viewerName: "coordinator",
  }) satisfies PmSwarmBoard;

describe("pipelineStageRows", () => {
  it("places workers under the stage their role runs and reads status from real states", () => {
    const rows = pipelineStageRows(
      board(
        [
          member("builder", "builder", "waiting"),
          member("reviewer", "reviewer", "working"),
          member("scout", "researcher", "waiting"),
        ],
        ["builder"],
      ),
    );
    expect(rows.stages.map((stage) => [stage.id, stage.status])).toEqual([
      ["build", "done"],
      ["gates", "not-started"],
      ["review", "running"],
    ]);
    expect(rows.others.map((other) => other.name)).toEqual(["scout"]);
  });

  it("shows a stopped stage, and a waiting one whose workers have not reported", () => {
    const rows = pipelineStageRows(
      board([member("b1", "builder", "stopped"), member("r1", "reviewer", "waiting")], []),
    );
    expect(rows.stages.map((stage) => stage.status)).toEqual(["stopped", "not-started", "waiting"]);
  });

  it("lists every member when no pipeline is bound", () => {
    const rows = pipelineStageRows({
      ...board([member("a", "builder", "working")], []),
      pipeline: null,
    });
    expect(rows.stages).toEqual([]);
    expect(rows.others.map((other) => other.name)).toEqual(["a"]);
  });
});
