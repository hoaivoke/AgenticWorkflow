import { expect, it } from "@effect/vitest";
import {
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
} from "@t3tools/client-runtime/connection";
import type { RpcSession } from "@t3tools/client-runtime/rpc";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentQueryStore } from "@t3tools/client-runtime/state/query-persistence";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PM_WS_METHODS, type PmSubscribeEvent } from "@t3tools/contracts/pm";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import * as TestClock from "effect/testing/TestClock";

import { createPmClient } from "./atoms.ts";

const environmentId = EnvironmentId.make("env");
const row = (id: string) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
  }) as EnvironmentThreadShell;
const rows = [row("coordinator"), row("worker"), row("plain")];
const swarmOf = (workerId: string): PmSubscribeEvent => ({
  enabled: false,
  pms: [],
  swarms: [
    {
      coordinatorThreadId: ThreadId.make("coordinator"),
      workerThreadIds: [ThreadId.make(workerId)],
    },
  ],
});
const event = swarmOf("worker");

/** One app launch on `disk`: every list it showed until it showed `until` and saved the answer. */
const launch = Effect.fnUntraced(function* (input: {
  readonly disk: Map<string, string>;
  readonly answer: Option.Option<PmSubscribeEvent>;
  readonly pm?: boolean;
  /** The disk operation that never returns. */
  readonly stalled?: "load" | "save";
  /** What the server pushes after `answer`. */
  readonly thenAnswer?: PmSubscribeEvent;
  readonly until: ReadonlyArray<string>;
}) {
  const settled = yield* Deferred.make<void>();
  const shown: Array<ReadonlyArray<string>> = [];
  let answerSaved = Option.isNone(input.answer) || input.stalled === "save";
  const settle = () => {
    if (answerSaved && shown.at(-1)?.join() === input.until.join()) {
      Deferred.doneUnsafe(settled, Effect.void);
    }
  };
  const session = yield* SubscriptionRef.make(
    Option.map(
      input.answer,
      (answer) =>
        ({
          client: {
            [PM_WS_METHODS.subscribe]: () =>
              Stream.fromIterable(
                input.thenAnswer === undefined ? [answer] : [answer, input.thenAnswer],
              ).pipe(Stream.concat(Stream.never)),
          },
        }) as unknown as RpcSession,
    ),
  );
  const supervisor = {
    target: new PrimaryConnectionTarget({
      environmentId,
      label: "env",
      httpBaseUrl: "https://env.example.test",
      wsBaseUrl: "wss://env.example.test",
    }),
    session,
  } as unknown as EnvironmentSupervisor.EnvironmentSupervisor["Service"];
  const clock = yield* Clock.Clock;
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(Clock.Clock, clock),
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, {
        followStream: (_id: EnvironmentId, stream: Stream.Stream<unknown>) =>
          Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
      Layer.succeed(EnvironmentQueryStore, {
        load: (_id, key) =>
          input.stalled === "load"
            ? Effect.never
            : Effect.promise(() => Promise.resolve(Option.fromUndefinedOr(input.disk.get(key)))),
        save: (_id, key, payload) =>
          input.stalled === "save"
            ? Effect.never
            : Effect.sync(() => {
                input.disk.set(key, payload);
                answerSaved = true;
                settle();
              }),
      }),
    ),
  );
  const client = createPmClient(
    runtime,
    Atom.make(
      new Map([[environmentId, { environment: { capabilities: { pm: input.pm ?? true } } }]]),
    ),
  );
  const listed = client.listedThreadsAtom(Atom.make<ReadonlyArray<EnvironmentThreadShell>>(rows));
  const registry = AtomRegistry.make();
  const stop = registry.subscribe(
    listed,
    (list) => {
      shown.push(list.map(({ id }) => id));
      settle();
    },
    { immediate: true },
  );
  yield* Deferred.await(settled);
  stop();
  registry.dispose();
  return shown;
});

it.effect("a launch never lists a worker the last session knew, connected or not", () =>
  Effect.gen(function* () {
    const disk = new Map<string, string>();
    const until = ["coordinator", "plain"];
    yield* launch({ disk, answer: Option.some(event), until });
    for (const answer of [Option.some(event), Option.none()]) {
      const shown = yield* launch({ disk, answer, until });
      expect(shown.flat()).not.toContain("worker");
    }
  }),
);

it.effect("lists every thread where no saved swarm or no pm server can name workers", () =>
  Effect.gen(function* () {
    const until = ["coordinator", "worker", "plain"];
    const launched = { disk: new Map<string, string>(), answer: Option.none(), until };
    yield* launch(launched);
    expect(yield* launch({ ...launched, pm: false })).toEqual([until]);
  }),
);

it.effect("lists the rows when the saved swarms never come back from disk", () =>
  Effect.gen(function* () {
    const until = ["coordinator", "worker", "plain"];
    const launched = yield* Effect.forkChild(
      launch({ disk: new Map(), answer: Option.none(), stalled: "load", until }),
    );
    yield* TestClock.adjust("1 second");
    expect((yield* Fiber.join(launched)).at(-1)).toEqual(until);
  }),
);

it.effect("applies later swarms while saving an earlier one hangs", () =>
  launch({
    disk: new Map(),
    answer: Option.some(event),
    thenAnswer: swarmOf("plain"),
    stalled: "save",
    until: ["coordinator", "worker"],
  }),
);
