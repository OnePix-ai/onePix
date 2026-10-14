export type UtilityExecutionMode = "development" | "packaged";

export interface UtilityBatchFixtureSetting {
  readonly failureIndex?: number;
  readonly slowSecondBatch: boolean;
}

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

export function readUtilityAgentFixtureSetting(
  modeValue: unknown,
  e2eModeValue: unknown,
  value: unknown,
): boolean {
  const mode = parseUtilityExecutionMode(modeValue);
  if (mode === "packaged" || e2eModeValue !== "1") return false;
  if (value === undefined || value === "") return false;
  if (value === "1") return true;
  throw new TypeError("Utility Agent fixture setting is invalid");
}

export function readUtilityProviderTaskFixtureSetting(
  modeValue: unknown,
  e2eModeValue: unknown,
  fixtureCapabilities: boolean,
  value: unknown,
): boolean {
  const mode = parseUtilityExecutionMode(modeValue);
  if (
    mode === "packaged" ||
    e2eModeValue !== "1" ||
    fixtureCapabilities !== true
  ) {
    return false;
  }
  if (value === undefined || value === "") return false;
  if (value === "1") return true;
  throw new TypeError("Utility provider-task fixture setting is invalid");
}

export function readUtilityBatchFixtureSetting(
  modeValue: unknown,
  e2eModeValue: unknown,
  fixtureCapabilities: boolean,
  failureIndexValue: unknown,
  slowSecondBatchValue: unknown,
): UtilityBatchFixtureSetting | undefined {
  const mode = parseUtilityExecutionMode(modeValue);
  if (
    mode === "packaged" ||
    e2eModeValue !== "1" ||
    fixtureCapabilities !== true
  ) {
    return undefined;
  }

  const hasFailureIndex = failureIndexValue !== undefined &&
    failureIndexValue !== "";
  const hasSlowSecondBatch = slowSecondBatchValue !== undefined &&
    slowSecondBatchValue !== "";
  if (!hasFailureIndex && !hasSlowSecondBatch) return undefined;

  let failureIndex: number | undefined;
  if (hasFailureIndex) {
    if (
      typeof failureIndexValue !== "string" ||
      !/^(?:0|[1-9][0-9]?)$/u.test(failureIndexValue)
    ) {
      throw new TypeError("Utility Batch fixture setting is invalid");
    }
    failureIndex = Number(failureIndexValue);
  }
  if (hasSlowSecondBatch && slowSecondBatchValue !== "1") {
    throw new TypeError("Utility Batch fixture setting is invalid");
  }
  return Object.freeze({
    ...(failureIndex === undefined ? {} : { failureIndex }),
    slowSecondBatch: hasSlowSecondBatch,
  });
}

/** Explicit fault injection; controlled provider capabilities alone keep real persistence. */
export function readUtilityFailureFixtureSetting(modeValue: unknown, e2eModeValue: unknown, fixtureCapabilities: boolean, value: unknown): boolean {
  if (parseUtilityExecutionMode(modeValue) === "packaged" || e2eModeValue !== "1" || !fixtureCapabilities) return false;
  if (value === undefined || value === "") return false;
  if (value === "1") return true;
  throw new TypeError("Utility failure fixture setting is invalid");
}
