import type { ResourceAttachmentRef, ResourceIdentity } from "@onepix/domain";
import type { ResourceAccessContext, ResourceResult } from "./contracts.js";
export interface ResourceAttachmentSource {
  readonly media_type: string;
  readonly bytes: Uint8Array;
}
export interface ResourceAttachmentRange {
  readonly bytes: Uint8Array;
  readonly offset: number;
  readonly total_bytes: number;
  readonly next_offset?: number;
}
/** Trusted owner byte access; model-facing text/preview tools use bounded adapters. */
export interface ResourceAttachmentStore {
  put(context: ResourceAccessContext, owner: ResourceIdentity, source: ResourceAttachmentSource): Promise<ResourceResult<ResourceAttachmentRef>>;
  readRange(context: ResourceAccessContext, ref: ResourceAttachmentRef, range: {
    readonly offset: number;
    readonly limit: number;
  }): Promise<ResourceResult<ResourceAttachmentRange | undefined>>;
}
