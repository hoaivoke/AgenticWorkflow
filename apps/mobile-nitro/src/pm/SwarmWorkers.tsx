import { useAtom, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { themeColorWithAlpha } from "@t3tools/shared/mobileTheme";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  dotStack,
  expandedSwarmsAtom,
  withSwarmToggled,
  WORKER_DOT_COLOR,
  workerDot,
} from "@t3tools/pm/client";
import { msg, part, plural } from "gt-i18n";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useLayoutEffect } from "react";

import { STATUS_BY_STATUS, type ThreadRowData } from "../features/home/ThreadListRow.tsx";
import { useMessages } from "../i18n/messages.ts";
import { useSelectedSplitDetail } from "../navigation/rootNavigation.ts";
import { selectSplitDetail, useSplitRole } from "../navigation/splitView.ts";
import type { DetailRoutes } from "../routes.ts";
import { environmentThreadShells, warmThread } from "../state/threads.ts";
import { Icon } from "../ui/Icon.tsx";
import { Pressable } from "../ui/Pressable.tsx";
import { RelativeTimeText } from "../ui/RelativeTimeText.tsx";
import { useTheme } from "../ui/theme.ts";
import { pmClient } from "./state.ts";

const swarmWorkersAtom = pmClient.swarmWorkersAtomFamily(
  environmentThreadShells.liveNavigationThreadShellsAtom,
);

const resizeListeners = new Set<(rowCount: number) => void>();
/** Runs `listener` after a swarm under a row changed height, which the list's own data cannot tell. */
export function onSwarmWorkersResize(listener: (rowCount: number) => void): () => void {
  resizeListeners.add(listener);
  return () => void resizeListeners.delete(listener);
}

/** A Swarm coordinator's workers, folded under its row; nothing for any other thread. */
export function SwarmWorkers({ item, context }: ThreadRowData) {
  const coordinator = item.item.thread;
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const openDetail = useSelectedSplitDetail("Chats");
  const key = threadKey({ environmentId: coordinator.environmentId, threadId: coordinator.id });
  const workers = useAtomValue(swarmWorkersAtom(key));
  const [expandedSwarms, setExpandedSwarms] = useAtom(expandedSwarmsAtom);
  const expanded = expandedSwarms.has(key);
  const shownCount = context.titleQuery === "" ? workers.length : 0;
  const rowCount = shownCount === 0 ? 0 : expanded ? shownCount + 1 : 1;
  // The list's spacer measures native frames, and only this row knows its height changed.
  useLayoutEffect(() => {
    for (const listener of resizeListeners) listener(rowCount);
  }, [rowCount]);
  if (shownCount === 0) return null;
  const { sidebarPane, selectionMode } = context;
  const muted = sidebarPane ? theme.drawerForegroundMuted : theme.muted;
  const open = (thread: EnvironmentThreadShell) => {
    const release = warmThread({ environmentId: thread.environmentId, threadId: thread.id });
    selectSplitDetail<DetailRoutes, "Thread">(navigation, splitRole, "Thread", {
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      subtitle: context.project?.title ?? "",
    });
    // The thread screen's readers hold the subscription by then.
    setTimeout(release, 1000);
  };
  const toggle = () => {
    if (selectionMode) return;
    setExpandedSwarms(withSwarmToggled(expandedSwarms, key));
    if (!expanded || splitRole !== "sidebar" || openDetail?.name !== "Thread") return;
    // Folding away the worker that is open leaves its coordinator open instead.
    const openKey = `${openDetail.params.environmentId}:${openDetail.params.threadId}`;
    if (
      workers.some(
        (worker) =>
          scopedThreadKey({ environmentId: worker.environmentId, threadId: worker.id }) === openKey,
      )
    ) {
      open(coordinator);
    }
  };
  return (
    <View
      layout={{
        paddingLeft: sidebarPane ? 26 : 32,
        paddingRight: sidebarPane ? 18.5 : 20,
        paddingBottom: 4,
      }}
    >
      <Pressable
        onPress={toggle}
        layout={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 36 }}
      >
        <Icon name={expanded ? "chevron.down" : "chevron.right"} size={12} color={muted} />
        <Icon name="person.2" size={14} color={muted} />
        <Text fontSize={13} color={muted} numberOfLines={1} layout={{ flex: 1 }}>
          {m(
            msg`${plural({ count: workers.length }, { one: part`${{ count: workers.length }} swarm worker`, other: part`${{ count: workers.length }} swarm workers` })}`,
          )}
        </Text>
        {expanded ? null : (
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
            {dotStack(workers.map(workerDot)).map((dot) => (
              <View
                key={dot}
                layout={{ width: 8, height: 8 }}
                style={{
                  background:
                    dot === "idle" ? themeColorWithAlpha(muted, 0.5) : WORKER_DOT_COLOR[dot],
                  cornerRadius: 4,
                }}
              />
            ))}
          </View>
        )}
      </Pressable>
      {expanded
        ? workers.map((worker) => {
            const status = STATUS_BY_STATUS[resolveThreadListStatus(worker)];
            return (
              <Pressable
                key={worker.id}
                onPress={() => {
                  if (!selectionMode) open(worker);
                }}
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 12,
                  minHeight: 44,
                  paddingLeft: 20,
                }}
              >
                <Text
                  fontSize={15}
                  color={sidebarPane ? theme.drawerForeground : theme.foreground}
                  numberOfLines={1}
                  layout={{ flex: 1 }}
                >
                  {worker.title}
                </Text>
                {status ? (
                  <Text fontSize={13} color={status.color(theme)}>
                    {m(status.label)}
                  </Text>
                ) : (
                  <RelativeTimeText timestamp={worker.updatedAt} fontSize={13} color={muted} />
                )}
              </Pressable>
            );
          })
        : null}
    </View>
  );
}
