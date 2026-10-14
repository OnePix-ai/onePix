import {templateBundleRefSchema,pipelineRequestSchema} from "@onepix/domain";
import {expect,it} from "vitest";
import {createBatchChildRequest,createStandardInput} from "@onepix/application";
import {assertCreationBatchChildRequest} from "../../src/utility/task-session/creation-batch-proof.js";
const selection={profile_id:"provider_profile_01j00000000000000000000000",provider_id:"fixture",model_id:"fixture"};
const template=templateBundleRefSchema.parse({id:"onepix.1080x1920.fixture",version:"1.0.0",digest:"f".repeat(64)});
const configuration={template,authoring:{schema_version:1 as const,narration:false,visual_kind:"image" as const},text_selection:selection,visual:selection};
const parent={kind:"batch",input:{schema_version:2,configuration,topics:["First","Second"],title_prefix:"Original"}};
const child=pipelineRequestSchema.parse({schema_version:1 as const,pipeline_id:"standard",pipeline_version:"1.0.0",input:createStandardInput(createBatchChildRequest(configuration,"Second","Original"),{defaultTemplate:template})});
it("derives the exact child from persisted topic index and pinned configuration",()=>{
 expect(()=>assertCreationBatchChildRequest(parent,1,child)).not.toThrow();
 expect(()=>assertCreationBatchChildRequest(parent,0,child)).toThrow("approved_batch_child_request_mismatch");
 expect(()=>assertCreationBatchChildRequest(parent,2,child)).toThrow("approved_batch_derivation_unproven");
 expect(()=>assertCreationBatchChildRequest(parent,1,{...child,input:{...child.input,text:"Forged topic"}})).toThrow("approved_batch_child_request_mismatch");
 const {template:_template,...old}=configuration;
 expect(()=>assertCreationBatchChildRequest({...parent,input:{...parent.input,configuration:old}},1,child)).toThrow("approved_batch_derivation_unproven");
});
