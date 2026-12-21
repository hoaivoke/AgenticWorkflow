import { memo, useId, useState } from "react";

import { cn } from "../lib/utils";
import type { AgentMood, ProviderSkin } from "./agentsDashboard.logic";
import "./agentMascot.css";

interface AgentMascotProps {
  readonly skin: ProviderSkin;
  readonly mood: AgentMood;
  readonly activityTick: number;
  readonly className?: string;
}

export const AgentMascot = memo(function AgentMascot({
  skin,
  mood,
  activityTick,
  className,
}: AgentMascotProps) {
  const gradientId = useId();
  const [tickBurst, setTickBurst] = useState<{
    readonly seen: number;
    readonly phase: 0 | 1 | 2;
  }>({ seen: activityTick, phase: 0 });

  if (tickBurst.seen !== activityTick) {
    setTickBurst({
      seen: activityTick,
      phase: tickBurst.phase === 1 ? 2 : 1,
    });
  }

  const burstClass =
    tickBurst.phase === 1
      ? "pm-mascot-burst-a"
      : tickBurst.phase === 2
        ? "pm-mascot-burst-b"
        : undefined;
  const bodyFill = skin === "antigravity" ? `url(#${gradientId})` : "var(--mascot-body)";

  return (
    <span
      aria-hidden="true"
      data-pm-mascot=""
      data-mascot-skin={skin}
      data-mascot-mood={mood}
      className={cn(
        "inline-flex size-11 shrink-0 items-center justify-center",
        burstClass,
        className,
      )}
    >
      <svg viewBox="0 0 16 16" shapeRendering="crispEdges" className="size-full overflow-visible">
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

          {/* Boots (hidden behind the keyboard while working) */}
          {mood === "working" ? null : (
            <>
              <rect x="5" y="12" width="2" height="2" fill="var(--mascot-shade)" />
              <rect x="9" y="12" width="2" height="2" fill="var(--mascot-shade)" />
            </>
          )}

          {/* Face expressions by mood */}
          {mood === "working" ? (
            <>
              <rect x="5" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="10" y="6" width="1" height="2" fill="var(--mascot-eye)" />
              <rect x="7" y="8" width="2" height="1" fill="var(--mascot-eye)" />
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
              {/* X eyes for failed */}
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

          {/* Arms by mood */}
          {mood === "working" ? (
            <>
              <g data-mascot-part="arm-left">
                <rect x="2" y="8" width="1" height="2" fill="var(--mascot-shade)" />
                <rect x="3" y="10" width="2" height="2" fill="var(--mascot-shade)" />
              </g>
              <g data-mascot-part="arm-right">
                <rect x="13" y="8" width="1" height="2" fill="var(--mascot-shade)" />
                <rect x="11" y="10" width="2" height="2" fill="var(--mascot-shade)" />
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

        {/* Mood props anchored outside the hopping body */}
        {mood === "working" ? (
          <>
            <rect x="3" y="12" width="10" height="2" fill="var(--mascot-prop)" />
            <rect x="4" y="12" width="1" height="1" fill="var(--mascot-prop-light)" />
            <rect x="6" y="12" width="1" height="1" fill="var(--mascot-prop-light)" />
            <rect x="8" y="12" width="1" height="1" fill="var(--mascot-prop-light)" />
            <rect x="10" y="12" width="1" height="1" fill="var(--mascot-prop-light)" />
            <rect x="11" y="12" width="1" height="1" fill="var(--mascot-prop-light)" />
          </>
        ) : mood === "waiting" ? (
          <>
            {/* Small pixel "z" */}
            <rect x="13" y="0" width="3" height="1" fill="var(--mascot-sleep)" />
            <rect x="14" y="1" width="1" height="1" fill="var(--mascot-sleep)" />
            <rect x="13" y="2" width="3" height="1" fill="var(--mascot-sleep)" />
          </>
        ) : mood === "needsInput" ? (
          <>
            {/* Crisp pixel "!" */}
            <rect x="14" y="0" width="1" height="3" fill="var(--mascot-alert)" />
            <rect x="14" y="4" width="1" height="1" fill="var(--mascot-alert)" />
          </>
        ) : null}
      </svg>
    </span>
  );
});
