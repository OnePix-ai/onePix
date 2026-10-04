import {
  skillBundleSourceV2Schema,
  type SkillBundleSourceV2,
} from "./bundle.js";
import {
  skillManifestSchema,
  type SkillManifestV1,
} from "./manifest.js";

function buildDeterministicV1Projection(
  manifest: SkillManifestV1,
  instructions: string,
): SkillBundleSourceV2 {
  return {
    files: [{
      content: instructions,
      encoding: "utf8",
      media_type: "text/markdown",
      path: "SKILL.md",
    }],
    manifest: {
      capabilities: [manifest.id],
      dependencies: {
        commands: manifest.execution.allowed_commands,
        skills: [],
      },
      description: manifest.instructions.slice(0, 256),
      execution: {
        completion_artifact_kinds: manifest.execution.completion_artifact_kinds,
        max_retries: manifest.execution.max_retries,
        max_turns: manifest.execution.max_turns,
        worker_role: manifest.execution.worker_role,
      },
      id: manifest.id,
      permissions: {
        browser: false,
        credential_slots: [],
        network_hosts: [],
        scripts: false,
        workspace_prefixes: [],
      },
      schema_version: 2,
      version: manifest.version,
    },
    schema_version: 2,
  };
}

export function projectSkillManifestV1(rawManifest: SkillManifestV1): SkillBundleSourceV2 {
  const manifest = skillManifestSchema.parse(rawManifest);
  const instructions = `---\nname: ${manifest.id}\ndescription: ${JSON.stringify(manifest.instructions.slice(0, 256))}\n---\n${manifest.instructions}\n`;
  const projection = buildDeterministicV1Projection(manifest, instructions);
  return skillBundleSourceV2Schema.parse({
    ...projection,
    files: [
      ...projection.files,
      {
        content: `${JSON.stringify(manifest)}\n`,
        encoding: "utf8",
        media_type: "application/json",
        path: "references/manifest-v1.json",
      },
    ],
  });
}
