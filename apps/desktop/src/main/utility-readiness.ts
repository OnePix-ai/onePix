// Complete host construction verifies packaged resources, media and template bytes.
// This fixed startup watchdog is separate from release startup performance evidence.
const PACKAGED_UTILITY_READINESS_TIMEOUT_MS = 60_000;
const DEVELOPMENT_UTILITY_READINESS_TIMEOUT_MS = 60_000;

export function utilityReadinessTimeoutMs(isPackaged: boolean): number {
  return isPackaged
    ? PACKAGED_UTILITY_READINESS_TIMEOUT_MS
    : DEVELOPMENT_UTILITY_READINESS_TIMEOUT_MS;
}
