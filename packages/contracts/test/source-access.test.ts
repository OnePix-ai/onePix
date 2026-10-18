import {expect,it} from "vitest";
import {workspaceGrantUpdateSchema,workspaceGrantViewSchema} from "../src/workspace-ui.js";
it("separately carries host-issued source-read revocation without revoking retained work",()=>{
 const update={task_session_id:`task_session_${"a".repeat(26)}`,expected_revision:2,writable_prefixes:[],revoked:false,source_read_revoked:true};
 expect(workspaceGrantUpdateSchema.safeParse(update).success).toBe(true);
 expect(workspaceGrantViewSchema.safeParse({schema_version:1,root_id:"root_global",task_id:"task_source",output_prefix:"onepix-output/task_source",writable_prefixes:[],revoked:false,source_read_revoked:true,revision:3}).success).toBe(true);
});
it("carries bounded per-path read and write overrides through the typed user grant update",()=>{
 const path_permissions=[{schema_version:1,path:"素材",read:false},{schema_version:1,path:"素材/说明.txt",write:true}];
 const update={task_session_id:"task_session_01k00000000000000000000000",expected_revision:2,writable_prefixes:[],revoked:false,path_permissions};
 expect(workspaceGrantUpdateSchema.parse(update)).toMatchObject({path_permissions});
 expect(workspaceGrantViewSchema.parse({schema_version:1,root_id:"root_global",task_id:"task_source",output_prefix:"onepix-output/task_source",writable_prefixes:[],revoked:false,revision:3,path_permissions})).toMatchObject({path_permissions});
 expect(workspaceGrantUpdateSchema.safeParse({...update,path_permissions:[{schema_version:1,path:"../escape",read:true}]}).success).toBe(false);
 expect(workspaceGrantUpdateSchema.safeParse({...update,path_permissions:[...path_permissions,path_permissions[0]]}).success).toBe(false);
});
