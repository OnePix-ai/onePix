import { createHash } from "node:crypto";

import {
  providerConfigSnapshotBodySchema,
  providerConfigSnapshotSchema,
  type ProviderConfigSnapshot,
  type ProviderConfigSnapshotBody,
} from "@onepix/model-ports";

import { canonicalProviderJson } from "./canonical-json.js";

export function createProviderConfigSnapshot(
  value: ProviderConfigSnapshotBody,
): ProviderConfigSnapshot {
  const body = providerConfigSnapshotBodySchema.parse(value);
  const digest = createHash("sha256")
    .update(canonicalProviderJson(body), "utf8")
    .digest("hex");
  return Object.freeze(providerConfigSnapshotSchema.parse({
    ...body,
    snapshot_id: `provider_snapshot_${digest}`,
  })) as ProviderConfigSnapshot;
}
