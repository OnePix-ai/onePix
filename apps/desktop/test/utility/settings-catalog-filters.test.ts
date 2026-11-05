import {expect,it,vi} from "vitest";
import {executeSettingsResource} from "../../src/utility/resources/settings-service.js";
it.each(["skill","style","knowledge","memory"] as const)("forwards %s origin and date filters to the catalog before pagination",async resource_kind=>{
 const scope={kind:"global" as const},execute=vi.fn(async()=>({status:"ok",value:{schema_version:1,scope,query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:0,items:[]}}));
 const action={kind:"list" as const,resource_kind,query:"波西",lifecycle:"live" as const,origin:"agent" as const,updated_after:"2026-10-24T00:00:00Z"};
 expect(await executeSettingsResource({host:{toolkit:{operations:[{id:"resources.list",effect:"read",execute}]}} as any,memory:{} as any,context:{actor:"user",task_scope:scope,allow_global:true,operation_id:"resource_operation_filter",timestamp:"2026-10-31T00:00:00Z"},action,check:async()=>{}})).toMatchObject({kind:"list",page:{items:[]}});
 expect(execute).toHaveBeenCalledWith(expect.objectContaining({scope,kinds:[resource_kind],origin:"agent",updated_after:action.updated_after,query:"波西",limit:32}),expect.anything());
});
it("forwards knowledge classification and collection identity before catalog pagination", async () => {
 const scope={kind:"global" as const},collection={kind:"knowledge" as const,id:"knowledge.research",scope};
 const execute=vi.fn(async()=>({status:"ok",value:{schema_version:1,scope,query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:0,items:[]}}));
 await executeSettingsResource({host:{toolkit:{operations:[{id:"resources.list",effect:"read",execute}]}} as any,memory:{} as any,context:{actor:"user",task_scope:scope,allow_global:true,operation_id:"resource_operation_knowledge_filter",timestamp:"2026-11-05T00:00:00Z"},action:{kind:"list",resource_kind:"knowledge",query:"",lifecycle:"live",knowledge_subtype:"document",knowledge_collection:collection},check:async()=>{}});
 expect(execute).toHaveBeenCalledWith(expect.objectContaining({knowledge_subtype:"document",knowledge_collection:collection}),expect.anything());
});
