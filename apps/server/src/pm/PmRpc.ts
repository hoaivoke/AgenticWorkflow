import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  PM_WS_METHODS,
  PmError,
  PmRpcGroup,
  type PmSubscribeEvent,
  RpcScopeAuthorization,
} from "@t3tools/contracts";

import { AgentSpaceSettings } from "../agentspace/AgentSpaceSettings.ts";
import { RpcInstrumentation } from "../observability/RpcInstrumentation.ts";
import { PipelineService } from "../pipelines/PipelineService.ts";
import { SwarmService } from "../swarm/SwarmService.ts";

// The middlewares the server group runs, so these handlers spread into its `.of`.
const PmServerRpcGroup =
  PmRpcGroup.middleware(RpcScopeAuthorization).middleware(RpcInstrumentation);

const missing = new PmError({
  code: "unavailable",
  message: "This server runs without Agent Space services.",
});

// Servers built without the Agent Space layer (upstream's own tests) still answer cleanly.
const refuse = () => Effect.fail(missing);
const refuseStream = () => Stream.fail(missing);
const unavailableHandlers = PmServerRpcGroup.of({
  [PM_WS_METHODS.subscribe]: refuseStream,
  [PM_WS_METHODS.settingsGet]: refuse,
  [PM_WS_METHODS.settingsSet]: refuse,
  [PM_WS_METHODS.swarmGet]: () => Effect.succeed(null),
  [PM_WS_METHODS.swarmSubscribe]: () => Stream.succeed(null),
  [PM_WS_METHODS.swarmPost]: refuse,
  [PM_WS_METHODS.pipelinesGet]: refuse,
  [PM_WS_METHODS.roleSave]: refuse,
  [PM_WS_METHODS.roleDelete]: refuse,
  [PM_WS_METHODS.pipelineSave]: refuse,
  [PM_WS_METHODS.pipelineDelete]: refuse,
});

/** Thin transport: each handler delegates to Agent Space services. */
export const makePmRpcHandlers = Effect.gen(function* () {
  const settings = Option.getOrUndefined(yield* Effect.serviceOption(AgentSpaceSettings));
  const swarm = Option.getOrUndefined(yield* Effect.serviceOption(SwarmService));
  const pipelines = Option.getOrUndefined(yield* Effect.serviceOption(PipelineService));
  if (settings === undefined && swarm === undefined && pipelines === undefined) {
    return unavailableHandlers;
  }
  const settingsCall = <A>(
    run: (service: AgentSpaceSettings["Service"]) => Effect.Effect<A, PmError>,
  ) => (settings === undefined ? Effect.fail(missing) : run(settings));
  const swarmCall = <A>(run: (service: SwarmService["Service"]) => Effect.Effect<A, PmError>) =>
    swarm === undefined ? Effect.fail(missing) : run(swarm);
  const pipelinesCall = <A>(
    run: (service: PipelineService["Service"]) => Effect.Effect<A, PmError>,
  ) => (pipelines === undefined ? Effect.fail(missing) : run(pipelines));

  return PmServerRpcGroup.of({
    [PM_WS_METHODS.subscribe]: () =>
      swarm === undefined
        ? Stream.succeed({ enabled: false, pms: [], swarms: [] } satisfies PmSubscribeEvent)
        : swarm
            .subscribeSidebarSummaries()
            .pipe(Stream.map((swarms): PmSubscribeEvent => ({ enabled: false, pms: [], swarms }))),
    [PM_WS_METHODS.settingsGet]: () => settingsCall((service) => service.getSettings),
    [PM_WS_METHODS.settingsSet]: (input) => settingsCall((service) => service.setSettings(input)),
    [PM_WS_METHODS.swarmGet]: ({ threadId, beforeSeq, postLimit }) =>
      swarm === undefined
        ? Effect.succeed(null)
        : swarm.getBoardForThread(threadId, { beforeSeq, postLimit }),
    [PM_WS_METHODS.swarmSubscribe]: ({ threadId }) =>
      swarm === undefined ? Stream.succeed(null) : swarm.subscribeBoard(threadId),
    [PM_WS_METHODS.swarmPost]: ({ threadId, text, channel }) =>
      swarmCall((service) => service.postFromUser(threadId, text, channel)),
    [PM_WS_METHODS.pipelinesGet]: ({ projectId }) =>
      pipelinesCall((service) => service.snapshotFor(projectId)),
    [PM_WS_METHODS.roleSave]: ({ projectId, role, previousName }) =>
      pipelinesCall((service) => service.saveRole({ projectId, role, previousName })),
    [PM_WS_METHODS.roleDelete]: ({ projectId, name }) =>
      pipelinesCall((service) => service.deleteRole({ projectId, name })),
    [PM_WS_METHODS.pipelineSave]: ({ projectId, pipeline, previousName }) =>
      pipelinesCall((service) => service.savePipeline({ projectId, pipeline, previousName })),
    [PM_WS_METHODS.pipelineDelete]: ({ projectId, name }) =>
      pipelinesCall((service) => service.deletePipeline({ projectId, name })),
  });
});

/** Captures Agent Space services where the WebSocket route is built, for each connection. */
export const capturePmService = Effect.gen(function* () {
  const settings = yield* Effect.serviceOption(AgentSpaceSettings);
  const swarm = yield* Effect.serviceOption(SwarmService);
  const pipelines = yield* Effect.serviceOption(PipelineService);
  return Layer.mergeAll(
    Option.isNone(settings) ? Layer.empty : Layer.succeed(AgentSpaceSettings, settings.value),
    Option.isNone(swarm) ? Layer.empty : Layer.succeed(SwarmService, swarm.value),
    Option.isNone(pipelines) ? Layer.empty : Layer.succeed(PipelineService, pipelines.value),
  );
});
