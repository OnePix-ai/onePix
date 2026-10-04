const MEBIBYTE = 1024 * 1024;

export const releasePackageSizeBudgets = Object.freeze({
  app_asar: 8 * MEBIBYTE,
  dmg: 400 * MEBIBYTE,
  installed_app: 600 * MEBIBYTE,
  native_fs_guard: 16 * MEBIBYTE,
  nsis: 400 * MEBIBYTE,
  update_metadata: 256 * 1024,
  zip: 400 * MEBIBYTE,
});

export type PackageSizeSubject = keyof typeof releasePackageSizeBudgets;

function assertNonNegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a nonnegative finite number`);
  }
}

function assertNonNegativeInteger(value: number, label: string): void {
  assertNonNegativeFinite(value, label);
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${label} must be a safe integer`);
  }
}

export function evaluatePackageSizeBudget(
  subject: PackageSizeSubject,
  actualBytes: number,
) {
  assertNonNegativeInteger(actualBytes, "Package size");
  const budgetBytes = releasePackageSizeBudgets[subject];
  return Object.freeze({
    actual_bytes: actualBytes,
    budget_bytes: budgetBytes,
    pass: actualBytes <= budgetBytes,
    subject,
  });
}

export function percentile(samples: readonly number[], quantile: number): number {
  if (samples.length === 0) {
    throw new TypeError("Percentile requires at least one sample");
  }
  if (!Number.isFinite(quantile) || quantile <= 0 || quantile > 1) {
    throw new TypeError("Percentile quantile must be greater than zero and at most one");
  }
  for (const [index, sample] of samples.entries()) {
    assertNonNegativeFinite(sample, `Sample ${index}`);
  }
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * quantile) - 1]!;
}

export interface PairedPerformanceBudgetInput {
  readonly baseline_ms: readonly number[];
  readonly candidate_ms: readonly number[];
  readonly max_ratio: number;
}

export function evaluatePairedPerformanceBudget(
  input: PairedPerformanceBudgetInput,
) {
  if (input.baseline_ms.length !== input.candidate_ms.length || input.baseline_ms.length === 0) {
    throw new TypeError("Paired performance inputs must contain the same nonzero sample count");
  }
  assertNonNegativeFinite(input.max_ratio, "Maximum ratio");
  const baselineP95 = percentile(input.baseline_ms, 0.95);
  const candidateP95 = percentile(input.candidate_ms, 0.95);
  if (baselineP95 === 0) {
    throw new TypeError("Baseline p95 must be greater than zero");
  }
  const ratio = candidateP95 / baselineP95;
  return Object.freeze({
    baseline_p95_ms: baselineP95,
    candidate_p95_ms: candidateP95,
    max_ratio: input.max_ratio,
    pass: ratio <= input.max_ratio,
    ratio,
    sample_count: input.baseline_ms.length,
  });
}

export interface StartupBudgetInput {
  readonly cold_ms: readonly number[];
  readonly warm_ms: readonly number[];
}

function startupSeries(samples: readonly number[], label: string) {
  if (samples.length !== 10) {
    throw new TypeError(`${label} startup requires exactly ten samples`);
  }
  const p95 = percentile(samples, 0.95);
  const maximum = Math.max(...samples);
  return Object.freeze({
    max_ms: maximum,
    p95_ms: p95,
    pass: p95 <= 15_000 && maximum <= 20_000,
    sample_count: samples.length,
  });
}

export function evaluateStartupBudget(input: StartupBudgetInput) {
  const cold = startupSeries(input.cold_ms, "Cold");
  const warm = startupSeries(input.warm_ms, "Warm");
  return Object.freeze({ cold, pass: cold.pass && warm.pass, warm });
}

export interface LongRunBudgetInput {
  readonly active_handles_after: number;
  readonly active_handles_baseline: number;
  readonly rss_after_bytes: number;
  readonly rss_baseline_bytes: number;
  readonly unexpected_failures: number;
  readonly orphan_processes: number;
}

export function evaluateLongRunBudget(input: LongRunBudgetInput) {
  for (const [label, value] of Object.entries(input)) {
    assertNonNegativeInteger(value, label);
  }
  if (input.rss_baseline_bytes === 0) {
    throw new TypeError("RSS baseline must be greater than zero");
  }
  const handleDelta = input.active_handles_after - input.active_handles_baseline;
  const rssDeltaBytes = input.rss_after_bytes - input.rss_baseline_bytes;
  const rssDeltaRatio = rssDeltaBytes / input.rss_baseline_bytes;
  const pass = input.unexpected_failures === 0 &&
    input.orphan_processes === 0 &&
    handleDelta <= 16 &&
    rssDeltaBytes <= 128 * MEBIBYTE &&
    rssDeltaRatio <= 0.25;
  return Object.freeze({
    active_handle_delta: handleDelta,
    pass,
    rss_delta_bytes: rssDeltaBytes,
    rss_delta_ratio: rssDeltaRatio,
    unexpected_failures: input.unexpected_failures,
    orphan_processes: input.orphan_processes,
  });
}
