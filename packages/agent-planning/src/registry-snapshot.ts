import {
  agentContextV2Schema,
  type AgentContextV2,
  type AgentCapabilityCatalogV1,
  type AgentSkillMetadataV1,
  type AgentToolMetadataV1,
} from "@onepix/agent-contracts";
import type { ContractVersion } from "@onepix/domain";
import { sha256Utf8 } from "@onepix/retrieval";

import { canonicalSha256 } from "./canonical.js";

export interface RegistrySnapshotV1 {
  readonly capability_catalog: AgentCapabilityCatalogV1;
  readonly digest: string;
  readonly pipelines: readonly { readonly id: string; readonly version: ContractVersion }[];
  readonly skill_manifests: readonly AgentSkillMetadataV1[];
  readonly skills: readonly { readonly id: string; readonly version: ContractVersion }[];
  readonly tools: readonly AgentToolMetadataV1[];
}

export async function validateRegistrySnapshot(
  rawContext: AgentContextV2,
): Promise<RegistrySnapshotV1> {
  const context = agentContextV2Schema.parse(rawContext);
  const skillSetDigest = await canonicalSha256(context.skill_manifests);
  if (skillSetDigest !== context.skill_set_digest) {
    throw new Error("Skill set digest does not match the current context");
  }
  const registryInput = {
    capability_catalog: context.capability_catalog,
    pipelines: context.available_pipelines,
    skills: context.available_skills,
    tools: context.available_tools,
  };
  const registryDigest = await canonicalSha256(registryInput);
  if (registryDigest !== context.registry_digest) {
    throw new Error("Registry digest does not match the current context");
  }
  for (const item of context.context_items) {
    if (await sha256Utf8(item.content) !== item.content_digest) {
      throw new Error("Context item digest does not match its content");
    }
  }
  const { context_digest: placeholder, ...contextDigestInput } = context;
  void placeholder;
  if (await canonicalSha256(contextDigestInput) !== context.context_digest) {
    throw new Error("Context digest does not match the current context");
  }
  return Object.freeze({
    capability_catalog: context.capability_catalog,
    digest: registryDigest,
    pipelines: context.available_pipelines,
    skill_manifests: context.skill_manifests,
    skills: context.available_skills,
    tools: context.available_tools,
  });
}
