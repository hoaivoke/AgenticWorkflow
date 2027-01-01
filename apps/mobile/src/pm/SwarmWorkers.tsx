import { useAtom, useAtomValue } from "@effect/atom-react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  dotStack,
  expandedSwarmsAtom,
  withSwarmToggled,
  WORKER_DOT_COLOR,
  workerDot,
} from "@t3tools/pm/client";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { RelativeTime } from "../components/RelativeTime";
import { SymbolView } from "../components/ui/AppSymbol";
import { AppText as Text } from "../components/ui/AppText";
import { threadRowStatusLabel } from "../features/threads/thread-list-items";
import { cn } from "../lib/cn";
import { scopedThreadKey } from "../lib/scopedEntities";
import { environmentThreadShells } from "../state/threads";
import { pmClient } from "./state";

const swarmWorkersAtom = pmClient.swarmWorkersAtomFamily(
  environmentThreadShells.liveNavigationThreadShellsAtom,
);

/** A Swarm coordinator's workers, folded under its row; nothing for any other thread. */
export function SwarmWorkers(props: {
  readonly coordinator: EnvironmentThreadShell;
  readonly pane: "screen" | "sidebar";
  /** The thread open beside the list, in a split layout. */
  readonly openThreadKey: string | null;
  readonly disabled: boolean;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
}) {
  const gt = useGT();
  const { coordinator, onSelectThread, openThreadKey } = props;
  const key = threadKey({ environmentId: coordinator.environmentId, threadId: coordinator.id });
  const workers = useAtomValue(swarmWorkersAtom(key));
  const [expandedSwarms, setExpandedSwarms] = useAtom(expandedSwarmsAtom);
  if (workers.length === 0) return null;
  const expanded = expandedSwarms.has(key);
  const sidebarPane = props.pane === "sidebar";
  const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const toggle = () => {
    setExpandedSwarms(withSwarmToggled(expandedSwarms, key));
    // Folding away the worker that is open leaves its coordinator open instead.
    if (
      expanded &&
      workers.some((worker) => scopedThreadKey(worker.environmentId, worker.id) === openThreadKey)
    ) {
      onSelectThread(coordinator);
    }
  };
  return (
    <View className={cn("pb-1", sidebarPane ? "ps-6 pe-3" : "ps-8 pe-5")}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        disabled={props.disabled}
        onPress={toggle}
        className="min-h-9 flex-row items-center gap-2"
        style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
      >
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName={mutedTint}
          type="monochrome"
        />
        <SymbolView name="person.2" size={14} tintColorClassName={mutedTint} type="monochrome" />
        <Text className={cn("min-w-0 flex-1 text-sm", mutedText)} numberOfLines={1}>
          {gt`${plural({ count: workers.length }, { one: part`${{ count: workers.length }} swarm worker`, other: part`${{ count: workers.length }} swarm workers` })}`}
        </Text>
        {expanded ? null : (
          <View className="flex-row items-center gap-0.5">
            {dotStack(workers.map(workerDot)).map((dot) => (
              <View
                key={dot}
                className={cn(
                  "size-2 rounded-full",
                  dot === "idle" &&
                    (sidebarPane ? "bg-drawer-foreground-muted/50" : "bg-foreground-muted/50"),
                )}
                style={dot === "idle" ? undefined : { backgroundColor: WORKER_DOT_COLOR[dot] }}
              />
            ))}
          </View>
        )}
      </Pressable>
      {expanded
        ? workers.map((worker) => (
            <Pressable
              key={worker.id}
              accessibilityRole="button"
              disabled={props.disabled}
              onPress={() => onSelectThread(worker)}
              className="min-h-11 flex-row items-center gap-3 ps-5"
              style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
            >
              <Text
                className={cn(
                  "min-w-0 flex-1 text-base",
                  sidebarPane ? "text-drawer-foreground" : "text-foreground",
                )}
                numberOfLines={1}
              >
                {worker.title}
              </Text>
              <WorkerStatus worker={worker} mutedText={mutedText} />
            </Pressable>
          ))
        : null}
    </View>
  );
}

function WorkerStatus(props: {
  readonly worker: EnvironmentThreadShell;
  readonly mutedText: string;
}) {
  const m = useMessages();
  const status = threadRowStatusLabel(resolveThreadListStatus(props.worker), {
    goalActive: false,
    unread: false,
  });
  return (
    <Text className={cn("shrink-0 text-sm", status?.className ?? props.mutedText)}>
      {status ? m(status.label) : <RelativeTime timestamp={props.worker.updatedAt} />}
    </Text>
  );
}
