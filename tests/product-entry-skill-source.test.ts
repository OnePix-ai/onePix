import {createHash} from "node:crypto";
import {it,expect} from "vitest";
import {compileSkillBundleV2} from "../packages/skills/src/index.js";
import {skillResourceBodySchema} from "../packages/library-management/src/index.js";
import {resourceLifecycle} from "./e2e/fixtures/product-entry-lifecycle.js";
it("compiles the actual prospective lifecycle Skill source under the unchanged manifest identity guard",async()=>{
 const lifecycle=resourceLifecycle("skill","lifecycle");
 const decision=lifecycle.decide({conversation:[],available_tools:[{tool:{id:"resources.skill.mutate",version:"1.0.0"}}],evidence:{observations:[]}}) as {input:{body:unknown}};
 const body=skillResourceBodySchema.parse(decision.input.body);
 const source={schema_version:2,manifest:body.manifest,files:[{path:"SKILL.md",encoding:"utf8",media_type:"text/markdown",content:body.markdown}]};
 const digest={digest:async(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex")};
 await expect(compileSkillBundleV2(source,digest)).resolves.toMatchObject({manifest:body.manifest});
 await expect(compileSkillBundleV2({...source,files:[{...source.files[0],content:body.markdown.replace(body.manifest.description,"Foreign description")}]},digest)).rejects.toThrow(/identity/);
});
