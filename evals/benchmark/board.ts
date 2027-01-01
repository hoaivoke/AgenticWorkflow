import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpTest from "effect/ai/McpTest";
import * as Effect from "effect/Effect";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Layer from "effect/Layer";

import {
  layerInProcessMcpServer,
  toolkitRegistration,
} from "../../apps/server/src/mcp/McpHttpServer.ts";
import * as Invocation from "../../apps/server/src/mcp/McpInvocationContext.ts";
import * as Sqlite from "../../apps/server/src/persistence/Sqlite.ts";
import * as Pipeline from "../../apps/server/src/pipelines/PipelineService.ts";
import {
  layerFakes,
  makeWorld,
  messagesTo,
  PROJECT,
  shellFor,
} from "../../apps/server/src/swarm/Swarm.testkit.ts";
import * as Handlers from "../../apps/server/src/swarm/SwarmMcpHandlers.ts";
import { SwarmToolkit } from "../../apps/server/src/swarm/SwarmMcpTools.ts";
import * as Swarm from "../../apps/server/src/swarm/SwarmService.ts";
import * as Store from "../../apps/server/src/swarm/SwarmStore.ts";
import type { ModelSpec } from "../shared/providers.ts";

const decodeReply = Schema.decodeUnknownEffect(
  Schema.Struct({ result: Schema.String, seq: Schema.optional(Schema.Number) }),
);

export const openBoard = Effect.fn("benchmark.openBoard")(function* (spec: ModelSpec) {
  const world = makeWorld();
  const instanceId = ProviderInstanceId.make(
    { claude: "claudeAgent", agy: "antigravity", codex: "codex" }[spec.provider],
  );
  const modelSelection = { instanceId, model: spec.id };
  const coordinator = ThreadId.make("benchmark-coordinator");
  world.shells.set(
    coordinator,
    shellFor(coordinator, {
      projectId: PROJECT,
      providerInstanceId: instanceId,
      modelSelection,
      status: "running",
      activeRunId: RunId.make("benchmark"),
    }),
  );
  const resources = Swarm.layer.pipe(
    Layer.provideMerge(Store.layer),
    Layer.provideMerge(layerFakes(world)),
    Layer.provideMerge(
      Pipeline.layerTest({
        providers: [
          {
            instanceId,
            driver: instanceId,
            enabled: true,
            models: [{ slug: spec.id, name: spec.id }],
          },
        ],
      }),
    ),
    Layer.provideMerge(Sqlite.layerMemory),
  );
  const context = yield* Layer.build(resources).pipe(
    Effect.provideService(References.MinimumLogLevel, "Warning"),
  );
  const trace: string[] = [];
  const connect = Effect.fn("benchmark.connect")(function* (id: ThreadId, role: string) {
    const scope: Invocation.McpInvocationScope = {
      environmentId: EnvironmentId.make("benchmark"),
      requestNamespace: id,
      thread: { threadId: id, providerSessionId: id, providerInstanceId: instanceId },
      client: undefined,
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    };
    const registration = toolkitRegistration(SwarmToolkit, Handlers.layer).pipe(
      Layer.provide(layerInProcessMcpServer),
    );
    const client = yield* McpTest.makeClient(registration, {
      protocols: [McpProtocol.v2025_06_18],
    }).pipe(Effect.provide(context), Effect.provideService(Invocation.McpInvocationContext, scope));
    const { tools } = yield* client.listTools();
    if (!Object.keys(SwarmToolkit.tools).every((name) => tools.some((t) => t.name === name)))
      return yield* Effect.fail("Swarm tool discovery failed");
    const call = Effect.fn("benchmark.call")(function* (
      name: keyof typeof SwarmToolkit.tools,
      args: Record<string, unknown>,
    ) {
      const reply = yield* client.callTool({ name, arguments: args });
      if (reply.isError || !reply.structuredContent)
        return yield* Effect.fail(
          `${role} ${name} failed: ${reply.content.find((c) => c.type === "text")?.text.slice(0, 300)}`,
        );
      trace.push(role + "." + name + (name === "swarm" ? "." + String(args.action) : ""));
      return yield* decodeReply(reply.structuredContent);
    });
    return {
      id,
      call,
      tools,
      received: (text: string) => messagesTo(world, id).some((m) => m.text.includes(text)),
    };
  });
  const parent = yield* connect(coordinator, "coordinator");
  const add = Effect.fn("benchmark.add")(function* (name: string, brief: string) {
    yield* parent.call("swarm", {
      action: "add",
      name,
      brief,
      agent: "poteto-agent",
      workspace: "inherit",
      modelSelection,
    });
    const launch = world.launches.at(-1);
    if (
      !launch?.threadId ||
      !launch.initialMessage?.text ||
      launch.modelSelection?.model !== spec.id
    )
      return yield* Effect.fail("No matching Swarm launch");
    world.shells.set(launch.threadId, {
      ...world.shells.get(launch.threadId)!,
      providerInstanceId: instanceId,
      status: "running",
      activeRunId: RunId.make("run:" + launch.threadId),
    });
    return { ...(yield* connect(launch.threadId, name)), prompt: launch.initialMessage.text };
  });
  return { parent, add, trace };
});
