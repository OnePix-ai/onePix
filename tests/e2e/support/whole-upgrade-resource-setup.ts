import {settingsResourceActionSchema,type SettingsResourceAction} from "@onepix/contracts";
import {resourceCommitReceiptSchema,type ResourceRevisionRef} from "@onepix/domain";
import {resourceMutationOutcomeSchema} from "../../../packages/library-management/src/index.js";
import {source} from "../../../packages/resources/test/style-profile-fixture.js";
export const automaticKinds=["style","knowledge","memory","skill"] as const;
export type AutomaticKind=typeof automaticKinds[number];
export const automaticMarker=(kind:AutomaticKind)=>`Fresh permitted ${kind} source: preserve the library opening year 1998.`;
export const automaticId=(kind:AutomaticKind)=>`entry.automatic.${kind}`;
/** User settings actions use the genuine public owner. No task/resource record or pin is seeded. */
export function saveAutomaticSource(kind:AutomaticKind):SettingsResourceAction{
 const id=automaticId(kind),marker=automaticMarker(kind),fields={name:`Fresh automatic ${kind}`,summary:marker,applicability:{stages:[],tags:[],languages:[],condition:""}},common={id,expected_revision:null,fields};
 const action=kind==="style"?{kind:"save_style",...common,body:{...source().body,description:marker}}:kind==="knowledge"?{kind:"save_collection",...common,description:marker}:kind==="memory"?{kind:"save_memory",...common,preference_key:"fresh.source",content:marker}:{kind:"save_skill",...common,body:{schema_version:1,manifest:{schema_version:2,id,version:"1.0.0",description:marker,capabilities:["text"],dependencies:{commands:[],skills:[]},permissions:{browser:false,scripts:false,credential_slots:[],network_hosts:[],workspace_prefixes:[]},execution:{worker_role:"editor",max_turns:2,max_retries:0,completion_artifact_kinds:["text"]}},markdown:`---\nname: ${id}\ndescription: ${JSON.stringify(marker)}\n---\n${marker}`,files:[],resource_dependencies:[],examples:[{id:"facts",execution:{kind:"text"},input:"The library opened in 1998. Shorten this without changing its date.",criteria:[{id:"preserve",instruction:"Output retains library and the exact opening year 1998."}]}]}};
 return settingsResourceActionSchema.parse(action);
}
export function publishedSetupReceipt(raw:unknown,kind:AutomaticKind):{ref:ResourceRevisionRef;state_revision:number;receipt:ReturnType<typeof resourceCommitReceiptSchema.parse>}{
 const outcome=resourceMutationOutcomeSchema.parse(raw);if(outcome.settlement==="pending"||outcome.settlement==="superseded")throw Error("Original owner setup is not settled");
 const receipt=resourceCommitReceiptSchema.parse(outcome.completion_receipt??outcome.receipt),ref=receipt.resource_ref;
 if(!ref||ref.id!==automaticId(kind)||ref.kind!==kind||ref.scope.kind!=="global"||receipt.state_revision===undefined)throw Error("Original owner setup receipt differs");
 return {ref,state_revision:receipt.state_revision,receipt};
}
