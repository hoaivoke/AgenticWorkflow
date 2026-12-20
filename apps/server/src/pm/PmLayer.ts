import * as Layer from "effect/Layer";

import * as AgentSpaceSettings from "../agentspace/AgentSpaceSettings.ts";
import * as Pstack from "../agentspace/Pstack.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as PipelineService from "../pipelines/PipelineService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SwarmService from "../swarm/SwarmService.ts";
import * as SwarmStore from "../swarm/SwarmStore.ts";

// One memoized instance so RPC, MCP and Swarm agree.
const layerPipelines = PipelineService.layer.pipe(Layer.provide(RuntimeLayer.layerProjectService));

const layerSwarm = SwarmService.layer.pipe(
  Layer.provideMerge(SwarmStore.layer),
  Layer.provideMerge(layerPipelines),
);

/** Agent Space services (Swarm, pstack, tier routing, default mode settings). Memoized to one instance. */
export const layer = Layer.mergeAll(AgentSpaceSettings.layer, Pstack.layer, layerSwarm);

/** Starts the Swarm wakeup/idle watcher once the server is active. */
export const layerWatcher = SwarmService.layerWatcher.pipe(
  Layer.provide(layer),
  Layer.provide(Scheduler.layer),
);
