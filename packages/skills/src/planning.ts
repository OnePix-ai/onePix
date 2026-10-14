import type { CompiledSkillBundleV2 } from "./bundle.js";
import { parseSkillMarkdownV1 } from "./frontmatter.js";
import { skillManifestSchema, type SkillManifestV1 } from "./manifest.js";

/** Planning consumes the policy carried by the current verified package. */
export function createSkillPlanningMetadata(bundle: CompiledSkillBundleV2): SkillManifestV1 | undefined {
  const policy = bundle.manifest.planning;
  if (!policy) return undefined;
  const markdown = bundle.files.find(file => file.path === "SKILL.md");
  if (!markdown || markdown.encoding !== "utf8") throw new Error("Skill planning markdown is missing");
  return skillManifestSchema.parse({
    ...policy,
    id: bundle.manifest.id,
    version: bundle.manifest.version,
    schema_version: 1,
    instructions: parseSkillMarkdownV1(markdown.content).body.trimEnd(),
    execution: { ...bundle.manifest.execution, allowed_commands: bundle.manifest.dependencies.commands },
  });
}
