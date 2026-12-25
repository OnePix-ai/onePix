import { expect, test } from "vitest";
import { taskAgentCompositionSchema } from "../src/index.js";
const ref = {kind:"knowledge", id:"brief", scope:{kind:"global"}, revision:1, digest:"a".repeat(64)};
const current = {schema_version:2, source_selections:{knowledge:[ref], skills:[]}};
test("accepts exact current guidance and rejects wrong kinds, duplicates and authority",()=>{
 expect(taskAgentCompositionSchema.safeParse(current).success).toBe(true);
 for(const knowledge of [[ref,ref],[{...ref,kind:"skill"}],[{...ref,scope:{kind:"project",project_id:"other"}}],[{...ref,actor:"user"}]]) expect(taskAgentCompositionSchema.safeParse({...current,source_selections:{knowledge,skills:[]}}).success).toBe(false);
 expect(taskAgentCompositionSchema.safeParse({...current,actor:"user"}).success).toBe(false);
});
test("preserves old unresolved selections losslessly without treating names as refs",()=>{
 const old={context_documents:[{document_id:"brief",display_label:"brief.md"}],selected_skills:[]};
 expect(taskAgentCompositionSchema.parse(old)).toEqual(old);
 expect(taskAgentCompositionSchema.safeParse({...current,source_selections:{knowledge:old.context_documents,skills:[]}}).success).toBe(false);
});

test("session permissions survive UI / CLI composition updates without introducing an unrestricted default", () => {
 const data = {...current,schema_version:3};
 for (const permission_mode of ["read-only", "workspace-write", "auto", "full-access"]) {
   expect(taskAgentCompositionSchema.parse({...data,permission_mode})).toEqual({...data,permission_mode});
 }
 expect(taskAgentCompositionSchema.parse(data)).toEqual(data);
 expect(taskAgentCompositionSchema.safeParse({...data,permission_mode:"anything"}).success).toBe(false);
});
