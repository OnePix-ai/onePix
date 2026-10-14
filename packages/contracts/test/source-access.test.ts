import {expect,it} from "vitest";
import {workspaceGrantUpdateSchema,workspaceGrantViewSchema} from "../src/workspace-ui.js";
it("separately carries host-issued source-read revocation without revoking retained work",()=>{
 const update={task_session_id:`task_session_${"a".repeat(26)}`,expected_revision:2,writable_prefixes:[],revoked:false,source_read_revoked:true};
 expect(workspaceGrantUpdateSchema.safeParse(update).success).toBe(true);
 expect(workspaceGrantViewSchema.safeParse({schema_version:1,root_id:"root_global",task_id:"task_source",output_prefix:"onepix-output/task_source",writable_prefixes:[],revoked:false,source_read_revoked:true,revision:3}).success).toBe(true);
});
