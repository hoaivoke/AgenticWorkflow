import { memo, useId } from "react";

import { cn } from "../lib/utils";
import type { AgentMood, ProviderSkin } from "./agentsDashboard.logic";
import "./agentMascot.css";

interface AgentMascotProps {
  readonly skin: ProviderSkin;
  readonly mood: AgentMood;
  readonly className?: string;
}

/** Original 64x36 pixel-art studio room with the provider-skinned bot seated at its desk. */
export const AgentMascot = memo(function AgentMascot({ skin, mood, className }: AgentMascotProps) {
  const gradientId = useId();
  const bodyFill = skin === "antigravity" ? `url(#${gradientId})` : "var(--mascot-body)";

  return (
    <span
      aria-hidden="true"
      data-pm-mascot=""
      data-mascot-skin={skin}
      data-mascot-mood={mood}
      className={cn(
        "inline-flex aspect-16/9 w-full shrink-0 overflow-hidden rounded-md border border-border/60",
        className,
      )}
    >
      <svg viewBox="0 0 64 36" shapeRendering="crispEdges" className="size-full">
        {skin === "antigravity" ? (
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="var(--mascot-grad-from)" />
              <stop offset="100%" stopColor="var(--mascot-grad-to)" />
            </linearGradient>
          </defs>
        ) : null}

        {/* Room back wall, dado rail, and wood floor */}
        <rect x="0" y="0" width="64" height="22" fill="var(--room-wall)" />
        <rect x="0" y="22" width="64" height="1" fill="var(--room-trim)" />
        <rect x="0" y="23" width="64" height="2" fill="var(--room-wall-lower)" />
        <rect x="0" y="25" width="64" height="1" fill="var(--room-trim)" />
        <rect x="0" y="26" width="64" height="10" fill="var(--room-floor)" />
        <rect x="0" y="29" width="64" height="1" fill="var(--room-floor-line)" />
        <rect x="0" y="33" width="64" height="1" fill="var(--room-floor-line)" />

        {/* Left window with sunlit sky / night sky details */}
        <rect x="4" y="4" width="13" height="12" fill="var(--room-frame)" />
        <rect x="5" y="5" width="11" height="10" fill="var(--room-sky)" />
        <rect x="6" y="7" width="3" height="1" fill="var(--room-sky-detail)" />
        <rect x="12" y="6" width="2" height="1" fill="var(--room-sky-detail)" />
        <rect x="13" y="12" width="2" height="1" fill="var(--room-sky-detail)" />
        <rect x="10" y="5" width="1" height="10" fill="var(--room-frame)" />
        <rect x="5" y="10" width="11" height="1" fill="var(--room-frame)" />
        <rect x="3" y="16" width="15" height="1" fill="var(--room-frame-light)" />

        {/* Right wall shelf with books and potted plant */}
        <rect x="47" y="10" width="13" height="1" fill="var(--room-wood)" />
        <rect x="49" y="11" width="1" height="1" fill="var(--room-desk-shade)" />
        <rect x="57" y="11" width="1" height="1" fill="var(--room-desk-shade)" />
        <rect x="48" y="6" width="2" height="4" fill="var(--room-book-a)" />
        <rect x="50" y="7" width="2" height="3" fill="var(--room-book-b)" />
        <rect x="52" y="6" width="1" height="4" fill="var(--room-book-c)" />
        <rect x="55" y="8" width="4" height="2" fill="var(--room-pot)" />
        <rect x="56" y="6" width="2" height="2" fill="var(--room-plant)" />
        <rect x="55" y="7" width="1" height="1" fill="var(--room-plant)" />
        <rect x="58" y="7" width="1" height="1" fill="var(--room-plant)" />
        <rect x="56" y="6" width="1" height="1" fill="var(--room-plant-light)" />

        {/* Desk chair behind the bot */}
        <rect x="15" y="17" width="2" height="9" fill="var(--room-chair)" />
        <rect x="16" y="25" width="10" height="2" fill="var(--room-chair)" />
        <rect x="20" y="27" width="2" height="4" fill="var(--room-chair-shade)" />
        <rect x="17" y="31" width="8" height="1" fill="var(--room-chair-shade)" />
        <rect x="17" y="32" width="1" height="1" fill="var(--room-chair-shade)" />
        <rect x="24" y="32" width="1" height="1" fill="var(--room-chair-shade)" />

        {/* Desk surface, leg, drawer pedestal, and mug */}
        <rect x="27" y="22" width="32" height="2" fill="var(--room-desk-top)" />
        <rect x="27" y="24" width="32" height="1" fill="var(--room-desk-shade)" />
        <rect x="29" y="25" width="2" height="8" fill="var(--room-desk-shade)" />
        <rect x="49" y="25" width="8" height="8" fill="var(--room-desk-shade)" />
        <rect x="50" y="26" width="6" height="2" fill="var(--room-desk-top)" />
        <rect x="50" y="29" width="6" height="2" fill="var(--room-desk-top)" />
        <rect x="52" y="27" width="2" height="1" fill="var(--room-desk-shade)" />
        <rect x="52" y="30" width="2" height="1" fill="var(--room-desk-shade)" />
        <rect x="54" y="19" width="2" height="3" fill="var(--room-mug)" />
        <rect x="56" y="20" width="1" height="1" fill="var(--room-mug)" />

        {/* Desk monitor with mood-aware screen */}
        <rect x="39" y="13" width="13" height="8" fill="var(--room-monitor-bezel)" />
        <rect x="40" y="14" width="11" height="6" fill="var(--room-screen-bg)" />
        <rect x="44" y="21" width="3" height="1" fill="var(--room-monitor-bezel)" />
        <rect x="42" y="21" width="7" height="1" fill="var(--room-monitor-bezel)" />
        <g data-mascot-part="screen">
          {mood === "working" ? (
            <>
              <rect x="41" y="15" width="6" height="1" fill="var(--room-screen-glow)" />
              <rect x="41" y="17" width="8" height="1" fill="var(--room-screen-glow)" />
              <rect x="41" y="19" width="4" height="1" fill="var(--room-screen-glow)" />
              <rect x="46" y="19" width="1" height="1" fill="var(--mascot-prop-light)" />
            </>
          ) : mood === "needsInput" ? (
            <>
              <rect x="41" y="15" width="9" height="1" fill="var(--mascot-alert)" />
              <rect x="45" y="17" width="1" height="2" fill="var(--mascot-alert)" />
            </>
          ) : mood === "done" ? (
            <>
              <rect x="43" y="17" width="1" height="1" fill="var(--room-screen-done)" />
              <rect x="44" y="18" width="1" height="1" fill="var(--room-screen-done)" />
              <rect x="45" y="17" width="1" height="1" fill="var(--room-screen-done)" />
              <rect x="46" y="16" width="1" height="1" fill="var(--room-screen-done)" />
              <rect x="47" y="15" width="1" height="1" fill="var(--room-screen-done)" />
            </>
          ) : mood === "failed" ? (
            <>
              <rect x="43" y="15" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="47" y="15" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="44" y="16" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="46" y="16" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="45" y="17" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="44" y="18" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="46" y="18" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="43" y="19" width="1" height="1" fill="var(--room-screen-error)" />
              <rect x="47" y="19" width="1" height="1" fill="var(--room-screen-error)" />
            </>
          ) : (
            <>
              <rect x="42" y="17" width="6" height="1" fill="var(--mascot-sleep)" />
              <rect x="49" y="17" width="1" height="1" fill="var(--mascot-sleep)" />
            </>
          )}
        </g>

        {/* Keyboard resting on the desk */}
        <rect x="29" y="21" width="9" height="1" fill="var(--mascot-prop)" />
        <rect x="30" y="21" width="1" height="1" fill="var(--mascot-prop-light)" />
        <rect x="32" y="21" width="1" height="1" fill="var(--mascot-prop-light)" />
        <rect x="34" y="21" width="1" height="1" fill="var(--mascot-prop-light)" />
        <rect x="36" y="21" width="1" height="1" fill="var(--mascot-prop-light)" />

        {/* Original pixel bot seated at the desk */}
        <g transform="translate(17, 11)">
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

            {/* Seated boots */}
            <rect x="5" y="12" width="2" height="2" fill="var(--mascot-shade)" />
            <rect x="9" y="12" width="2" height="2" fill="var(--mascot-shade)" />

            {/* Face expressions by mood */}
            {mood === "working" ? (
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

            {/* Arms reaching for the desk keyboard or posed by mood */}
            {mood === "working" ? (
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

          {/* Mood indicators floating above the bot */}
          {mood === "waiting" ? (
            <>
              <rect x="13" y="-3" width="3" height="1" fill="var(--mascot-sleep)" />
              <rect x="14" y="-2" width="1" height="1" fill="var(--mascot-sleep)" />
              <rect x="13" y="-1" width="3" height="1" fill="var(--mascot-sleep)" />
            </>
          ) : mood === "needsInput" ? (
            <>
              <rect x="14" y="-4" width="1" height="3" fill="var(--mascot-alert)" />
              <rect x="14" y="0" width="1" height="1" fill="var(--mascot-alert)" />
            </>
          ) : null}
        </g>
      </svg>
    </span>
  );
});
