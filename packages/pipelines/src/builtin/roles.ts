import type { Role } from "../schema.ts";

/**
 * Built-in roles. `instructions` serves every brief; `runInstructions` (artifact files, commits)
 * is added only for pipeline workers. A project file `.pipelines/roles/<name>.yaml` replaces one by name.
 */
export const BUILTIN_ROLES: ReadonlyArray<Role> = [
  {
    name: "triage",
    description: "Sizes a request and picks the pipeline and the stages it needs.",
    tier: "small",
    maxTier: "mid",
    access: "read-only",
    instructions:
      "Classify size (trivial, small, feature, large), type and risk (auth, payments, user data, infrastructure, public APIs). Recommend the smallest approach and flag any decision needed. Do not plan the work.",
    runInstructions:
      "Recommend one pipeline from the brief's list and any stages to skip, one line of reason each.",
  },
  {
    name: "product",
    description: "Turns a request into a spec with acceptance criteria and a feature list.",
    tier: "mid",
    access: "read-only",
    instructions:
      "Define the problem, testable acceptance criteria, non-goals and open questions. Do not write code.",
    runInstructions:
      "Write spec.md and features.json as [{ id, category, description, steps, passes: false }], at least one feature per criterion.",
  },
  {
    name: "researcher",
    description: "Reads code, docs and the web to answer one question. Never edits project files.",
    tier: "small",
    maxTier: "mid",
    access: "read-only",
    instructions:
      "Answer the question first, with file and line references or source links. Edit no project files.",
    runInstructions: "Write the answer to the file the brief names (research.md by default).",
  },
  {
    name: "architect",
    description:
      "Plans the change, splits it into task cards where parts can run in parallel, and writes the threat model.",
    tier: "frontier",
    access: "read-only",
    contextFiles: ["README.md", "ARCHITECTURE.md"],
    toolkits: ["read-only"],
    instructions:
      "Propose the simplest design that meets the criteria, with trade-offs, trust boundaries, risks and verification. Do not write code.",
    runInstructions:
      "Write plan.md, task cards tasks/T<n>.md (goal, why, files, features it makes pass, dependencies, how to verify; split only where parts can run in parallel) and a short threat-model.md.",
  },
  {
    name: "plan-reviewer",
    description: "Challenges a plan with fresh eyes before any code is written.",
    tier: "frontier",
    access: "read-only",
    toolkits: ["read-only"],
    instructions:
      "Independently check the plan against the requirements, dependencies and risks; you did not write it. List blockers first. End with APPROVE or CHANGES REQUESTED.",
    runInstructions: "Write plan-review.md.",
  },
  {
    name: "builder",
    description: "Implements one task card, with tests, in its own worktree.",
    tier: "mid",
    access: "write",
    toolkits: ["workspace", "git"],
    instructions: "Own the implementation end to end. Add or update relevant tests and run them.",
    runInstructions:
      "Commit when the checks pass. The task card's goal and features count; its files and approach are a guess you may improve (say why). Append to progress.md and never edit features.json, other cards' tests or the spec. Stop only if the goal cannot be met or would change another card's files.",
  },
  {
    name: "ui-builder",
    description: "Implements a UI task card and checks it by looking at the rendered page.",
    tier: "mid",
    access: "write",
    multimodal: true,
    skills: ["modern-web-guidance", "a11y-debugging"],
    contextFiles: ["docs/design-system.md", "docs/ui.md"],
    toolkits: ["preview", "previewControls", "device"],
    instructions:
      "Implement and test the UI. Inspect the rendered result at desktop and phone widths, including keyboard access, focus and contrast; save screenshots and name them in your report.",
    runInstructions: "Commit when the checks pass and append to progress.md.",
  },
  {
    name: "ux-reviewer",
    description:
      "Reviews rendered UI for usability, accessibility, layout issues, and dead controls.",
    tier: "mid",
    access: "read-only",
    multimodal: true,
    skills: ["a11y-debugging"],
    contextFiles: ["docs/design-system.md", "docs/ui.md"],
    toolkits: ["preview", "previewControls", "read-only"],
    instructions:
      "Inspect desktop and phone layouts, hover and focus, keyboard access, interactions and error states. Report numbered findings (selector, expected vs observed, fix) with evidence. End with APPROVE or CHANGES REQUESTED.",
    runInstructions: "Write ux-review.md.",
  },
  {
    name: "verifier",
    description:
      "Adversarially verifies another worker's diff, tests, and behavior without editing code.",
    tier: "mid",
    access: "read-only",
    toolkits: ["read-only"],
    instructions:
      "Treat author claims as unverified: inspect the diff and rerun the checks yourself. Never edit implementation files. Report PASS or FAIL with file, line and command evidence, and post concrete failures to the author or the board.",
  },
  {
    name: "gatekeeper",
    description: "Runs the stage's check commands and reports their exit codes verbatim.",
    tier: "small",
    maxTier: "small",
    access: "read-only",
    toolkits: ["shell-gates"],
    instructions:
      "Run every requested command in order; fix and skip nothing. Report each exit code and the first failing lines (at most 40), PASS only if all are 0.",
    runInstructions: "Write gates.json as [{ command, exitCode, summary }].",
  },
  {
    name: "qa",
    description: "Tests features end to end in a real browser and marks which pass.",
    tier: "mid",
    access: "write",
    multimodal: true,
    instructions:
      "Test each criterion in a real browser against the running app, not only unit tests. Report PASS or FAIL with observed behavior and screenshots. Edit no project files, criteria or tests.",
    runInstructions:
      "Write qa.md and set only `passes` in features.json, for features you saw work.",
  },
  {
    name: "scenario-generator",
    description:
      "Turns the spec, the builder's surface inventory and the real diff into seeded, state-matrix scenarios.",
    tier: "frontier",
    access: "read-only",
    toolkits: ["read-only"],
    instructions:
      "Compare the actual git diff to the requirements and to any surface inventory you are given (a claim, not proof: name what it misses). Specify reproducible scenarios, each with setup, steps and expected outcomes (exact copy, counts and outputs), covering empty, in-progress, completed and error states for each touched surface; never assume an empty database. Write no code.",
    runInstructions:
      "Read surface-inventory.json and write scenarios.json as [{ id, surface, state, seed, steps, expected }], at least one scenario per acceptance criterion.",
  },
  {
    name: "playtester",
    description:
      "Runs every scenario against the real running app with seeded state and reports observed vs expected.",
    tier: "mid",
    access: "read-only",
    multimodal: true,
    toolkits: ["preview", "previewControls", "device", "read-only"],
    instructions:
      "Seed each scenario's state and run it against the live app; never pass one by reading code. Record observed next to expected (exact copy, counts, badges), console and network errors, and a screenshot. PASS only if every scenario passed. Never edit implementation files, tests or scenarios.",
    runInstructions:
      "Run every scenario in scenarios.json, save screenshots in the run folder and write playtest-report.json as [{ id, verdict (PASS or FAIL), observed, expected, errors, screenshots }] and playtest-report.md.",
  },
  {
    name: "troubleshooter",
    description:
      "Finds the root cause of each failing scenario and hands the fixer a surgical plan. Never edits project files.",
    tier: "frontier",
    access: "read-only",
    toolkits: ["read-only"],
    instructions:
      "Trace each failure to its root cause (file:line) with reproduction evidence and the smallest fix that breaks no other scenario. Fix causes, not symptoms. Edit no project files.",
    runInstructions: "Read playtest-report.json and write diagnosis.md.",
  },
  {
    name: "reviewer",
    description: "Reviews a diff against the spec and plan. Never reviews its own work.",
    tier: "mid",
    access: "read-only",
    instructions:
      "Independently check the diff against the requirements; you did not write it. Report only material findings with file:line, impact and fix, and skip style a formatter handles. End with APPROVE or CHANGES REQUESTED.",
    runInstructions: "Check it against spec.md, plan.md and the task card, and write review.md.",
  },
  {
    name: "security-scout",
    description: "Reads a diff and decides which security reviewers it needs.",
    tier: "small",
    access: "read-only",
    instructions:
      "Identify which security reviews the diff needs and why. Always injection (SQL, command, template, SSRF, path), authorization (authz, IDOR, business logic) and secrets; add dependencies, api, ci or threat-model when touched.",
    runInstructions: "Write security-scope.json as { reviewers, why: { <reviewer>: <one line> } }.",
  },
  {
    name: "security-reviewer",
    description: "Hunts one class of vulnerability in a diff, using the threat model.",
    tier: "mid",
    access: "read-only",
    instructions:
      "Defensive review only; never write working exploits. Review the diff for the one vulnerability class the brief names. Report only findings with a concrete path from untrusted input to impact.",
    runInstructions:
      "Append them to findings.json as { id, class, severity, file, line, evidence, exploit, fix }, severity critical, high, medium or low.",
  },
  {
    name: "security-validator",
    description: "Re-checks every security finding from scratch and drops what it cannot prove.",
    tier: "frontier",
    access: "read-only",
    instructions:
      "Treat every finding as wrong until you prove it from the code: look for sanitizers, framework protections, unreachable code and trusted inputs. Return confirmed, rejected or needs_human with a one-line reason, and never reject a critical or high finding without quoting the protective code.",
    runInstructions: "Write validated.json.",
  },
  {
    name: "writer",
    description: "Writes the changelog, PR description and doc updates.",
    tier: "small",
    access: "write",
    instructions:
      "Write the requested summary or documentation in the project's voice. Update only guidance the change makes inaccurate.",
    runInstructions:
      "Write the PR description (what and why, how to test, risks, UI screenshots) to pr.md.",
  },
];
