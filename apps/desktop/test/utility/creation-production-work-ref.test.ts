import{createHash}from'node:crypto';
import{expect,it,vi}from'vitest';
import{canonicalCreationValue}from'@onepix/application';
import{creationFixture}from'../../../../packages/application/test/creation-fixture.js';
import{productionAuthoringFixture}from'../../../../packages/application/test/production-authoring-fixture.js';
import{DesktopCreationLiveStage}from'../../../../packages/node-engine/src/internal/utility/task-session/creation-live-stage.js';
it.each(['id','revision','digest','exact'] as const)('checks the complete production work reference before admission or child initialization: %s',async defect=>{
 const document=creationFixture();document.continuity={schema_version:1,requirements:[],visual_pins:[],voice_pins:[]};
 const original={id:document.id,revision:document.revision,digest:createHash('sha256').update(canonicalCreationValue(document)).digest('hex')},input=productionAuthoringFixture();input.work={...original};
 if(defect==='id')input.work.id='another-work';if(defect==='revision')input.work.revision++;if(defect==='digest')input.work.digest='a'.repeat(64);
 const before=canonicalCreationValue(input);
 const admitted=vi.fn(async()=>{throw Error('admission-boundary');}),entry={admissions:{get:admitted}},stage=new DesktopCreationLiveStage(entry as never,{} as never,undefined,async()=>({authoring_recipes:[{bundle:input.template}]} as never));
 vi.spyOn(stage,'authorization').mockResolvedValue({original:{},grant:{grant_digest:'b'.repeat(64)}} as never);
 const current={document,session:{task_session_id:`task_session_${'a'.repeat(26)}`},operations:[]},command={tool:{id:'pipeline.execute',version:'1.0.0'},input:{kind:'short-drama',input}},binding={operation_id:'check-work',action:{timestamp:'2026-11-04T00:00:00Z'}};
 if(defect==='exact'){await expect(stage.prepare(command as never,current as never,binding as never)).rejects.toThrow('admission-boundary');expect(admitted).toHaveBeenCalledOnce();}
 else{await expect(stage.prepare(command as never,current as never,binding as never)).rejects.toMatchObject({name:'CreationExecutionInputFailure',validation:{issues:[{code:'custom',path:['input','work']}]}});expect(admitted).not.toHaveBeenCalled();}
 expect(canonicalCreationValue(input)).toBe(before);
});
