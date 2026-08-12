import { describe, expect, it } from "vitest";

import { mediaLimits } from "@onepix/media";

import { visualFixtureTimeouts } from "../support/visual-fixture-timeouts.js";

describe("visual fixture timeout budget", () => {
  it("covers the complete production catalog with ordered bounded deadlines", () => {
    const productionTemplateCount = 31;
    const fixtureStartupAllowanceMs = 30_000;

    expect(visualFixtureTimeouts.fixtureWatchdogMs).toBeGreaterThanOrEqual(
      productionTemplateCount * mediaLimits.renderTimeoutMs +
        fixtureStartupAllowanceMs,
    );
    expect(
      visualFixtureTimeouts.resultWaitMs -
        visualFixtureTimeouts.fixtureWatchdogMs,
    ).toBeGreaterThanOrEqual(10_000);
    expect(
      visualFixtureTimeouts.childProcessMs -
        visualFixtureTimeouts.resultWaitMs,
    ).toBeGreaterThanOrEqual(10_000);
    expect(
      visualFixtureTimeouts.playwrightMs -
        visualFixtureTimeouts.childProcessMs,
    ).toBeGreaterThanOrEqual(120_000);
    expect(visualFixtureTimeouts.playwrightMs).toBeLessThanOrEqual(720_000);
  });
});
