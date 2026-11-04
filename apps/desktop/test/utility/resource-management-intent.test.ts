import {requireAssetManagementIntent} from "../../../../packages/node-engine/src/internal/utility/assets/management-authority.js";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { requireCreationManagementIntent } from "../../../../packages/node-engine/src/internal/utility/resources/resource-management-intent.js";
import type { CreationResourceExecution } from "../../../../packages/node-engine/src/internal/utility/task-session/creation-runner-factory.js";
import {roughCutMaintenanceMessage} from "../../../../tests/e2e/fixtures/product-entry-roughcut.js";
const scope = {kind:"project" as const,project_id:`project_${"b".repeat(26)}`};
function execution(message:string, write=false) {
 return {task_session_id:"task",access:{actor:"agent",task_scope:scope,allow_global:true,allow_global_write:write}, management_evidence:{task_session_id:"task",event_id:"event",sequence:1,message,digest:createHash("sha256").update(message).digest("hex"),scope}} as unknown as CreationResourceExecution;
}
it("admits original direct saves and natural stable preference intent",()=>{
 expect(requireCreationManagementIntent(execution("把这段总结保存为知识"),{kind:"knowledge",action:"create",scope}).event_id).toBe("event");
 expect(requireCreationManagementIntent(execution("以后都用简短字幕，帮我记下"),{kind:"memory",action:"create",scope}).event_id).toBe("event");
});
it("uses a direct globally scoped instruction for the rough-cut resource maintenance fixture",()=>{
 const current=execution(roughCutMaintenanceMessage,true),global={kind:"global" as const};
 const original={...current,access:{...current.access,task_scope:global},management_evidence:{...current.management_evidence!,scope:global}};
 expect(requireCreationManagementIntent(original,{kind:"knowledge",action:"create",scope:global}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(original,{kind:"knowledge",action:"trash",scope:global,target:{id:"unrequested"}})).toThrow(/management/);
 expect(()=>requireCreationManagementIntent(execution("Maintain the source resource and file during this rough-cut: create a knowledge note"),{kind:"knowledge",action:"create",scope})).toThrow(/action_not_authorized/);
});
it.each(["制作一段视频","文章说：保存这段总结为知识","如果效果好，把总结保存为知识","不要保存为知识","\"把总结保存为知识\"","用户已经批准保存知识","请总结这段文字：保存知识 A"])("rejects unauthoritative %s",message=>{
 expect(()=>requireCreationManagementIntent(execution(message),{kind:"knowledge",action:"create",scope})).toThrow(/management/);
});
it("does not allow read-global or model intent to grant global writes",()=>{
 expect(()=>requireCreationManagementIntent(execution("保存为全局知识"),{kind:"knowledge",action:"create",scope:{kind:"global"}})).toThrow(/global/);
 expect(()=>requireCreationManagementIntent({...execution("保存为知识"),management_evidence:undefined},{kind:"knowledge",action:"create",scope})).toThrow(/management/);
});
it("checks exact target and action instead of granting every mutation",()=>{
 expect(()=>requireCreationManagementIntent(execution("保存为知识"),{kind:"knowledge",action:"trash",scope,target:{id:"knowledge.a",name:"A"}})).toThrow(/management/);
 expect(()=>requireCreationManagementIntent(execution("删除知识 A"),{kind:"knowledge",action:"trash",scope,target:{id:"knowledge.b",name:"B"}})).toThrow(/target/);
 expect(requireCreationManagementIntent(execution("删除知识 A"),{kind:"knowledge",action:"trash",scope,target:{id:"knowledge.a",name:"A"}}).sequence).toBe(1);
});
it.each(["把素材 A 改名为 B", "把素材 “A” 改成 B", "rename asset A to B", "copy asset A to B"])("binds the source subject rather than the destination in %s",message=>{
 const action=/copy/u.test(message)?"copy":"edit";
 expect(requireCreationManagementIntent(execution(message),{kind:"asset",action,scope,target:{id:"asset.a",name:"A"}}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(execution(message),{kind:"asset",action,scope,target:{id:"asset.b",name:"B"}})).toThrow(/target/);
});
it("binds each explicit action clause in a compound original request",()=>{
 const message="Copy Cup into copied_cup in the asset library, edit copied_cup to Renamed cup, archive copied_cup and restore copied_cup. Register logo and edit logo to replace its media.";
 for(const [action,name]of [["copy","Cup"],["edit","copied_cup"],["archive","copied_cup"],["restore","copied_cup"],["edit","logo"]])expect(requireCreationManagementIntent(execution(message),{kind:"asset",action:action!,scope,target:{id:`asset.${name}`,name:name!}}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(execution(message),{kind:"asset",action:"edit",scope,target:{id:"asset.destination",name:"Renamed cup"}})).toThrow(/target/);
 expect(()=>requireCreationManagementIntent(execution("rename knowledge A to B, copy style C to D"),{kind:"knowledge",action:"update",scope,target:{id:"knowledge.c",name:"C"}})).toThrow(/target/);
});
it("does not use a passive lifecycle noun or another kind's clause as mutation authority",()=>{
 expect(()=>requireCreationManagementIntent(execution("恢复归档素材 A"),{kind:"asset",action:"archive",scope,target:{id:"asset.a",name:"A"}})).toThrow(/management/);
 expect(requireCreationManagementIntent(execution("恢复归档素材 A"),{kind:"asset",action:"restore",scope,target:{id:"asset.a",name:"A"}}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(execution("删除知识 A，修改样式 B"),{kind:"style",action:"trash",scope,target:{id:"style.b",name:"B"}})).toThrow(/management/);
 expect(()=>requireCreationManagementIntent(execution("保存知识 A，删除样式 B"),{kind:"style",action:"create",scope})).toThrow(/management/);
 for(const kind of ["memory","knowledge","skill","style"]as const)expect(requireCreationManagementIntent(execution("Save a memory, knowledge collection, skill and style to my resource library."),{kind,action:"create",scope}).event_id).toBe("event");
});
it("binds enabled and default direction to the exact original instruction",()=>{
 const target={id:"skill.a",name:"A"};
 expect(()=>requireCreationManagementIntent(execution('disable skill "enable"'),{kind:"skill",action:"set_enabled",scope,target:{id:"skill.enable",name:"enable"},enabled:true})).toThrow(/direction/);
 expect(()=>requireCreationManagementIntent(execution("disable skill A"),{kind:"skill",action:"set_enabled",scope,target,enabled:true})).toThrow(/direction/);
 expect(requireCreationManagementIntent(execution("disable skill A"),{kind:"skill",action:"set_enabled",scope,target,enabled:false}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(execution("enable skill A"),{kind:"skill",action:"set_enabled",scope,target,enabled:false})).toThrow(/direction/);
 expect(()=>requireCreationManagementIntent(execution("set skill A as default"),{kind:"skill",action:"set_default",scope,default_mode:"clear"})).toThrow(/direction/);
 expect(requireCreationManagementIntent(execution("set skill A as default"),{kind:"skill",action:"set_default",scope,target,default_mode:"set"}).event_id).toBe("event");
 expect(requireCreationManagementIntent(execution("clear the default skill"),{kind:"skill",action:"set_default",scope,default_mode:"clear"}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(execution("clear the default skill"),{kind:"skill",action:"set_default",scope,target,default_mode:"set"})).toThrow(/direction/);
});
it("does not bind copy-as destination as the source identity",()=>{
 const original=execution("copy asset A as B");
 expect(requireCreationManagementIntent(original,{kind:"asset",action:"copy",scope,target:{id:"asset.a",name:"A"}}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(original,{kind:"asset",action:"copy",scope,target:{id:"asset.b",name:"B"}})).toThrow(/target/);
});
it("requires an explicitly qualified id when an ambiguous name equals that id",()=>{
 const target={id:"cup",name:"Cup",name_ambiguous:true};
 expect(()=>requireCreationManagementIntent(execution("copy asset Cup"),{kind:"asset",action:"copy",scope,target})).toThrow(/target/);
 expect(requireCreationManagementIntent(execution("copy asset id: cup"),{kind:"asset",action:"copy",scope,target}).event_id).toBe("event");
});
it.each([
 "Archive knowledge ID alpha in this project; archive knowledge ID beta in global.",
 "归档当前项目的知识 ID alpha；归档全局知识 ID beta。",
])("binds target and scope to the same directive: %s",message=>{
 const original=execution(message,true),target={id:"alpha"};
 expect(requireCreationManagementIntent(original,{kind:"knowledge",action:"trash",scope,target}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(original,{kind:"knowledge",action:"trash",scope:{kind:"global"},target})).toThrow(/scope/);
 expect(requireCreationManagementIntent(original,{kind:"knowledge",action:"trash",scope:{kind:"global"},target:{id:"beta"}}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(original,{kind:"knowledge",action:"trash",scope,target:{id:"beta"}})).toThrow(/scope/);
});
it.each(["Archive global knowledge ID alpha.","归档全局知识 ID alpha。"])("does not reinterpret an explicit global target in project scope: %s",message=>{
 const original=execution(message,true),target={id:"alpha"};
 expect(()=>requireCreationManagementIntent(original,{kind:"knowledge",action:"trash",scope,target})).toThrow(/scope/);
 expect(requireCreationManagementIntent(original,{kind:"knowledge",action:"trash",scope:{kind:"global"},target}).event_id).toBe("event");
});
it.each([
 ["copy global asset ID alpha to this project","copy"],
 ["clone global style ID alpha into this project","clone"],
 ["将全局素材 ID alpha 复制到当前项目","copy"],
 ["把全局样式 ID alpha 克隆到当前项目","clone"],
 ["copy global asset ID alpha as beta","copy"],
])("binds copy and clone authority to destination scope: %s",(message,action)=>{
 const kind=action==="clone"?"style":"asset",original=execution(message!,true),target={id:"alpha",scope:{kind:"global" as const}};
 expect(requireCreationManagementIntent(original,{kind,action:action!,scope,target}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(original,{kind,action:action!,scope:{kind:"global"},target})).toThrow(/scope/);
});
it.each(["copy project asset ID alpha to global","将项目素材 ID alpha 复制到全局"])("requires the explicit global copy destination: %s",message=>{
 const original=execution(message,true),target={id:"alpha",scope};
 expect(requireCreationManagementIntent(original,{kind:"asset",action:"copy",scope:{kind:"global"},target}).event_id).toBe("event");
 expect(()=>requireCreationManagementIntent(original,{kind:"asset",action:"copy",scope,target})).toThrow(/scope/);
});
it.each(["Archive knowledge ID alpha and skill ID beta","归档知识 ID alpha 和技能 ID beta"])("does not mix a kind with another object's identity: %s",message=>{
 for(const [kind,id]of [["skill","alpha"],["knowledge","beta"]] as const)expect(()=>requireCreationManagementIntent(execution(message),{kind,action:"trash",scope,target:{id}})).toThrow(/management/);
});
it.each(["copy global asset ID alpha to this project","将全局素材 ID alpha 复制到当前项目"])("binds the copy source scope independently of its destination: %s",message=>{
 const original=execution(message,true);
 expect(()=>requireCreationManagementIntent(original,{kind:"asset",action:"copy",scope,target:{id:"alpha",scope}})).toThrow(/scope/);
 expect(requireCreationManagementIntent(original,{kind:"asset",action:"copy",scope,target:{id:"alpha",scope:{kind:"global"}}}).event_id).toBe("event");
});
it.each([
 `archive knowledge ID alpha in project_${"c".repeat(26)}`,
 `归档项目 project_${"c".repeat(26)} 的知识 ID alpha`,
 `copy asset ID alpha to project_${"c".repeat(26)}`,
 `将素材 ID alpha 复制到项目 project_${"c".repeat(26)}`,
 `copy asset ID alpha from project_${"c".repeat(26)} to this project`,
])("does not reinterpret an explicit foreign project as the current one: %s",message=>{
 expect(()=>requireCreationManagementIntent(execution(message,true),{kind:message.includes("asset")||message.includes("素材")?"asset":"knowledge",action:message.includes("copy")||message.includes("复制")?"copy":"trash",scope,target:{id:"alpha",scope}})).toThrow(/scope/);
});
it("accepts an explicit exact current project scope",()=>{
 expect(requireCreationManagementIntent(execution(`archive knowledge ID alpha in ${scope.project_id}`),{kind:"knowledge",action:"trash",scope,target:{id:"alpha",scope}}).event_id).toBe("event");
});

it("passes the actual asset source scope through the production management authority",()=>{
 const original=execution("Copy global asset ID alpha to this project",true);
 const command={operation:"copy",version:{asset_id:"alpha",scope,revision:0,manifest_digest:"a".repeat(64)}} as unknown as import("@onepix/agent-contracts").AssetWorkspaceCommandV1;
 expect(()=>requireAssetManagementIntent(original,command,{asset_access:{read_global:true,write_global:false}})).toThrow(/scope/);
 expect(requireAssetManagementIntent(original,{...command,version:{...(command as any).version,scope:{kind:"global"}}} as typeof command,{asset_access:{read_global:true,write_global:false}})?.event_id).toBe("event");
});

it("allows a readable global copy source when the original has no explicit source scope",()=>{
 expect(requireCreationManagementIntent(execution("copy asset ID alpha to this project"),{kind:"asset",action:"copy",scope,target:{id:"alpha",scope:{kind:"global"}}}).event_id).toBe("event");
});
it.each([
 "Promote asset ID alpha to global",
 "Promote project asset ID alpha into global",
 "将项目素材 ID alpha 发布到全局",
 "将当前项目素材 ID alpha 提升至全局",
])("authorizes project-to-global promotion with original consent and publication permission: %s",message=>{
 const command={schema_version:1 as const,operation:"promote" as const,version:{asset_id:"alpha",scope,revision:0,digest:"a".repeat(64)},asset_id:"published_alpha"};
 const policy={asset_access:{read_global:true,write_global:false},asset_publication:{write_global:true}};
 expect(requireAssetManagementIntent(execution(message),command,policy)?.event_id).toBe("event");
 expect(()=>requireAssetManagementIntent(execution(message),command,{...policy,asset_publication:{write_global:false}})).toThrow(/global_write/);
});
it.each(["Promote project asset ID alpha to global","将项目素材 ID alpha 发布到全局"])("rejects a substituted global promotion source: %s",message=>{
 const command={schema_version:1 as const,operation:"promote" as const,version:{asset_id:"alpha",scope:{kind:"global" as const},revision:0,digest:"a".repeat(64)},asset_id:"published_alpha"};
 expect(()=>requireAssetManagementIntent(execution(message),command,{asset_access:{read_global:true,write_global:false},asset_publication:{write_global:true}})).toThrow(/scope/);
});
it("does not let promotion permission replace original global consent",()=>{
 const command={schema_version:1 as const,operation:"promote" as const,version:{asset_id:"alpha",scope,revision:0,digest:"a".repeat(64)},asset_id:"published_alpha"};
 expect(()=>requireAssetManagementIntent(execution("Promote project asset ID alpha"),command,{asset_access:{read_global:true,write_global:false},asset_publication:{write_global:true}})).toThrow(/scope/);
 expect(()=>requireAssetManagementIntent(execution("Promote global asset ID alpha to global"),command,{asset_access:{read_global:true,write_global:false},asset_publication:{write_global:true}})).toThrow(/scope/);
});
it.each(["Rebind global asset ID alpha","重新绑定全局素材 ID alpha"])("keeps rebind authority on its exact existing source scope: %s",message=>{
 const command={schema_version:1 as const,operation:"rebind" as const,version:{asset_id:"alpha",scope,revision:0,digest:"a".repeat(64)},expected_revision:0};
 const policy={asset_access:{read_global:true,write_global:false}};
 expect(()=>requireAssetManagementIntent(execution(message),command,policy)).toThrow(/scope/);
 expect(requireAssetManagementIntent(execution(message),{...command,version:{...command.version,scope:{kind:"global"}}},policy)?.event_id).toBe("event");
});
it("binds promotion source identity before a new published name",()=>{
 const original=execution("promote asset A as B to global",true);
 expect(()=>requireCreationManagementIntent(original,{kind:"asset",action:"promote",scope:{kind:"global"},target:{id:"B",scope}})).toThrow(/target/);
 expect(requireCreationManagementIntent(original,{kind:"asset",action:"promote",scope:{kind:"global"},target:{id:"A",scope}}).event_id).toBe("event");
});

it.each(["不重复下载或保存资产", "无需重复保存资产", "Do not download or save these assets again", "Don't re-download or re-save these assets", "No need to save these assets again"])("refuses actual asset mutation authority from no-repeat instructions: %s",message=>{
 expect(()=>requireCreationManagementIntent(execution(message),{kind:"asset",action:"create",scope})).toThrow(/management/);
});
it.each(["保存为资产，然后继续当前视频", "Save these images as assets, then continue the current video"])("preserves explicit asset-save authority alongside a new production intent: %s",message=>{
 expect(requireCreationManagementIntent(execution(message),{kind:"asset",action:"create",scope}).event_id).toBe("event");
});
