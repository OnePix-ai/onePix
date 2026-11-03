// Six original routes, the visual-only repair, and one batch child. The existing
// three-route mixed-media case likewise budgets 120 seconds per execution.
const executionCount = 6 + 1 + 1;
const playwrightMs = executionCount * 120_000;

export const fullPipelineVisualTimeouts = Object.freeze({
  playwrightMs,
  childProcessMs: playwrightMs - 20_000,
  fixtureWatchdogMs: playwrightMs - 40_000,
});
