export type UtilityExecutionMode = "development" | "packaged";

export function parseUtilityExecutionMode(
  value: unknown,
): UtilityExecutionMode {
  if (value === "development" || value === "packaged") return value;
  throw new TypeError("Utility execution mode is invalid");
}

export function readUtilityFixtureCapabilitySetting(
  modeValue: unknown,
  value: unknown,
): boolean {
  const mode = parseUtilityExecutionMode(modeValue);
  if (mode === "packaged") return false;
  if (value === undefined || value === "") return false;
  if (value === "1") return true;
  throw new TypeError("Utility fixture capability setting is invalid");
}
