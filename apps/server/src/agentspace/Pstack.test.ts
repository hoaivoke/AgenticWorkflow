import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { materializePstack } from "./Pstack.ts";
import { PSTACK_COMMIT } from "./pstack.generated.ts";

it.effect("writes the pinned pstack once, keeps scripts executable, and prunes older pins", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    yield* fs.makeDirectory(`${stateDir}/pstack/000000000000`, { recursive: true });

    const root = yield* materializePstack(stateDir);
    assert.equal(root, `${stateDir}/pstack/${PSTACK_COMMIT.slice(0, 12)}`);
    assert.include(
      yield* fs.readFileString(`${root}/agents/poteto-agent.md`),
      "skills/poteto-mode/SKILL.md",
    );
    const harness = yield* fs.readFileString(`${root}/docs/harness/agent-space.md`);
    assert.include(harness, `\`<pstack>\` means \`${root}\``);
    assert.include(harness, '`swarm` action `"add"`');
    const script = yield* fs.stat(`${root}/skills/poteto-mode/scripts/watch-pr/watch-pr`);
    assert.equal(script.mode & 0o111, 0o111);
    assert.deepEqual(yield* fs.readDirectory(`${stateDir}/pstack`), [PSTACK_COMMIT.slice(0, 12)]);

    // A second start reuses the copy and still refreshes the harness doc.
    yield* fs.remove(`${root}/docs/harness/agent-space.md`);
    assert.equal(yield* materializePstack(stateDir), root);
    assert.isTrue(yield* fs.exists(`${root}/docs/harness/agent-space.md`));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
