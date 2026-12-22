interface RoomPoint {
  readonly x: number;
  readonly y: number;
}

interface WalkPlan {
  readonly keyframes: ReadonlyArray<Keyframe>;
  readonly durationMs: number;
}

export interface WalkHandle {
  readonly cancel: () => void;
  readonly currentPoint: () => RoomPoint | null;
}

export const FINISH_HOLD_MS = 1_500;
const WALK_SPEED_PX_PER_SEC = 140;
const MIN_WALK_DURATION_MS = 1_200;
const MAX_WALK_DURATION_MS = 4_500;
const LEG_CYCLE_MS = 360;
const DESK_SHIFT_DURATION_MS = 280;

function compactWaypoints(raw: ReadonlyArray<RoomPoint>): Array<RoomPoint> {
  const result: Array<RoomPoint> = [];
  for (const point of raw) {
    const prev = result.at(-1);
    if (prev && Math.abs(prev.x - point.x) < 1 && Math.abs(prev.y - point.y) < 1) {
      continue;
    }
    result.push(point);
  }
  return result;
}

function buildWalkPlan(
  rawWaypoints: ReadonlyArray<RoomPoint>,
  fade: "in" | "out" | "none",
): WalkPlan {
  const points = compactWaypoints(rawWaypoints);
  if (points.length === 0) {
    return { keyframes: [], durationMs: 0 };
  }
  if (points.length === 1) {
    const pt = points[0]!;
    return {
      keyframes: [
        { transform: `translate3d(${pt.x}px, ${pt.y}px, 0)`, opacity: fade === "out" ? 0 : 1 },
      ],
      durationMs: 200,
    };
  }

  const distances: Array<number> = [0];
  let totalDist = 0;
  for (let index = 1; index < points.length; index += 1) {
    const prev = points[index - 1]!;
    const curr = points[index]!;
    totalDist += Math.hypot(curr.x - prev.x, curr.y - prev.y);
    distances.push(totalDist);
  }

  const rawDuration =
    totalDist > 0 ? (totalDist / WALK_SPEED_PX_PER_SEC) * 1_000 : MIN_WALK_DURATION_MS;
  const durationMs = Math.round(
    Math.min(MAX_WALK_DURATION_MS, Math.max(MIN_WALK_DURATION_MS, rawDuration)),
  );

  const keyframes: Array<Keyframe> = points.map((pt, index) => {
    const offset = totalDist > 0 ? distances[index]! / totalDist : index / (points.length - 1);
    const opacity =
      fade === "in" && index === 0 ? 0 : fade === "out" && index === points.length - 1 ? 0 : 1;
    return {
      offset,
      transform: `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0)`,
      opacity,
    };
  });

  // Reach full opacity right after stepping inside the door, or start fading right before exit.
  if (fade === "in" && keyframes.length >= 2) {
    const first = points[0]!;
    const second = points[1]!;
    const fadeOffset = Math.min(0.08, (keyframes[1]!.offset ?? 0.1) * 0.6);
    const t = totalDist > 0 && distances[1]! > 0 ? (fadeOffset * totalDist) / distances[1]! : 0.5;
    keyframes.splice(1, 0, {
      offset: fadeOffset,
      transform: `translate3d(${(first.x + (second.x - first.x) * t).toFixed(1)}px, ${(first.y + (second.y - first.y) * t).toFixed(1)}px, 0)`,
      opacity: 1,
    });
  } else if (fade === "out" && keyframes.length >= 2) {
    const before = points[points.length - 2]!;
    const last = points[points.length - 1]!;
    const prevOffset = keyframes[keyframes.length - 2]!.offset ?? 0.9;
    const fadeOffset = Math.max(0.92, prevOffset + (1 - prevOffset) * 0.4);
    const segLen = distances[points.length - 1]! - distances[points.length - 2]!;
    const t = segLen > 0 ? (fadeOffset * totalDist - distances[points.length - 2]!) / segLen : 0.5;
    keyframes.splice(keyframes.length - 1, 0, {
      offset: fadeOffset,
      transform: `translate3d(${(before.x + (last.x - before.x) * t).toFixed(1)}px, ${(before.y + (last.y - before.y) * t).toFixed(1)}px, 0)`,
      opacity: 1,
    });
  }

  return { keyframes, durationMs };
}

function measureRoomRelativePoint(roomEl: HTMLElement, targetEl: HTMLElement): RoomPoint {
  const roomRect = roomEl.getBoundingClientRect();
  const targetRect = targetEl.getBoundingClientRect();
  return {
    x: targetRect.left - roomRect.left,
    y: targetRect.top - roomRect.top,
  };
}

/**
 * Animates a walking bot along door -> left aisle -> row -> seat (or reverse) using WAAPI
 * `element.animate` with finite constant-speed motion and two-frame pixel leg steps.
 */
export function startOfficeBotWalk(input: {
  readonly roomEl: HTMLElement;
  readonly walkerEl: HTMLElement;
  readonly doorEl: HTMLElement;
  readonly aisleEl: HTMLElement;
  readonly seatEl: HTMLElement;
  readonly direction: "enter" | "leave";
  readonly startOverride: RoomPoint | null;
  readonly enterDelayMs: number;
  readonly onFinish: () => void;
}): WalkHandle {
  const {
    roomEl,
    walkerEl,
    doorEl,
    aisleEl,
    seatEl,
    direction,
    startOverride,
    enterDelayMs,
    onFinish,
  } = input;
  const reducedMotion = roomEl.ownerDocument.defaultView?.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );
  if (reducedMotion?.matches || typeof walkerEl.animate !== "function") {
    onFinish();
    return { cancel: () => {}, currentPoint: () => null };
  }

  const roomRect = roomEl.getBoundingClientRect();
  const doorRect = doorEl.getBoundingClientRect();
  const aisleRect = aisleEl.getBoundingClientRect();
  const seatRect = seatEl.getBoundingClientRect();
  const walkerRect = walkerEl.getBoundingClientRect();
  const botWidth = walkerRect.width || seatRect.width;
  const botHeight = walkerRect.height || seatRect.height;

  const doorPoint: RoomPoint = {
    x: doorRect.left - roomRect.left + (doorRect.width - botWidth) / 2,
    y: doorRect.bottom - roomRect.top - botHeight * 0.7,
  };
  const aisleX = aisleRect.left - roomRect.left + (aisleRect.width - botWidth) / 2;
  const seatPoint: RoomPoint = {
    x: seatRect.left - roomRect.left,
    y: seatRect.top - roomRect.top,
  };
  // Walk along the floor in front of the desks (above the caption plates), then step up into the chair.
  const rowCorridorY = seatPoint.y + Math.round(botHeight * 0.42);

  let waypoints: ReadonlyArray<RoomPoint>;
  let fade: "in" | "out" | "none";
  if (direction === "enter") {
    if (startOverride !== null) {
      // Mid-exit turn-back: return via the row floor corridor and step up into the chair.
      if (Math.abs(startOverride.x - seatPoint.x) < 4) {
        waypoints = [startOverride, seatPoint];
      } else if (Math.abs(startOverride.y - rowCorridorY) < 4) {
        waypoints = [startOverride, { x: seatPoint.x, y: rowCorridorY }, seatPoint];
      } else {
        waypoints = [
          startOverride,
          { x: aisleX, y: startOverride.y },
          { x: aisleX, y: rowCorridorY },
          { x: seatPoint.x, y: rowCorridorY },
          seatPoint,
        ];
      }
      fade = "none";
    } else {
      waypoints = [
        doorPoint,
        { x: aisleX, y: doorPoint.y },
        { x: aisleX, y: rowCorridorY },
        { x: seatPoint.x, y: rowCorridorY },
        seatPoint,
      ];
      fade = "in";
    }
  } else if (startOverride !== null) {
    waypoints = [
      startOverride,
      { x: aisleX, y: startOverride.y },
      { x: aisleX, y: doorPoint.y },
      doorPoint,
    ];
    fade = "out";
  } else {
    waypoints = [
      seatPoint,
      { x: seatPoint.x, y: rowCorridorY },
      { x: aisleX, y: rowCorridorY },
      { x: aisleX, y: doorPoint.y },
      doorPoint,
    ];
    fade = "out";
  }

  const plan = buildWalkPlan(waypoints, fade);
  const delay = direction === "enter" && startOverride === null ? enterDelayMs : 0;

  let cancelled = false;
  const walkAnim = walkerEl.animate([...plan.keyframes], {
    duration: plan.durationMs,
    delay,
    easing: "linear",
    fill: "both",
  });

  // Two-frame hard-swap pixel leg steps over the exact finite walk duration (zero infinite loops).
  const legIterations = Math.max(1, Math.round(plan.durationMs / LEG_CYCLE_MS));
  const frameA = walkerEl.querySelector<SVGElement>('[data-walk-frame="a"]');
  const frameB = walkerEl.querySelector<SVGElement>('[data-walk-frame="b"]');
  const legAnims: Array<Animation> = [];
  if (frameA && typeof frameA.animate === "function") {
    legAnims.push(
      frameA.animate(
        [
          { offset: 0, opacity: 1 },
          { offset: 0.5, opacity: 1 },
          { offset: 0.5, opacity: 0 },
          { offset: 1, opacity: 0 },
        ],
        {
          duration: LEG_CYCLE_MS,
          iterations: legIterations,
          easing: "linear",
          delay,
        },
      ),
    );
  }
  if (frameB && typeof frameB.animate === "function") {
    legAnims.push(
      frameB.animate(
        [
          { offset: 0, opacity: 0 },
          { offset: 0.5, opacity: 0 },
          { offset: 0.5, opacity: 1 },
          { offset: 1, opacity: 1 },
        ],
        {
          duration: LEG_CYCLE_MS,
          iterations: legIterations,
          easing: "linear",
          delay,
        },
      ),
    );
  }

  walkAnim.addEventListener(
    "finish",
    () => {
      if (cancelled) return;
      for (const anim of legAnims) anim.cancel();
      onFinish();
    },
    { once: true },
  );

  return {
    cancel() {
      cancelled = true;
      walkAnim.cancel();
      for (const anim of legAnims) anim.cancel();
    },
    currentPoint() {
      if (cancelled || !walkerEl.isConnected || !roomEl.isConnected) return null;
      return measureRoomRelativePoint(roomEl, walkerEl);
    },
  };
}

/** One-shot FLIP transform animation when seated desks close up after empty tables are removed. */
export function animateDeskShift(deskEl: HTMLElement, dx: number, dy: number): Animation | null {
  const reducedMotion = deskEl.ownerDocument.defaultView?.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );
  if (reducedMotion?.matches || typeof deskEl.animate !== "function") {
    return null;
  }
  return deskEl.animate(
    [
      { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)` },
      { transform: "translate3d(0, 0, 0)" },
    ],
    {
      duration: DESK_SHIFT_DURATION_MS,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    },
  );
}
