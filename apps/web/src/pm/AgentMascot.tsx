import { memo, useId, type Ref } from "react";

import { cn } from "../lib/utils";
import type { AgentMood, ProviderSkin } from "./agentsDashboard.logic";
import "./agentMascot.css";

export type ScreenState = "off" | AgentMood;

interface BotSpriteProps {
  readonly skin: ProviderSkin;
  readonly mood: AgentMood;
  readonly pose: "seated" | "walking";
  readonly facing?: "left" | "right";
  readonly hideAlertGlyph?: boolean;
  readonly className?: string;
}

/** Standalone original 16x15 pixel-art bot sprite so it can sit at a desk or walk the room. */
export const BotSprite = memo(function BotSprite({
  skin,
  mood,
  pose,
  facing = "right",
  hideAlertGlyph = false,
  className,
}: BotSpriteProps) {
  const gradientId = useId();
  const bodyFill = skin === "antigravity" ? `url(#${gradientId})` : "var(--mascot-body)";
  const walking = pose === "walking";

  return (
    <span
      aria-hidden="true"
      data-pm-mascot=""
      data-pm-sprite="bot"
      data-mascot-skin={skin}
      data-mascot-mood={mood}
      className={cn("inline-flex shrink-0 select-none", className)}
    >
      <svg
        viewBox="0 0 16 15"
        shapeRendering="crispEdges"
        className={cn("size-full overflow-visible", facing === "left" && "-scale-x-100")}
      >
        {skin === "antigravity" ? (
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--mascot-grad-from)" />
              <stop offset="100%" stopColor="var(--mascot-grad-to)" />
            </linearGradient>
          </defs>
        ) : null}

        <g data-mascot-part="body">
          {/* Twin antennae */}
          <rect x="4" y="1" width="1" height="1" fill="var(--mascot-highlight)" />
          <rect x="11" y="1" width="1" height="1" fill="var(--mascot-highlight)" />
          <rect x="4" y="2" width="1" height="1" fill="var(--mascot-shade)" />
          <rect x="11" y="2" width="1" height="1" fill="var(--mascot-shade)" />

          {/* Plump rounded torso */}
          <rect x="4" y="3" width="8" height="1" fill={bodyFill} />
          <rect x="3" y="4" width="10" height="7" fill={bodyFill} />
          <rect x="5" y="4" width="6" height="1" fill="var(--mascot-highlight)" />
          <rect x="4" y="11" width="8" height="1" fill="var(--mascot-shade)" />

          {/* Legs: two-frame pixel step while walking, seated boots at desk */}
          {walking ? (
            <>
              <g data-walk-frame="a">
                <rect x="4" y="12" width="2" height="2" fill="var(--mascot-shade)" />
                <rect x="10" y="13" width="2" height="2" fill="var(--mascot-shade)" />
              </g>
              <g data-walk-frame="b" opacity="0">
                <rect x="6" y="13" width="2" height="2" fill="var(--mascot-shade)" />
                <rect x="8" y="12" width="2" height="2" fill="var(--mascot-shade)" />
              </g>
            </>
          ) : (
            <>
              <rect x="5" y="12" width="2" height="2" fill="var(--mascot-shade)" />
              <rect x="9" y="12" width="2" height="2" fill="var(--mascot-shade)" />
            </>
          )}

          {/* Face expressions */}
          {walking ? (
            <>
              <rect x="6" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="10" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="7" y="9" width="2" height="1" fill="var(--mascot-eye)" />
            </>
          ) : mood === "working" ? (
            <>
              <rect x="6" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="10" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="8" y="8" width="2" height="1" fill="var(--mascot-eye)" />
            </>
          ) : mood === "waiting" ? (
            <>
              <rect x="5" y="7" width="2" height="1" fill="var(--mascot-eye)" />
              <rect x="9" y="7" width="2" height="1" fill="var(--mascot-eye)" />
              <rect x="7" y="9" width="2" height="1" fill="var(--mascot-eye)" />
            </>
          ) : mood === "needsInput" ? (
            <>
              <rect x="5" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="10" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="7" y="9" width="2" height="1" fill="var(--mascot-eye)" />
            </>
          ) : mood === "done" ? (
            <>
              <rect x="5" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="10" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="6" y="8" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="7" y="9" width="2" height="1" fill="var(--mascot-eye)" />
              <rect x="9" y="8" width="1" height="1" fill="var(--mascot-eye)" />
            </>
          ) : (
            <>
              <rect x="4" y="6" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="6" y="6" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="5" y="7" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="4" y="8" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="6" y="8" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="9" y="6" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="11" y="6" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="10" y="7" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="9" y="8" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="11" y="8" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="7" y="9" width="2" height="1" fill="var(--mascot-eye)" />
              <rect x="6" y="10" width="1" height="1" fill="var(--mascot-eye)" />
              <rect x="9" y="10" width="1" height="1" fill="var(--mascot-eye)" />
            </>
          )}

          {/* Arms */}
          {walking ? (
            <>
              <rect x="2" y="8" width="1" height="3" fill="var(--mascot-shade)" />
              <rect x="13" y="7" width="1" height="3" fill="var(--mascot-shade)" />
            </>
          ) : mood === "working" ? (
            <>
              <g data-mascot-part="arm-left">
                <rect x="12" y="8" width="2" height="1" fill="var(--mascot-shade)" />
                <rect x="13" y="9" width="2" height="1" fill="var(--mascot-shade)" />
              </g>
              <g data-mascot-part="arm-right">
                <rect x="13" y="9" width="3" height="1" fill="var(--mascot-shade)" />
                <rect x="15" y="10" width="2" height="1" fill={bodyFill} />
              </g>
            </>
          ) : mood === "needsInput" ? (
            <>
              <g data-mascot-part="arm-left">
                <rect x="2" y="5" width="1" height="3" fill="var(--mascot-shade)" />
                <rect x="1" y="4" width="1" height="2" fill={bodyFill} />
              </g>
              <g data-mascot-part="arm-right">
                <rect x="13" y="8" width="1" height="3" fill="var(--mascot-shade)" />
              </g>
            </>
          ) : mood === "done" ? (
            <>
              <g data-mascot-part="arm-left">
                <rect x="2" y="7" width="1" height="3" fill="var(--mascot-shade)" />
              </g>
              <g data-mascot-part="arm-right">
                <rect x="13" y="7" width="1" height="3" fill="var(--mascot-shade)" />
              </g>
            </>
          ) : mood === "failed" ? (
            <>
              <g data-mascot-part="arm-left">
                <rect x="2" y="9" width="1" height="3" fill="var(--mascot-shade)" />
              </g>
              <g data-mascot-part="arm-right">
                <rect x="13" y="9" width="1" height="3" fill="var(--mascot-shade)" />
              </g>
            </>
          ) : (
            <>
              <g data-mascot-part="arm-left">
                <rect x="2" y="8" width="1" height="3" fill="var(--mascot-shade)" />
              </g>
              <g data-mascot-part="arm-right">
                <rect x="13" y="8" width="1" height="3" fill="var(--mascot-shade)" />
              </g>
            </>
          )}
        </g>

        {/* Floating mood glyphs when seated */}
        {!walking && mood === "waiting" ? (
          <>
            <rect x="13" y="-3" width="3" height="1" fill="var(--mascot-sleep)" />
            <rect x="14" y="-2" width="1" height="1" fill="var(--mascot-sleep)" />
            <rect x="13" y="-1" width="3" height="1" fill="var(--mascot-sleep)" />
          </>
        ) : !walking && mood === "needsInput" && !hideAlertGlyph ? (
          <>
            <rect x="14" y="-4" width="1" height="3" fill="var(--mascot-alert)" />
            <rect x="14" y="0" width="1" height="1" fill="var(--mascot-alert)" />
          </>
        ) : null}
      </svg>
    </span>
  );
});

function ScreenContent({
  x,
  y,
  w,
  h,
  screenState,
}: {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly screenState: ScreenState;
}) {
  if (screenState === "off") {
    return <rect x={x} y={y} width={w} height={h} fill="var(--room-screen-off)" />;
  }

  const glowColor =
    screenState === "done"
      ? "var(--room-screen-done)"
      : screenState === "failed"
        ? "var(--room-screen-error)"
        : screenState === "needsInput"
          ? "var(--mascot-alert)"
          : screenState === "waiting"
            ? "var(--mascot-sleep)"
            : "var(--room-screen-glow)";
  const glowOpacity = screenState === "waiting" ? 0.14 : 0.22;
  const cx = x + Math.floor(w / 2);

  return (
    <>
      {/* Static pixel screen glow halo around lit screens (zero continuous repainting) */}
      <rect
        x={x - 2}
        y={y - 2}
        width={w + 4}
        height={h + 4}
        fill={glowColor}
        opacity={glowOpacity}
      />
      <rect x={x} y={y} width={w} height={h} fill="var(--room-screen-bg)" />
      <g data-mascot-part="screen">
        {screenState === "working" ? (
          <>
            <rect
              x={x + 1}
              y={y + 1}
              width={Math.max(3, w - 4)}
              height="1"
              fill="var(--room-screen-glow)"
            />
            <rect
              x={x + 1}
              y={y + 3}
              width={Math.max(4, w - 2)}
              height="1"
              fill="var(--room-screen-glow)"
            />
            <rect
              x={x + 1}
              y={y + 5}
              width={Math.max(2, w - 6)}
              height="1"
              fill="var(--room-screen-glow)"
            />
            <rect
              x={x + Math.max(4, w - 4)}
              y={y + 5}
              width="1"
              height="1"
              fill="var(--room-cursor)"
            />
          </>
        ) : screenState === "needsInput" ? (
          <>
            <rect x={x + 1} y={y + 1} width={w - 2} height="1" fill="var(--mascot-alert)" />
            <rect x={cx} y={y + 3} width="1" height="2" fill="var(--mascot-alert)" />
          </>
        ) : screenState === "done" ? (
          <>
            <rect x={cx - 2} y={y + 3} width="1" height="1" fill="var(--room-screen-done)" />
            <rect x={cx - 1} y={y + 4} width="1" height="1" fill="var(--room-screen-done)" />
            <rect x={cx} y={y + 3} width="1" height="1" fill="var(--room-screen-done)" />
            <rect x={cx + 1} y={y + 2} width="1" height="1" fill="var(--room-screen-done)" />
            <rect x={cx + 2} y={y + 1} width="1" height="1" fill="var(--room-screen-done)" />
          </>
        ) : screenState === "failed" ? (
          <>
            <rect x={cx - 2} y={y + 1} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx + 2} y={y + 1} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx - 1} y={y + 2} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx + 1} y={y + 2} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx} y={y + 3} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx - 1} y={y + 4} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx + 1} y={y + 4} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx - 2} y={y + 5} width="1" height="1" fill="var(--room-screen-error)" />
            <rect x={cx + 2} y={y + 5} width="1" height="1" fill="var(--room-screen-error)" />
          </>
        ) : (
          <>
            <rect
              x={x + 2}
              y={y + 3}
              width={Math.max(3, w - 5)}
              height="1"
              fill="var(--mascot-sleep)"
            />
            <rect x={x + w - 2} y={y + 3} width="1" height="1" fill="var(--mascot-sleep)" />
          </>
        )}
      </g>
    </>
  );
}

/** Worker desk station (34x22 pixel units): chair, wooden desk, keyboard, mug, and monitor. */
export const DeskSprite = memo(function DeskSprite({
  screenState,
}: {
  readonly screenState: ScreenState;
}) {
  return (
    <span aria-hidden="true" data-pm-sprite="desk" className="inline-flex shrink-0 select-none">
      <svg viewBox="0 0 34 22" shapeRendering="crispEdges" className="size-full overflow-visible">
        {/* Desk chair */}
        <rect x="2" y="7" width="2" height="8" fill="var(--room-chair)" />
        <rect x="3" y="14" width="9" height="2" fill="var(--room-chair)" />
        <rect x="7" y="16" width="2" height="3" fill="var(--room-chair-shade)" />
        <rect x="4" y="19" width="8" height="1" fill="var(--room-chair-shade)" />
        <rect x="4" y="20" width="1" height="1" fill="var(--room-chair-shade)" />
        <rect x="11" y="20" width="1" height="1" fill="var(--room-chair-shade)" />

        {/* Desk surface, leg, drawer pedestal, and mug */}
        <rect x="11" y="12" width="22" height="2" fill="var(--room-desk-top)" />
        <rect x="11" y="14" width="22" height="1" fill="var(--room-desk-shade)" />
        <rect x="13" y="15" width="2" height="6" fill="var(--room-desk-shade)" />
        <rect x="25" y="15" width="6" height="6" fill="var(--room-desk-shade)" />
        <rect x="26" y="16" width="4" height="2" fill="var(--room-desk-top)" />
        <rect x="26" y="19" width="4" height="1" fill="var(--room-desk-top)" />
        <rect x="27" y="17" width="2" height="1" fill="var(--room-desk-shade)" />
        <rect x="30" y="9" width="2" height="3" fill="var(--room-mug)" />
        <rect x="32" y="10" width="1" height="1" fill="var(--room-mug)" />

        {/* Keyboard */}
        <rect x="13" y="11" width="7" height="1" fill="var(--room-kb)" />
        <rect x="14" y="11" width="1" height="1" fill="var(--room-kb-key)" />
        <rect x="16" y="11" width="1" height="1" fill="var(--room-kb-key)" />
        <rect x="18" y="11" width="1" height="1" fill="var(--room-kb-key)" />

        {/* Monitor bezel, stand, and screen */}
        <rect x="20" y="3" width="11" height="8" fill="var(--room-monitor-bezel)" />
        <rect x="24" y="11" width="3" height="1" fill="var(--room-monitor-bezel)" />
        <rect x="22" y="11" width="7" height="1" fill="var(--room-monitor-bezel)" />
        <ScreenContent x={21} y={4} w={9} h={6} screenState={screenState} />
      </svg>
    </span>
  );
});

/** Bigger coordinator executive table (52x26 pixel units) on a woven pixel rug. */
export const CoordinatorTableSprite = memo(function CoordinatorTableSprite({
  screenState,
}: {
  readonly screenState: ScreenState;
}) {
  return (
    <span
      aria-hidden="true"
      data-pm-sprite="coord-table"
      className="inline-flex shrink-0 select-none"
    >
      <svg viewBox="0 0 52 26" shapeRendering="crispEdges" className="size-full overflow-visible">
        {/* Woven pixel rug under the coordinator's table */}
        <rect x="0" y="17" width="52" height="9" fill="var(--room-rug-border)" />
        <rect x="1" y="18" width="50" height="7" fill="var(--room-rug)" />
        <rect x="2" y="19" width="48" height="1" fill="var(--room-rug-accent)" opacity="0.55" />
        <rect x="2" y="23" width="48" height="1" fill="var(--room-rug-accent)" opacity="0.55" />

        {/* Executive high-back chair */}
        <rect x="4" y="6" width="2" height="11" fill="var(--room-chair)" />
        <rect x="5" y="15" width="10" height="2" fill="var(--room-chair)" />
        <rect x="9" y="17" width="2" height="4" fill="var(--room-chair-shade)" />
        <rect x="6" y="21" width="8" height="1" fill="var(--room-chair-shade)" />
        <rect x="6" y="22" width="1" height="1" fill="var(--room-chair-shade)" />
        <rect x="13" y="22" width="1" height="1" fill="var(--room-chair-shade)" />

        {/* Bigger executive desk */}
        <rect x="15" y="13" width="33" height="2" fill="var(--room-desk-top)" />
        <rect x="15" y="15" width="33" height="1" fill="var(--room-desk-shade)" />
        <rect x="17" y="16" width="3" height="7" fill="var(--room-desk-shade)" />
        <rect x="38" y="16" width="8" height="7" fill="var(--room-desk-shade)" />
        <rect x="39" y="17" width="6" height="2" fill="var(--room-desk-top)" />
        <rect x="39" y="20" width="6" height="2" fill="var(--room-desk-top)" />
        <rect x="41" y="18" width="2" height="1" fill="var(--room-desk-shade)" />
        <rect x="41" y="21" width="2" height="1" fill="var(--room-desk-shade)" />

        {/* Small succulent on coordinator's corner */}
        <rect x="43" y="11" width="4" height="2" fill="var(--room-pot)" />
        <rect x="44" y="9" width="2" height="2" fill="var(--room-plant)" />
        <rect x="43" y="10" width="1" height="1" fill="var(--room-plant)" />
        <rect x="46" y="10" width="1" height="1" fill="var(--room-plant)" />
        <rect x="44" y="9" width="1" height="1" fill="var(--room-plant-light)" />

        {/* Keyboard */}
        <rect x="17" y="12" width="8" height="1" fill="var(--room-kb)" />
        <rect x="18" y="12" width="1" height="1" fill="var(--room-kb-key)" />
        <rect x="20" y="12" width="1" height="1" fill="var(--room-kb-key)" />
        <rect x="22" y="12" width="1" height="1" fill="var(--room-kb-key)" />
        <rect x="24" y="12" width="1" height="1" fill="var(--room-kb-key)" />

        {/* Wide command monitor */}
        <rect x="26" y="4" width="15" height="8" fill="var(--room-monitor-bezel)" />
        <rect x="32" y="12" width="3" height="1" fill="var(--room-monitor-bezel)" />
        <rect x="29" y="12" width="9" height="1" fill="var(--room-monitor-bezel)" />
        <ScreenContent x={27} y={5} w={13} h={6} screenState={screenState} />
      </svg>
    </span>
  );
});

const DoorSprite = memo(function DoorSprite({
  open,
  doorRef,
}: {
  readonly open: boolean;
  readonly doorRef: Ref<HTMLSpanElement>;
}) {
  return (
    <span
      ref={doorRef}
      aria-hidden="true"
      data-pm-sprite="door"
      data-door-open={open ? "true" : "false"}
      className="inline-flex shrink-0 self-end select-none"
    >
      <svg viewBox="0 0 14 17" shapeRendering="crispEdges" className="size-full">
        {/* Door frame */}
        <rect x="0" y="0" width="14" height="17" fill="var(--room-door-frame)" />
        {open ? (
          <>
            {/* Open doorway + ajar door leaf */}
            <rect x="1" y="1" width="12" height="16" fill="var(--room-door-opening)" />
            <rect x="1" y="1" width="4" height="16" fill="var(--room-door)" />
            <rect x="4" y="1" width="1" height="16" fill="var(--room-door-shade)" />
            <rect x="3" y="9" width="1" height="1" fill="var(--room-door-knob)" />
          </>
        ) : (
          <>
            {/* Closed paneled wood door */}
            <rect x="1" y="1" width="12" height="16" fill="var(--room-door)" />
            <rect x="3" y="3" width="8" height="4" fill="var(--room-door-shade)" />
            <rect x="3" y="10" width="8" height="5" fill="var(--room-door-shade)" />
            <rect x="10" y="9" width="1" height="1" fill="var(--room-door-knob)" />
          </>
        )}
      </svg>
    </span>
  );
});

const WindowSprite = memo(function WindowSprite({ className }: { readonly className?: string }) {
  return (
    <span
      aria-hidden="true"
      data-pm-sprite="window"
      className={cn("inline-flex shrink-0 select-none", className)}
    >
      <svg viewBox="0 0 16 13" shapeRendering="crispEdges" className="size-full">
        <rect x="1" y="0" width="14" height="12" fill="var(--room-frame)" />
        <rect x="2" y="1" width="12" height="10" fill="var(--room-sky)" />
        <rect x="3" y="3" width="3" height="1" fill="var(--room-sky-detail)" />
        <rect x="10" y="2" width="2" height="1" fill="var(--room-sky-detail)" />
        <rect x="11" y="8" width="2" height="1" fill="var(--room-sky-detail)" />
        <rect x="7" y="1" width="1" height="10" fill="var(--room-frame)" />
        <rect x="2" y="6" width="12" height="1" fill="var(--room-frame)" />
        <rect x="0" y="12" width="16" height="1" fill="var(--room-frame-light)" />
      </svg>
    </span>
  );
});

const ShelfSprite = memo(function ShelfSprite() {
  return (
    <span aria-hidden="true" data-pm-sprite="shelf" className="inline-flex shrink-0 select-none">
      <svg viewBox="0 0 15 8" shapeRendering="crispEdges" className="size-full">
        <rect x="0" y="5" width="15" height="1" fill="var(--room-wood)" />
        <rect x="2" y="6" width="1" height="2" fill="var(--room-desk-shade)" />
        <rect x="12" y="6" width="1" height="2" fill="var(--room-desk-shade)" />
        <rect x="1" y="1" width="2" height="4" fill="var(--room-book-a)" />
        <rect x="3" y="2" width="2" height="3" fill="var(--room-book-b)" />
        <rect x="5" y="1" width="1" height="4" fill="var(--room-book-c)" />
        <rect x="9" y="3" width="4" height="2" fill="var(--room-pot)" />
        <rect x="10" y="1" width="2" height="2" fill="var(--room-plant)" />
        <rect x="9" y="2" width="1" height="1" fill="var(--room-plant)" />
        <rect x="12" y="2" width="1" height="1" fill="var(--room-plant)" />
        <rect x="10" y="1" width="1" height="1" fill="var(--room-plant-light)" />
      </svg>
    </span>
  );
});

const CornerPlantSprite = memo(function CornerPlantSprite() {
  return (
    <span
      aria-hidden="true"
      data-pm-sprite="plant"
      className="inline-flex shrink-0 self-end select-none"
    >
      <svg viewBox="0 0 9 14" shapeRendering="crispEdges" className="size-full">
        <rect x="2" y="10" width="5" height="4" fill="var(--room-pot)" />
        <rect x="1" y="9" width="7" height="1" fill="var(--room-pot)" />
        <rect x="4" y="4" width="1" height="5" fill="var(--room-plant)" />
        <rect x="2" y="5" width="2" height="3" fill="var(--room-plant)" />
        <rect x="5" y="4" width="2" height="4" fill="var(--room-plant)" />
        <rect x="3" y="2" width="3" height="2" fill="var(--room-plant-light)" />
        <rect x="1" y="6" width="1" height="2" fill="var(--room-plant-light)" />
        <rect x="7" y="5" width="1" height="2" fill="var(--room-plant-light)" />
      </svg>
    </span>
  );
});

/** Back wall strip on top of each office room: door at far left, windows, shelf, and plant. */
export const OfficeBackWall = memo(function OfficeBackWall({
  doorOpen,
  doorRef,
}: {
  readonly doorOpen: boolean;
  readonly doorRef: Ref<HTMLSpanElement>;
}) {
  return (
    <div
      data-pm-office-wall=""
      className="flex w-full items-center justify-between gap-3 px-2.5 sm:px-4"
    >
      <DoorSprite open={doorOpen} doorRef={doorRef} />
      <div className="flex items-center gap-6">
        <WindowSprite />
        <WindowSprite className="hidden @[34rem]:inline-flex" />
      </div>
      <div className="flex items-center gap-3 self-stretch">
        <ShelfSprite />
        <CornerPlantSprite />
      </div>
    </div>
  );
});
