import type { PmSwarmBoard, PmSwarmMember } from "@t3tools/contracts";

export type StageStatus = "not-started" | "running" | "stopped" | "waiting" | "done";

/**
 * Where each stage of a bound pipeline stands, from its workers' real states (a stage's workers are
 * the members started with that stage's role) and their `[done]` reports on the board.
 */
export function pipelineStageRows(board: PmSwarmBoard): {
  readonly stages: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly goal: string;
    readonly status: StageStatus;
    readonly members: ReadonlyArray<PmSwarmMember>;
  }>;
  readonly others: ReadonlyArray<PmSwarmMember>;
} {
  const pipeline = board.pipeline;
  if (pipeline === undefined || pipeline === null) return { stages: [], others: board.members };
  const reportedDone = new Set(
    board.posts.filter((post) => /\[done\]/i.test(post.text)).map((post) => post.sender),
  );
  const stageRoles = new Set(pipeline.stages.map((stage) => stage.role));
  const stages = pipeline.stages.map((stage) => {
    const members = board.members.filter((member) => member.role === stage.role);
    const alive = members.filter((member) => member.state !== "killed");
    const status: StageStatus =
      alive.length === 0
        ? "not-started"
        : alive.some((member) => member.state === "working")
          ? "running"
          : alive.some((member) => member.state === "stopped")
            ? "stopped"
            : alive.every((member) => reportedDone.has(member.name))
              ? "done"
              : "waiting";
    return { ...stage, status, members };
  });
  const others = board.members.filter(
    (member) => member.role === null || !stageRoles.has(member.role),
  );
  return { stages, others };
}
