import type {
  EnvironmentId,
  PmAsk,
  PmItem,
  PmShownItemStatus,
  PmSwarmBoard,
  PmSwarmBoardEvent,
  ThreadId,
} from "@t3tools/contracts";
import { PM_SHOWN_STATUS_ORDER } from "../work.ts";
import { threadKey } from "@t3tools/client-runtime/state/entities";

/** PMs first, keeping every other order as it was: a stable partition, not a re-sort. */
export function pmFirst<T>(
  threads: ReadonlyArray<T>,
  isPm: (thread: T) => boolean,
): ReadonlyArray<T> {
  const pms = threads.filter(isPm);
  if (pms.length === 0) return threads;
  return [...pms, ...threads.filter((thread) => !isPm(thread))];
}

/** Upstream's set of thread keys shown under a parent, plus every PM worker. */
export function withPmWorkers(
  shownUnderParent: ReadonlySet<string>,
  workerKeys: Iterable<string>,
): ReadonlySet<string> {
  let merged: Set<string> | null = null;
  for (const key of workerKeys) {
    if (shownUnderParent.has(key)) continue;
    merged ??= new Set(shownUnderParent);
    merged.add(key);
  }
  return merged ?? shownUnderParent;
}

/** Workers as upstream's list filters key threads: `threadKey` (environment, NUL, thread). */
export const pmWorkerListKeys = (
  pms: Iterable<{
    readonly environmentId: EnvironmentId;
    readonly workerThreadIds: ReadonlyArray<ThreadId>;
  }>,
) =>
  [...pms].flatMap((pm) =>
    pm.workerThreadIds.map((threadId) => threadKey({ environmentId: pm.environmentId, threadId })),
  );

export interface PmItemGroup {
  readonly status: PmShownItemStatus;
  readonly items: ReadonlyArray<PmItem>;
  /** Only In progress and Blocked start open; the user's folds win after that. */
  readonly openByDefault: boolean;
}

/** Work items grouped in Ghostex's order; dropped items are not shown. */
export function pmItemGroups(items: ReadonlyArray<PmItem>): ReadonlyArray<PmItemGroup> {
  return PM_SHOWN_STATUS_ORDER.filter((status) => status !== "dropped").flatMap((status) => {
    const grouped = items.filter((item) => item.shownStatus === status);
    return grouped.length === 0
      ? []
      : [
          {
            status,
            items: grouped,
            openByDefault: status === "in_progress" || status === "blocked",
          },
        ];
  });
}

const REPORT_SUMMARY =
  /^Report from (.+): (Finished|Waiting for an answer|Quiet for 8 min|Stopped mid-turn|Idle while owing work|Restarted)$/;

export type PmReportPill = "finished" | "waiting" | "quiet" | "stopped" | "idle" | "restarted";
const PILLS: Record<string, PmReportPill> = {
  Finished: "finished",
  "Waiting for an answer": "waiting",
  "Quiet for 8 min": "quiet",
  "Stopped mid-turn": "stopped",
  "Idle while owing work": "idle",
  Restarted: "restarted",
};

/** A worker report the PM service sent, read back from its notification. */
export function parsePmReportNotification(notification: {
  readonly source: { readonly kind: string };
  readonly summary: string;
  readonly detail?: string | undefined;
}): { readonly worker: string; readonly pill: PmReportPill; readonly body: string } | null {
  if (notification.source.kind !== "system") return null;
  const match = REPORT_SUMMARY.exec(notification.summary);
  if (!match?.[1] || !match[2]) return null;
  const detail = notification.detail ?? "";
  const body = detail.includes("\n\n") ? detail.slice(detail.indexOf("\n\n") + 2) : detail;
  return { worker: match[1], pill: PILLS[match[2]]!, body };
}

const ANSWERS =
  /^<pm-page-answers page="([^"]*)" title="([^"]*)" tags="([^"]*)">([\s\S]*)<\/pm-page-answers>$/;
const unescapeAttribute = (value: string) =>
  value.replaceAll("&quot;", '"').replaceAll("&amp;", "&");

export interface PmPageAnswers {
  readonly pageId: string;
  readonly title: string;
  readonly tags: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<{ readonly key: string; readonly value: string }>;
  readonly seen: boolean;
  readonly reply: string | null;
}

/** The answers message a Live page sends, for the compact answers card. */
export function parsePmPageAnswers(text: string): PmPageAnswers | null {
  const match = ANSWERS.exec(text.trim());
  if (!match) return null;
  let answers: unknown;
  try {
    answers = JSON.parse(match[4] ?? "null");
  } catch {
    return null;
  }
  const record =
    typeof answers === "object" && answers !== null ? (answers as Record<string, unknown>) : {};
  const seen = record.seen === true;
  const entries = seen
    ? []
    : Object.entries(record).map(([key, value]) => ({
        key,
        value: Array.isArray(value)
          ? value.join(", ")
          : typeof value === "string"
            ? value
            : JSON.stringify(value),
      }));
  return {
    pageId: unescapeAttribute(match[1] ?? ""),
    title: unescapeAttribute(match[2] ?? ""),
    tags: (match[3] ?? "").split(",").filter((tag) => tag.length > 0),
    entries,
    seen,
    reply: seen && typeof record.reply === "string" ? record.reply : null,
  };
}

/** Copy text for an ask row: `W4 Q3`, or `Q3` without an item. */
export const pmAskTag = (ask: Pick<PmAsk, "itemNo" | "askNo">) =>
  `${ask.itemNo === null ? "" : `W${ask.itemNo} `}Q${ask.askNo}`;

export type PmWorkerDot = "idle" | "working" | "finished" | "question" | "blocker";
/** Least urgent first: Ghostex's red blocker > pink question > blue finished > amber working > grey. */
const DOT_URGENCY: ReadonlyArray<PmWorkerDot> = [
  "idle",
  "working",
  "finished",
  "question",
  "blocker",
];

/** A worker's one status dot in a folded PM row. A usage-limit wait ends by itself, so it is calm. */
export function pmWorkerDot(shell: {
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly runtime: {
    readonly status: string;
    readonly lastErrorClass?: string | null | undefined;
  } | null;
}): PmWorkerDot {
  const status = shell.runtime?.status ?? "idle";
  if (shell.hasPendingApprovals) return "blocker";
  if (
    (status === "failed" || status === "interrupted" || status === "cancelled") &&
    shell.runtime?.lastErrorClass !== "usage_limit"
  )
    return "blocker";
  if (shell.hasPendingUserInput) return "question";
  if (status === "completed") return "finished";
  if (["preparing", "queued", "starting", "running", "waiting"].includes(status)) return "working";
  return "idle";
}

/**
 * One dot per kind present, back to front, so the most urgent is drawn on top. As in Ghostex, a
 * finished worker's blue dot waits while another worker is still working.
 */
export const pmDotStack = (dots: Iterable<PmWorkerDot>): ReadonlyArray<PmWorkerDot> => {
  const present = new Set(dots);
  if (present.has("working")) present.delete("finished");
  return DOT_URGENCY.filter((dot) => present.has(dot));
};

/** What a wait is on, as the user reads it: never a bare `W<n>` or `Q<n>` tag. */
export type PmWaitTarget =
  | { readonly kind: "item"; readonly title: string | null }
  | { readonly kind: "answer" }
  | { readonly kind: "text"; readonly text: string };

const WAIT_LEAD = /^(waiting|waits) (on|for)\s+/i;

/** Another item by its title, a question as the user's answer, words without a "waiting on" lead. */
export function pmWaitTarget(
  wait: Pick<PmItem["waits"][number], "onKind" | "onRef">,
  items: ReadonlyArray<Pick<PmItem, "itemNo" | "title">>,
): PmWaitTarget {
  if (wait.onKind === "item")
    return {
      kind: "item",
      title: items.find((item) => String(item.itemNo) === wait.onRef)?.title ?? null,
    };
  if (wait.onKind === "ask") return { kind: "answer" };
  const text = wait.onRef.trim();
  const stripped = text.replace(WAIT_LEAD, "").trim();
  return { kind: "text", text: stripped.length > 0 ? stripped : text };
}

/** Newest posts a live board keeps; older ones stay reachable through `pm.swarm.get` pages. */
export const LIVE_SWARM_BOARD_POSTS = 300;

/** Folds one `pm.swarm.subscribe` value into the board it updates. */
export function applySwarmBoardEvent(
  previous: PmSwarmBoard | null,
  event: PmSwarmBoardEvent | null,
): PmSwarmBoard | null {
  if (event === null) return null;
  const { postsAfter, ...board } = event;
  if (postsAfter === undefined || previous === null) return board;
  const merged = [
    ...previous.posts.filter((post) => post.seq <= postsAfter),
    ...board.posts.filter((post) => post.seq > postsAfter),
  ];
  const trimmed = merged.length > LIVE_SWARM_BOARD_POSTS;
  return {
    ...board,
    posts: trimmed ? merged.slice(-LIVE_SWARM_BOARD_POSTS) : merged,
    hasOlderPosts: trimmed || previous.hasOlderPosts === true,
  };
}
