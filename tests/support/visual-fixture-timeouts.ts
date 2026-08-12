import { mediaLimits } from "@onepix/media";

const productionVisualTemplateCount = 31;
const fixtureWatchdogMs =
  productionVisualTemplateCount * mediaLimits.renderTimeoutMs + 30_000;

export const visualFixtureTimeouts = Object.freeze({
  childProcessMs: fixtureWatchdogMs + 20_000,
  fixtureWatchdogMs,
  playwrightMs: fixtureWatchdogMs + 140_000,
  resultWaitMs: fixtureWatchdogMs + 10_000,
});
