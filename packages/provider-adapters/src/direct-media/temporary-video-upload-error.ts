import type { ProviderFailure } from "@onepix/model-ports";

import { temporaryVideoUploadFailures as failures, type TemporaryVideoUploadFailureReason } from "@onepix/model-ports/temporary-video-upload-failures";

export type { TemporaryVideoUploadFailureReason } from "@onepix/model-ports/temporary-video-upload-failures";

export class TemporaryVideoUploadError extends Error {
  readonly failure: Readonly<Pick<ProviderFailure, "code" | "detail"> & { phase: "configure" | "connect" }>;

  constructor(readonly reason: TemporaryVideoUploadFailureReason) {
    const failure = Object.hasOwn(failures, reason) ? failures[reason] : failures.unavailable;
    super(failure.detail);
    this.name = "TemporaryVideoUploadError";
    this.failure = Object.freeze({ ...failure });
    Object.freeze(this);
  }
}
