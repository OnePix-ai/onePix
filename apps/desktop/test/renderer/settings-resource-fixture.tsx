import { vi } from "vitest";
import { render } from "@testing-library/react";
import { useCallback, useState } from "react";
import { LocaleProvider } from "../../src/renderer/src/localization/LocaleProvider.js";
import { resourceDescriptor, taskResourceApi } from "../task-resource-fixtures.js";
import type { OnePixApi } from "../../src/preload/api.js";
import type { ResourceDescriptor, ResourceRevisionRef } from "@onepix/domain";
import type { SettingsResourceValue } from "@onepix/contracts";

export function knowledgeDocumentRead(descriptor: ResourceDescriptor, collection: ResourceRevisionRef): Extract<SettingsResourceValue, { kind: "read" }> {
 const file = { schema_version: 1, id: `resource_file_${"a".repeat(64)}`, owner: { kind: "knowledge", scope: descriptor.ref.scope, id: descriptor.ref.id }, digest: "a".repeat(64), manifest_digest: "a".repeat(64), media_type: "text/plain", byte_length: 6 };
 const body = { schema_version: 1, subtype: "document", collection, source: { origin: { kind: "url", url: "https://example.org/research" }, snapshot: file, captured_at: descriptor.updated_at, attribution: "", usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "text", title: "正文", format: "text", content: file }] };
 const state = { ref: descriptor.ref, state_revision: descriptor.state_revision, status: descriptor.status };
 const text = JSON.stringify(body);
 return { kind: "read", page: { format: "json", ref: descriptor.ref, metadata: descriptor, recorded_state: state, current_state: state, text, offset: 0, total_bytes: new TextEncoder().encode(text).length } };
}
export function settingsFixture() {
 const descriptor = resourceDescriptor("knowledge.first", "knowledge", "资料集合", 0);
 const body = { schema_version: 1, subtype: "collection", description: "原始集合说明" };
 const state = { ref: descriptor.ref, state_revision: descriptor.state_revision, status: descriptor.status };
 const records = [descriptor]; let fail = false;
 const settings = vi.fn<OnePixApi["taskResources"]["settings"]>(async ({ action }) => {
  if(action.kind === "list") { const items=action.knowledge_subtype==="document"?[]:records; return { kind:"settings",value:{kind:"list",page:{schema_version:1,scope:{kind:"global"},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:items.length,items}}}; }
  if(action.kind === "pending") return {kind:"settings",value:{kind:"pending",action:null,running:false}};
  if(action.kind === "get") return {kind:"settings",value:{kind:"get",descriptor: records.find(item => item.ref.id === action.identity.id) ?? null, body_summary:{subtype:"collection"}}};
  if(action.kind === "read") return {kind:"settings",value:{kind:"read",page:{format:"json",ref:action.page.ref,metadata:descriptor,recorded_state:state,current_state:state,text:JSON.stringify(body),offset:0,total_bytes:new TextEncoder().encode(JSON.stringify(body)).length}}};
  if(action.kind === "history") return {kind:"settings",value:{kind:"history",page:{schema_version:1,identity:action.identity,head_revision:0,offset:0,total_count:1,items:[descriptor.ref]}}};
  if(action.kind === "get_default") return {kind:"settings",value:{kind:"get_default",binding:null}};
  if(action.kind === "changes") return {kind:"settings",value:{kind:"changes",page:{schema_version:1,scope:{kind:"global"},system_inventory_digest:"b".repeat(64),after_revision:0,through_revision:0,catalog_revision:0,items:[]}}};
  if(fail) return {kind:"error",code:"revision_conflict"};
  return {kind:"settings",value:{kind:"mutation",outcome:{receipt:{schema_version:1,catalog_revision:1,operation_id:"resource_operation_fixture",action:"update",resource_ref:descriptor.ref,state_revision:3,command_digest:"c".repeat(64),default_bindings:[],committed_at:"2026-09-12T00:00:00Z",result:{saved:true,live:true,validation:"unverified",projection:"not_required",enabled:true}},settlement:"not_required"}}};
 });
 return { api: { ...taskResourceApi(records), settings }, settings, descriptor, body, records, setFailure:()=>{fail=true;} };
}
export function renderSettings(Page: React.ComponentType<any>, api: OnePixApi["taskResources"], projects: readonly unknown[] = []): ReturnType<typeof render> {
 function Host() {const [detail,setDetail] = useState<React.ReactNode>(); const publish=useCallback((value:React.ReactNode)=>setDetail(value),[]);return <><Page api={api} onDetailChange={publish} projects={projects} utilityReady/><aside>{detail}</aside></>;}
 return render(<LocaleProvider settings={{get:async()=>({ui_language:"zh-CN"}),update:async value=>value}} systemLanguages={["zh-CN"]}><Host/></LocaleProvider>);
}
export type { ResourceDescriptor };
