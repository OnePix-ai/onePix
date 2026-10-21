import {expect,it} from "vitest";
import {resolve} from "node:path";
import {loadPackagedResourceExamples} from "@onepix/resources/node";
import {loadCompiledAgentSkills} from "../../src/utility/agent/compiled-skills.js";
it("ships exact resource examples for every compiled method including reusable assets and drama",async()=>{
 const root=resolve("resources"),[examples,skills]=await Promise.all([loadPackagedResourceExamples(root),loadCompiledAgentSkills(root)]);expect(Object.keys(examples.body.skills).sort()).toEqual(skills.bundles.map(bundle=>bundle.manifest.id).sort());for(const id of ["asset-preparation","short-drama"]){const rows=examples.body.skills[id];expect(rows).toBeDefined();expect(rows![0]!.criteria.length).toBeGreaterThan(0);}
});
