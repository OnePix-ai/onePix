import { z } from "zod";

/** Native handle identity. Windows file bytes are opaque and never decoded as inode. */
export const nativeFileIdentitySchema = z.string().regex(
  /^nfi1:(?:windows:[0-9a-f]{16}:[0-9a-f]{32}|(?:darwin|linux):[0-9a-f]{16}:[0-9a-f]{16}:[0-9a-f]{32})$/u,
);
export type NativeFileIdentity = z.infer<typeof nativeFileIdentitySchema>;

/** Precise original-root availability; neither a protocol nor storage-integrity failure. */
export class NativeRootAcquisitionUnavailable extends Error {
  readonly code = "NATIVE_ROOT_ACQUISITION_UNAVAILABLE" as const;
  readonly reason: "missing" | "identity-changed";
  constructor(reason: "missing" | "identity-changed") {
    super(`native_root_${reason}`);
    this.reason = reason;
    this.name = "NativeRootAcquisitionUnavailable";
  }
}
