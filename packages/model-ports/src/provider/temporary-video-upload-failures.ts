/** Safe pre-submit diagnoses shared by the upload boundary and task reporting. */
export const temporaryVideoUploadFailures = {
  disabled: { code: "CONFIG_INVALID", phase: "configure", detail: "beacon.host temporary video hosting is disabled" },
  "rate-limited": { code: "RATE_LIMITED", phase: "connect", detail: "beacon.host temporarily limited video uploads" },
  capacity: { code: "QUOTA_EXCEEDED", phase: "connect", detail: "beacon.host has insufficient storage for this video upload" },
  unavailable: { code: "UPSTREAM_UNAVAILABLE", phase: "connect", detail: "beacon.host could not complete the temporary video upload" },
} as const;

export type TemporaryVideoUploadFailureReason = keyof typeof temporaryVideoUploadFailures;


export function temporaryVideoUploadFailureMessage(failure: {
  code: string;
  phase: string;
  detail: string;
  retryable: boolean;
}): string | undefined {
  if (failure.retryable) return undefined;
  return Object.values(temporaryVideoUploadFailures).find(
    known => known.code === failure.code && known.phase === failure.phase && known.detail === failure.detail,
  )?.detail;
}
