import { describe, expect, it } from "@effect/vitest";

import {
  isSyntheticProbeBelow,
  makeBenchmarkPathMatcher,
  makeOwnableSessionRootMatcher,
} from "./benchmarkScratchPaths.ts";

const isBenchmarkPath = makeBenchmarkPathMatcher([
  "/var/folders/ab/c1d2e3f4/T",
  "/private/tmp",
  "/var/tmp",
]);

describe("makeBenchmarkPathMatcher", () => {
  it("matches eval run folders under the temp root, in both macOS spellings", () => {
    for (const candidate of [
      "/private/var/folders/ab/c1d2e3f4/T/live-harness-v63P8D/cwd",
      "/var/folders/ab/c1d2e3f4/T/live-harness-sxZjxV/cwd",
      "/private/var/folders/ab/c1d2e3f4/T/live-harness-v63P8D/probe-UXyH54/cwd",
      "/var/folders/ab/c1d2e3f4/T/swarm-sizing-cli-cwd-Ab12",
      "/var/folders/ab/c1d2e3f4/T/swarm-sizing-sandbox-Ab12/work",
      "/private/tmp/t3-test-signal-Zz9/repo",
      "/tmp/t3-pr-eval-Qq1",
      "/var/folders/ab/c1d2e3f4/T/t3-title-evaluation-Qq1",
      "/var/folders/ab/c1d2e3f4/T/t3-voice-eval-Qq1",
      "/var/folders/ab/c1d2e3f4/T/t3-workflow-eval-Qq1/",
    ]) {
      expect(isBenchmarkPath(candidate), candidate).toBe(true);
    }
  });

  it("matches Claude scratchpad probes, in both macOS spellings", () => {
    const session = "claude-501/-Users-hoai-AgenticWorkflow/5a967f37-7e9d-44a3-b96a-30639d24436a";
    for (const candidate of [
      `/private/tmp/${session}/scratchpad/agy2/cwd`,
      `/tmp/${session}/scratchpad/agy1.XqT8`,
      `/private/tmp/${session}/scratchpad`,
    ]) {
      expect(isBenchmarkPath(candidate), candidate).toBe(true);
    }
  });

  it("matches external agent-repro trial folders, in both macOS spellings", () => {
    for (const candidate of [
      "/private/tmp/agent-repro.7BbRERzq/gemini-4-hydrogen-medium-1797249732976/trial-iZibMu",
      "/tmp/agent-repro.7BbRERzq/gpt-6-sol-1797249732976/trial-Ab12/sub/dir",
      "/var/folders/ab/c1d2e3f4/T/agent-repro.Xy/m-1797249732976/trial-q/",
    ]) {
      expect(isBenchmarkPath(candidate), candidate).toBe(true);
    }
    for (const candidate of [
      "/private/tmp/agent-repro.7BbRERzq",
      "/private/tmp/agent-repro.7BbRERzq/notes",
      "/private/tmp/agent-repro.7BbRERzq/gemini-medium/trial-iZibMu",
      "/private/tmp/agent-repro-tool/gemini-1797249732976/trial-iZibMu",
      "/Users/hoai/agent-repro.x/m-1797249732976/trial-a",
    ]) {
      expect(isBenchmarkPath(candidate), candidate).toBe(false);
    }
  });

  it("keeps genuine projects and user temp repos importable", () => {
    for (const candidate of [
      "/Users/hoai/cwd",
      "/Users/hoai/work/live-harness-notes",
      "/private/tmp/cwd",
      "/private/tmp/my-repo",
      "/var/folders/ab/c1d2e3f4/T/my-repo/cwd",
      "/private/var/folders/ab/c1d2e3f4/T/scratch/cwd",
      "/private/tmp/scratchpad/project",
      "/private/tmp/claude-501/-Users-hoai-AgenticWorkflow/5a967f37/other/cwd",
      "/private/tmp/claude-hooks/repo",
      "/var/folders/ab/c1d2e3f4/T",
      "/var/folders/ab/c1d2e3f4/Tlive-harness-x/cwd",
      "/Users/hoai/live-harness-x/cwd",
    ]) {
      expect(isBenchmarkPath(candidate), candidate).toBe(false);
    }
  });
});

describe("makeOwnableSessionRootMatcher", () => {
  const isOwnable = makeOwnableSessionRootMatcher(["/var/folders/ab/c1d2e3f4/T", "/private/tmp"]);

  it("lets only benchmark folders claim ownership", () => {
    expect(isOwnable("/private/var/folders/ab/c1d2e3f4/T/live-harness-v63P8D/cwd")).toBe(true);
    expect(isOwnable("/var/folders/ab/c1d2e3f4/T/swarm-sizing-cli-cwd-Ab12")).toBe(true);
  });

  it("refuses the temp root, user repos, real folders, and synthetic probes", () => {
    for (const candidate of [
      "/var/folders/ab/c1d2e3f4/T",
      "/private/tmp/my-repo",
      "/Users/hoai/work",
      "/Users/hoai/work/live-harness-notes",
      "/private/tmp/live-harness-x/probe-UXyH54/cwd",
    ]) {
      expect(isOwnable(candidate), candidate).toBe(false);
    }
  });
});

describe("isSyntheticProbeBelow", () => {
  it("flags probe folders below a root only", () => {
    expect(isSyntheticProbeBelow("/tmp/live-harness-a", "/tmp/live-harness-a/probe-x/cwd")).toBe(
      true,
    );
    expect(isSyntheticProbeBelow("/tmp/live-harness-a", "/tmp/live-harness-a/cwd")).toBe(false);
    expect(
      isSyntheticProbeBelow("/tmp/probe-a/live-harness-a", "/tmp/probe-a/live-harness-a/cwd"),
    ).toBe(false);
  });
});
