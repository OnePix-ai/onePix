import type { SkillManifestV1 } from "@onepix/skills";

export interface CompileAgentSkillsInput {
  readonly acceptReviewedOutput?: true;
  readonly mode: "check" | "write";
  readonly repositoryRoot: string;
}

export interface CompiledAgentSkills {
  readonly manifests: readonly SkillManifestV1[];
}

export function compileAgentSkills(
  input: CompileAgentSkillsInput,
): Promise<CompiledAgentSkills>;

export function scanExecutableSyntax(value: unknown): readonly string[];
