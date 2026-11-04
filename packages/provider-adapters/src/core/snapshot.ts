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
  return cloneAndFreezeValue(providerConfigSnapshotSchema.parse({
    ...body,
    snapshot_id: `provider_snapshot_${digest}`,
  })) as ProviderConfigSnapshot;
}

export function verifyProviderConfigSnapshot(value: unknown): ProviderConfigSnapshot {
  const snapshot = providerConfigSnapshotSchema.parse(value) as ProviderConfigSnapshot;
  const body = {
    agent_defaults: snapshot.agent_defaults,
    defaults: snapshot.defaults,
    profiles: snapshot.profiles,
    revision: snapshot.revision,
    schema_version: snapshot.schema_version,
  };
  const digest = createHash("sha256").update(canonicalProviderJson(body), "utf8").digest("hex");
  if (`provider_snapshot_${digest}` !== snapshot.snapshot_id) {
    throw new Error("Provider snapshot digest mismatch");
  }
  return cloneAndFreezeValue(snapshot);
}

function cloneAndFreezeValue<Value>(value: Value): Value {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return Object.freeze(value.map(cloneAndFreezeValue)) as Value;
  }
  return Object.freeze(Object.fromEntries(
    Object.entries(value).map(([key, nested]) => [key, cloneAndFreezeValue(nested)]),
  )) as Value;
}
