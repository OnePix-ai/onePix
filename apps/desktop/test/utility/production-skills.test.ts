import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {expect,it} from "vitest";
import {loadCompiledAgentSkills} from "../../src/utility/agent/compiled-skills.js";
it.each(["asset-preparation","short-drama"])("registers the reviewed %s method with its true pipeline and no mandatory extra approval",async id=>{
 const loaded=await loadCompiledAgentSkills(resolve("resources")),bundle=loaded.bundles.find(row=>row.manifest.id===id);expect(bundle).toBeDefined();expect(bundle?.manifest.planning?.pipeline?.id).toBe(id);expect(bundle?.manifest.planning?.approval_policy).toBeUndefined();
 const source=await readFile(resolve("resources/skills",id,"SKILL.md"),"utf8");expect(source).toContain("execution_policy");expect(source).toContain("not-assessed");expect(source).toContain("exact");
});
it("script-to-video follows the original selected execution policy",async()=>{
 const loaded=await loadCompiledAgentSkills(resolve("resources"));expect(loaded.bundles.find(row=>row.manifest.id==="script-to-video")?.manifest.planning?.approval_policy).toBeUndefined();
});
