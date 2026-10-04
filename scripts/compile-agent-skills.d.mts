import type { SkillManifestV1 } from "@onepix/skills";

export interface CompileAgentSkillsInput {
  readonly acceptReviewedOutput?: true;
  readonly mode: "check" | "write";
  readonly repositoryRoot: string;
}

export interface CompiledAgentSkills {
  readonly index: CompiledAgentSkillInventoryV2;
  readonly manifests: readonly SkillManifestV1[];
}

export interface CompiledAgentSkillInventoryEntryV2 {
  readonly bundle_digest: string;
  readonly id: string;
  readonly path: string;
  readonly source: "bundle-v2" | "manifest-v1";
  readonly version: string;
}

export interface CompiledAgentSkillInventoryV2 {
  readonly entries: readonly CompiledAgentSkillInventoryEntryV2[];
  readonly inventory_digest: string;
  readonly schema_version: 2;
}

export function compileAgentSkills(
  input: CompileAgentSkillsInput,
): Promise<CompiledAgentSkills>;

export function scanExecutableSyntax(value: unknown): readonly string[];
