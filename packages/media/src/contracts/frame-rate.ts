/** FFprobe reports rational rates; compare their value without accepting an adjacent rate. */
export function frameRateValue(rate: string | undefined): number | undefined {
  if (rate === undefined || !/^\d+(?:\/\d+)?$/u.test(rate)) return undefined;
  const [numeratorText, denominatorText = "1"] = rate.split("/");
  const numerator = Number(numeratorText);
  const denominator = Number(denominatorText);
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || denominator <= 0) {
    return undefined;
  }
  const value = numerator / denominator;
  return value >= 1 && value <= 120 ? value : undefined;
}

export function matchesFrameRate(actual: string | undefined, expected: number): boolean {
  const actualValue = frameRateValue(actual);
  return actualValue !== undefined && Number.isFinite(expected) &&
    Math.abs(actualValue - expected) <= 1e-9;
}
