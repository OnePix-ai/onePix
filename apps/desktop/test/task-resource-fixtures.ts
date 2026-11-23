import type {OnePixApi} from "../src/preload/api.js";
import {describeResource} from "@onepix/library-management";
import type {ResourceDescriptor} from "@onepix/domain";
export function resourceDescriptor(id="brand-tone",kind:ResourceDescriptor["ref"]["kind"]="skill",name="Brand tone",revision=2):ResourceDescriptor{
 const ref={id,kind,scope:{kind:"global" as const},revision,digest:"a".repeat(64)};
 return describeResource({metadata:{schema_version:1,ref,name,summary:"Source guidance",origin:"user",dependencies:[],applicability:{stages:[],tags:[],languages:[],condition:""},created_at:"2026-09-12T00:00:00Z",updated_at:"2026-09-12T00:00:00Z"},state:{ref,state_revision:2,status:{lifecycle:"live",requested_enabled:true,effective_ref:ref,validation:{ref,state:"passed",issues:[]},projection:{ref,state:"not_required",issues:[]}}},defaults:[]},{actor:"user",task_scope:{kind:"global"},allow_global:true},{system_protected:false});
}
export function taskResourceApi(records:ResourceDescriptor[]=[]):OnePixApi["taskResources"]{
 return {
  async settings(){throw Error("Settings not used in task selection fixture");},
  async list({kind,target}){const items=records.filter(record=>record.ref.kind===kind);return {kind:"list",page:{schema_version:1,scope:target.kind==="workspace"&&target.project_id?{kind:"project",project_id:target.project_id}:{kind:"global"},query_digest:"a".repeat(64),system_inventory_digest:"b".repeat(64),catalog_revision:0,offset:0,total_count:items.length,items}};},
  async resolve({ref}){const descriptor=records.find(record=>JSON.stringify(record.ref)===JSON.stringify(ref));if(!descriptor)throw Error("unavailable");return {kind:"resolve",descriptor};},
  async read(){throw Error("Not used in fixture");},
  async importKnowledge(){return {kind:"import",descriptor:null};},
  async importSkill(){throw Error("Skill package import not used in task selection fixture");},
  async exportSkill(){throw Error("Skill package export not used in task selection fixture");},
 };
}
