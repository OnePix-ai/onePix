import { resolve } from "node:path";
import type { SkillManifestV1 } from "@onepix/skills";
import { loadCompiledAgentSkills } from "../../packages/node-engine/src/internal/utility/agent/compiled-skills.js";

let currentInventory: ReturnType<typeof loadCompiledAgentSkills> | undefined;

/** Exercise the same verified native package inventory as the current product. */
export async function loadCurrentScriptToVideoSkill(): Promise<SkillManifestV1> {
  currentInventory ??= loadCompiledAgentSkills(resolve("resources"));
  const skill = (await currentInventory).manifests.find(item => item.id === "script-to-video");
  if (!skill) throw new Error("Current script-to-video skill is missing");
  return skill;
}
