import { describe, expect, it } from "@effect/vitest";

import { estimateRemainingUsd } from "./UsageDollars.ts";

describe("estimateRemainingUsd", () => {
  it("computes remaining API-priced dollars and guards noisy, exhausted, or non-positive inputs", () => {
    expect(estimateRemainingUsd({ usedPercent: 25, spentUsd: 50 })).toBeCloseTo(150);
    expect(estimateRemainingUsd({ usedPercent: 5, spentUsd: 10 })).toBeCloseTo(190);
    expect(estimateRemainingUsd({ usedPercent: 4.9, spentUsd: 10 })).toBeUndefined();
    expect(estimateRemainingUsd({ usedPercent: 0, spentUsd: 10 })).toBeUndefined();
    expect(estimateRemainingUsd({ usedPercent: 100, spentUsd: 10 })).toBeUndefined();
    expect(estimateRemainingUsd({ usedPercent: 105, spentUsd: 10 })).toBeUndefined();
    expect(estimateRemainingUsd({ usedPercent: 50, spentUsd: 0 })).toBeUndefined();
    expect(estimateRemainingUsd({ usedPercent: 50, spentUsd: -5 })).toBeUndefined();
  });
});
