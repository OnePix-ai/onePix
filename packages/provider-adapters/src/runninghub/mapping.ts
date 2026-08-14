import { createHash } from "node:crypto";

import type { SafeProviderProfileV4 } from "@onepix/model-ports";

import { canonicalProviderJson } from "../core/canonical-json.js";
import type { CompiledRunningHubWorkflowSource } from "../workflow/contracts.js";
import type { RunningHubWorkflowBundle } from "./schemas.js";

export function runningHubMappingDigest(bundle: RunningHubWorkflowBundle): string {
  return sha256(`onepix-runninghub-mapping-v1\0${canonicalProviderJson({
    descriptor: {
      adapter: bundle.descriptor.adapter,
      capabilities: bundle.descriptor.capabilities,
      model_id: bundle.descriptor.model_id,
      parameter_schema: bundle.descriptor.parameter_schema,
      provider_id: bundle.descriptor.provider_id,
      supports_cancel: bundle.descriptor.supports_cancel,
      workflow_id: bundle.descriptor.workflow_id,
    },
    inputs: bundle.inputs,
    kind: bundle.kind,
    outputs: bundle.outputs,
    provider_digest: bundle.provider_digest,
    remote_workflow_ref: bundle.remote_workflow_ref,
    source_sha256: bundle.source_sha256,
    source_workflow_digest: bundle.source_workflow_digest,
  })}`);
}

export function runningHubProviderDigest(profile: SafeProviderProfileV4): string {
  const { enabled, ...mappingProfile } = profile;
  void enabled;
  return sha256(
    `onepix-runninghub-provider-v2\0${canonicalProviderJson(mappingProfile)}`,
  );
}

export function runningHubSourceWorkflowDigest(source: CompiledRunningHubWorkflowSource): string {
  return sha256(`onepix-runninghub-workflow-v1\0${canonicalProviderJson({
    source_sha256: source.source_sha256,
    workflow_id: source.workflow_id,
  })}`);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
