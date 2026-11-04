import {expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {CreationOperationService} from '@onepix/application';
import {videoGenerationRequestSchema,videoGenerationResultSchema,ProviderOperationError,type SafeProviderProfileV4} from '@onepix/model-ports';
import {canonicalProviderJson,createProviderConfigSnapshot,createWaveSpeedBindings,DefaultDirectMediaTaskBindingStore,ProviderConcurrencyRegistry,WaveSpeedAvatarAdapter,waveSpeedTemplate} from '@onepix/provider-adapters';
import type {ProviderMediaHttpRequest} from '@onepix/provider-adapters/node';
import {createProviderMediaHttpBoundary} from '@onepix/provider-adapters/node/utility-media-http-boundary';
import {FsTaskStore,FsTaskWorkspaceStore,FileTaskSessionStore,FileTaskMetadataInitializer,TaskResourceStore} from '@onepix/persistence';
import {pipelineRequestSchema} from '@onepix/domain';
import {createCreationProviderAccounting} from '../../src/utility/task-session/creation-provider-accounting.js';
import {readCreationWaveSpeedPrimaryOutcome} from '../../../../packages/node-engine/src/internal/utility/task-session/creation-provider-accounting.js';
import {DesktopCreationEntry} from '../../src/utility/task-session/creation-entry.js';
import {installCleanupNativeEvidence,runCleanupOwnerOperation} from '../../../../tests/support/configuration-cleanup-native-evidence.js';

const clock={now:()=>new Date('2026-11-05T01:00:00Z')};
const response=(body:unknown,status=200)=>({status,headers:{},body:new TextEncoder().encode(JSON.stringify(body))});
function wav(){
 const bytes=new Uint8Array(44+8*8000*2),view=new DataView(bytes.buffer);
 for(const [offset,text] of [[0,'RIFF'],[8,'WAVE'],[12,'fmt '],[36,'data']] as const)bytes.set(new TextEncoder().encode(text),offset);
 view.setUint32(4,bytes.length-8,true);view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,8000,true);view.setUint32(28,16000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);view.setUint32(40,bytes.length-44,true);return bytes;
}
async function fixture(root:string,mode:'refusal'|'local'|'transport'|'malformed200'='refusal',httpStatus=400,maxCalls?:number){
 const taskId='task_wavespeed_rejection_accounting',tasksRoot=join(root,'tasks'),tasks=new FsTaskStore(tasksRoot),workspaces=new FsTaskWorkspaceStore(tasksRoot),metadata=new FileTaskSessionStore(root),resources=new TaskResourceStore(tasksRoot);
 const template=waveSpeedTemplate(),profileId='provider_profile_01jv0000000000000000000000',modelId='wavespeed-ai/longcat-avatar-1.5/multi';
 const profile:SafeProviderProfileV4={...template.profile_defaults,alias:'WaveSpeed',config:{},credential_ref:'credential_01jv0000000000000000000000',display_name:'WaveSpeed',enabled:true,profile_id:profileId,provider_id:'wavespeed',template_id:'wavespeed',template_version:1};
 const model=profile.models.find(model=>model.model_id===modelId)!,selection={profile_id:profileId,provider_id:profile.provider_id,model_id:modelId},snapshot=createProviderConfigSnapshot({schema_version:6,revision:1,profiles:[profile],defaults:{video:selection},agent_defaults:{}}),at=clock.now().toISOString();
 await workspaces.create({schema_version:1,task_id:taskId,display_title:'Original video',output_policy:'global',created_at:at,updated_at:at});
 const entry=new DesktopCreationEntry({root,clock,tasks,workspaces,metadata,artifacts:{list:async()=>[],get:async()=>undefined},snapshots:{retainForTasks:async()=>({snapshot,activate:async()=>{},release:async()=>{}})},kernel:{cancel:async()=>{},startWithAcceptance:(task_id,request,options)=>{const accepted=(async()=>{const run={schema_version:1 as const,task_id,pipeline_id:request.pipeline_id,pipeline_version:request.pipeline_version,status:'running' as const,origin:options?.origin,provider_invocation_scope:'direct' as const,created_at:at,updated_at:at};await tasks.saveRun(run);await new FileTaskMetadataInitializer(tasksRoot).initialize({run,request,scope:{kind:'global'}});})();return{accepted,completion:accepted};}}});
 await entry.start(taskId,pipelineRequestSchema.parse({schema_version:1,pipeline_id:'standard',pipeline_version:'1.0.0',input:{selection,fallback_selection:{...selection,model_id:'wavespeed-ai/infinitetalk/multi'}}}),undefined,maxCalls?{creation_authorization:{schema_version:1,execution_policy:{mode:'direct'},capabilities:['standard'],budget:{max_calls:maxCalls,cost_policy:{kind:'unknown_allowed'}}}}:{});
 const bytes=[Uint8Array.of(137,80,78,71),wav(),wav()],names=['scene.png','left.wav','right.wav'];
 const inputs=(['first_frame','driving_audio_left','driving_audio_right'] as const).map((kind,i)=>({kind,resource:{schema_version:1 as const,task_id:taskId,id:`res_01j0000000000000000000000${i}`,digest:createHash('sha256').update(bytes[i]!).digest('hex')}}));
 const request=videoGenerationRequestSchema.parse({task_id:taskId,correlation_id:`correlation_${'a'.repeat(26)}`,selection,prompt:'private prompt',parameters:{duration_seconds:8,resolution:'720p',seed:7},inputs:mode==='local'?inputs.slice(0,2):inputs,width:1280,height:720});
 const boundary=createProviderMediaHttpBoundary(),requests:ProviderMediaHttpRequest[]=[];
 const resourceResolver={resolve:async(input:{resource:{id:string}})=>{
  const index=inputs.findIndex(value=>value.resource.id===input.resource.id),data=bytes[index]!,content_type=index===0?'image/png':'audio/wav',filename=names[index]!;
  return{size:data.byteLength,content_type,filename,grant:boundary.grantIssuer.issue({byte_length:data.byteLength,content_type,filename,kind:index===0?'image':'audio',async *open(){yield data;}})};
 }};
 let originalError:unknown,document:unknown;
 const store=new DefaultDirectMediaTaskBindingStore({load:async()=>document,update:async transform=>{document=structuredClone(transform(document));}},{isDurable:async()=>true});
 const forbidden=async():Promise<never>=>{throw Error('No accepted task or materialization permitted');};
 const semaphoreClock={now:()=>clock.now().getTime(),setTimeout:()=>1,clearTimeout:()=>{}};
 const media={request:async(input:ProviderMediaHttpRequest)=>{
  requests.push(input);
  if(input.waveSpeedUpload)return response({},204);
  if(input.path==='/api/v3/media/uploads'){
   const json=input.json as {content_type:string;filename:string;size:number};
   return response({code:200,data:{type:json.content_type.startsWith('image/')?'image':'audio',download_url:`https://static.wavespeed.ai/${json.filename}`,filename:'renamed',size:json.size,upload:{method:'PUT',url:'https://storage.example/object?sig=private',headers:{'Content-Type':json.content_type},expires_at:'2026-11-05T01:05:00Z'}}});
  }
  if(input.method!=='POST'||input.path!==`/api/v3/${modelId}`)throw Error('Unexpected provider request');
  if(mode==='transport')throw Error('private transport timeout');
  return mode==='malformed200'?response({code:200,data:{}}):{...response({code:httpStatus===405?405:400,message:'sk-private-response https://private.example/prompt',data:null},httpStatus),headers:httpStatus===405?{allow:'GET, HEAD'}:{}};
 }};
 const adapter=new WaveSpeedAvatarAdapter(profile,model,createWaveSpeedBindings(profile).find(binding=>binding.protocol.model_id===modelId)!,{clock:semaphoreClock,concurrency:new ProviderConcurrencyRegistry(semaphoreClock),media,resources:resourceResolver,snapshot,store,upload_authority:boundary.issueWaveSpeedUploadAuthority(profile,snapshot),materializer:{materialize:forbidden},observe_failure:forbidden,poll_interval_ms:2000,sleeper:{sleep:async()=>{}}});
 const generate=async(active:AbortSignal,selected=request)=>{try{return await adapter.generate(selected,active);}catch(error){originalError=error;throw error;}};
 const input={capability:'video',snapshot,request},admission=(await entry.originalAdmission(taskId))!;
 return{entry,resources,adapter,generate,request,input,store,state:()=>entry.sessions.get(admission.task_session_id),requests,originalError:()=>originalError};
}

it.each([{mode:'local',httpStatus:400,kind:'creation-provider-local-failure',disposition:'local-unsent',requests:0},{mode:'refusal',httpStatus:400,kind:'creation-provider-submit-failure',disposition:'generate-not-accepted',requests:7},{mode:'refusal',httpStatus:200,kind:'creation-provider-submit-failure',disposition:'generate-not-accepted',requests:7}] as const)('settles authenticated $disposition with HTTP $httpStatus only after a durable safe receipt',async test=>{
 const evidence=await installCleanupNativeEvidence(`wavespeed-accounting-${test.mode}-${test.httpStatus}`);
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path,test.mode,test.httpStatus),accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources,outputHandoff:{run:f.store.withOutputHandoff.bind(f.store)}});
  const before=(await f.state())!,error=await accounting.run(f.input,signal,()=>f.generate(signal)).catch(error=>error);
  expect(error).toBeInstanceOf(ProviderOperationError);expect(error).toBe(f.originalError());expect(f.requests).toHaveLength(test.requests);
  if(test.mode==='refusal'){expect(f.requests.filter(request=>request.waveSpeedUpload)).toHaveLength(3);expect(f.requests.filter(request=>request.path===`/api/v3/${f.request.selection.model_id}`)).toHaveLength(1);}
  const after=(await f.state())!,call=after.operations[0]!.provider_calls![0]!;
  expect(call.status).toBe('failed');expect(call.result_ref).toBeDefined();expect(call.actual_cost_microunits).toBeUndefined();expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.operations[0]!.provider_calls).toHaveLength(1);
  const receipt=JSON.parse(new TextDecoder().decode((await f.resources.resolve(call.result_ref!,signal)).bytes));
  expect(receipt).toEqual({schema_version:1,kind:test.kind,call_id:call.id,request_digest:call.request_digest,provider_task_id:f.request.task_id,provider_snapshot_digest:call.provider_snapshot_digest,rejection:{schema_version:1,kind:'wavespeed-video-submit-rejection',disposition:test.disposition,failure_class:'invalid_request',request_digest:call.request_digest,task_id:f.request.task_id,profile_id:f.request.selection.profile_id,provider_id:'wavespeed',model_id:f.request.selection.model_id,correlation_id:f.request.correlation_id,adapter:{id:'wavespeed-avatar',version:'1.0.0'},code:test.mode==='local'?'CONFIG_INVALID':'UPSTREAM_REJECTED',phase:test.mode==='local'?'configure':'submit',retryable:false,...(test.mode==='local'?{}:{http_status:test.httpStatus})}});
  expect(JSON.stringify(receipt)).not.toMatch(/private|prompt|https:|message|stack|credential/);
  await expect(accounting.run(f.input,signal,()=>f.generate(signal))).rejects.toThrow();expect(f.requests).toHaveLength(test.requests);expect((await f.state())!.operations[0]!.provider_calls).toEqual(after.operations[0]!.provider_calls);
 },{deadline_ms:90000});
},110000);

it.each(['forged','foreign-request','mutated-request','mutated-error','transport','malformed200','receipt-write','settlement-write'] as const)('retains original unknown call and allowance for %s',async kind=>{
 const evidence=await installCleanupNativeEvidence(`wavespeed-accounting-unknown-${kind}`);
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path,kind==='transport'||kind==='malformed200'?kind:'refusal'),accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources,outputHandoff:{run:f.store.withOutputHandoff.bind(f.store)}}),before=(await f.state())!;
  const forged=new ProviderOperationError({adapter:{id:'wavespeed-avatar',version:'1.0.0'},code:'UPSTREAM_REJECTED',phase:'submit',retryable:false,detail:'wavespeed-video-submit-rejection:400:invalid_request',provider_id:'wavespeed',model_id:f.request.selection.model_id,correlation_id:f.request.correlation_id});
  const write=kind==='receipt-write'?vi.spyOn(f.resources,'putJson').mockRejectedValue(Error('private receipt write failure')):undefined;
  const settle=kind==='settlement-write'?vi.spyOn(CreationOperationService.prototype,'settleProviderCall').mockRejectedValueOnce(Error('private settlement write failure')):undefined;
  let thrown:unknown;
  try{
   const dispatch=async()=>{
    if(kind==='forged'){thrown=forged;throw forged;}
    if(kind==='mutated-request')f.request.prompt='changed private prompt';
    try{
     if(kind==='foreign-request'||kind==='mutated-request'){
      const foreign=kind==='foreign-request'?{...f.request,parameters:{...f.request.parameters,seed:8}}:f.request,digest=(value:unknown)=>createHash('sha256').update(canonicalProviderJson(value)).digest('hex');
      return await f.store.withOutputHandoff({task_id:f.request.task_id,call_id:`provider_${'b'.repeat(48)}`,request_digest:digest(foreign),provider_snapshot_digest:digest(f.input.snapshot)},()=>f.generate(signal,foreign));
     }
     return await f.generate(signal);
    }catch(error){if(kind==='mutated-error'&&error instanceof ProviderOperationError)error.failure.adapter.version='2.0.0';thrown=error;throw error;}
   };
   const error=await accounting.run(f.input,signal,dispatch).catch(error=>error);expect(error).toBeInstanceOf(ProviderOperationError);expect(error).toBe(thrown);
   if(kind==='foreign-request'||kind==='mutated-request'||kind==='mutated-error')expect(error.failure.code).toBe('UPSTREAM_REJECTED');
   const after=(await f.state())!,call=after.operations[0]!.provider_calls![0]!;
   expect(call.status).toBe('unknown');expect(call.result_ref).toBeUndefined();expect(call.actual_cost_microunits).toBeUndefined();expect(after.parent_allowance).toEqual(before.parent_allowance);expect(after.operations[0]!.provider_calls).toHaveLength(1);expect(JSON.stringify(call)).not.toContain('private');
   const count=f.requests.length,repeated=accounting.run(f.input,signal,()=>f.generate(signal));
   if(kind==='mutated-request')await expect(repeated).rejects.toThrow();else await expect(repeated).rejects.toThrow('creation_provider_outcome_unknown');
   expect(f.requests).toHaveLength(count);expect((await f.state())!.operations[0]!.provider_calls).toEqual(after.operations[0]!.provider_calls);
  }finally{write?.mockRestore();settle?.mockRestore();}
 },{deadline_ms:90000});
},110000);

it('never downgrades an accepted recovered observation from a new submission rejection',async()=>{
 const evidence=await installCleanupNativeEvidence('wavespeed-accounting-recovery');
 await runCleanupOwnerOperation(evidence,async signal=>{
  const f=await fixture(evidence.path);let recoveries=0,dispatches=0,closed=0;
  const accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources,outputHandoff:{run:f.store.withOutputHandoff.bind(f.store)},recovery:{prepareCall:async()=>({binding_digest:'e'.repeat(64),execute:async active=>{recoveries++;return f.store.withOutputHandoff({task_id:f.request.task_id,call_id:`provider_${'b'.repeat(48)}`,request_digest:createHash('sha256').update(canonicalProviderJson(f.request)).digest('hex'),provider_snapshot_digest:createHash('sha256').update(canonicalProviderJson(f.input.snapshot)).digest('hex')},()=>f.generate(active));},close(){closed++;}})}});
  await expect(accounting.run(f.input,signal,async()=>{dispatches++;throw Error('Original accepted response unknown');})).rejects.toThrow('Original accepted response unknown');
  const before=(await f.state())!,original=before.operations[0]!.provider_calls![0]!;
  await expect(accounting.run(f.input,signal,async()=>{dispatches++;throw Error('No duplicate dispatch');})).rejects.toBeInstanceOf(ProviderOperationError);
  const after=(await f.state())!;expect(after.operations[0]!.provider_calls).toEqual([original]);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(dispatches).toBe(1);expect(recoveries).toBe(1);expect(closed).toBe(1);expect(f.requests.filter(request=>request.path===`/api/v3/${f.request.selection.model_id}`)).toHaveLength(1);
 },{deadline_ms:90000});
},110000);

it('reads only the matching durable original405 as fallback authority and rejects swapped request or receipt',async()=>{const evidence=await installCleanupNativeEvidence('wavespeed-original405-reader');await runCleanupOwnerOperation(evidence,async signal=>{const f=await fixture(evidence.path,'refusal',405),parent=(await f.entry.originalAdmission(f.request.task_id))!,read=async(request:unknown=f.request,state?:any)=>readCreationWaveSpeedPrimaryOutcome({parent,state:state??(await f.state())!,request,resources:f.resources},signal);expect(await read()).toEqual({kind:'absent'});const accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources,outputHandoff:{run:f.store.withOutputHandoff.bind(f.store)}});await expect(accounting.run(f.input,signal,()=>f.generate(signal))).rejects.toBeInstanceOf(ProviderOperationError);const state=(await f.state())!,call=state.operations[0]!.provider_calls![0]!;expect(await read()).toEqual({kind:'eligible-refusal',primary:{call_id:call.id,request_digest:call.request_digest,result_ref:call.result_ref}});await expect(read({...f.request,prompt:'swapped'})).rejects.toThrow();const bad=structuredClone(state);bad.operations[0]!.provider_calls![0]!.provider_snapshot_digest='e'.repeat(64);await expect(read(f.request,bad)).rejects.toThrow();const duplicate=structuredClone(state);duplicate.operations.push({...structuredClone(duplicate.operations[0]!),id:'foreign_operation'});await expect(read(f.request,duplicate)).rejects.toThrow();const altered=structuredClone(state);altered.operations[0]!.provider_calls![0]!.status='unknown';expect(await read(f.request,altered)).toEqual({kind:'recover-original'});},{deadline_ms:90000});},110000);

it.each([1,2])('retains original405 charge and enforces the original finite %s call ceiling for backup',async max=>{const evidence=await installCleanupNativeEvidence(`wavespeed-backup-budget-${max}`);await runCleanupOwnerOperation(evidence,async signal=>{const f=await fixture(evidence.path,'refusal',405,max),accounting=createCreationProviderAccounting({entry:()=>f.entry,resources:f.resources,outputHandoff:{run:f.store.withOutputHandoff.bind(f.store)}}),parent=(await f.entry.originalAdmission(f.request.task_id))!,before=(await f.state())!;await expect(accounting.run(f.input,signal,()=>f.generate(signal))).rejects.toBeInstanceOf(ProviderOperationError);const primary=(await f.state())!.operations[0]!.provider_calls![0]!,original=structuredClone(primary),outcome=await readCreationWaveSpeedPrimaryOutcome({parent,state:(await f.state())!,request:f.request,resources:f.resources},signal);expect(outcome.kind).toBe('eligible-refusal');let backupDispatches=0;const request={...f.request,correlation_id:`correlation_${'b'.repeat(26)}`,selection:{...f.request.selection,model_id:'wavespeed-ai/infinitetalk/multi'}},backup=()=>accounting.run({...f.input,request},signal,async()=>{backupDispatches++;return{controlled_backup:true};});if(max===1){await expect(backup()).rejects.toThrow();expect(backupDispatches).toBe(0);}else{const resumed=await Promise.allSettled([backup(),backup()]);expect(resumed.some(row=>row.status==='fulfilled'&&row.value.controlled_backup)).toBe(true);expect(await backup()).toEqual({controlled_backup:true});expect(backupDispatches).toBe(1);}const after=(await f.state())!;expect(after.operations[0]!.provider_calls).toHaveLength(max);expect(after.operations[0]!.provider_calls![0]).toEqual(original);expect(after.parent_allowance).toEqual(before.parent_allowance);expect(f.requests.filter(row=>row.path.includes('longcat'))).toHaveLength(1);},{deadline_ms:90000});},110000);

it('observes the same accepted unknown backup after restart without resubmitting primary or backup',async()=>{const evidence=await installCleanupNativeEvidence('wavespeed-backup-accepted-restart');await runCleanupOwnerOperation(evidence,async signal=>{const f=await fixture(evidence.path,'refusal',405,2),base={entry:()=>f.entry,resources:f.resources,outputHandoff:{run:f.store.withOutputHandoff.bind(f.store)}},accounting=createCreationProviderAccounting(base);await expect(accounting.run(f.input,signal,()=>f.generate(signal))).rejects.toThrow();const request={...f.request,correlation_id:`correlation_${'c'.repeat(26)}`,selection:{...f.request.selection,model_id:'wavespeed-ai/infinitetalk/multi'}},input={...f.input,request};const recovered=videoGenerationResultSchema.parse({task_id:request.task_id,adapter:{id:'controlled-backup',version:'1.0.0'},artifact:{schema_version:1,task_id:request.task_id,id:`art_${'v'.repeat(26)}`,kind:'video',digest:'a'.repeat(64)},mime_type:'video/mp4',duration_seconds:8,width:1280,height:720,diagnostics:[]});let submits=0,observes=0;await expect(accounting.run(input,signal,async()=>{submits++;throw Error('accepted backup lost response');})).rejects.toThrow('accepted backup lost response');const original=structuredClone((await f.state())!.operations[0]!.provider_calls!),restarted=createCreationProviderAccounting({...base,recovery:{prepareCall:async()=>({binding_digest:'e'.repeat(64),execute:async()=>{observes++;return recovered;},close(){}})}});expect(await restarted.run(input,signal,async()=>{submits++;throw Error('must never resubmit');})).toEqual(recovered);const calls=(await f.state())!.operations[0]!.provider_calls!;expect(calls.map(row=>row.id)).toEqual(original.map(row=>row.id));expect(calls[0]).toEqual(original[0]);expect(calls[1]!.status).toBe('succeeded');expect(submits).toBe(1);expect(observes).toBe(1);expect(f.requests.filter(row=>row.path.includes('longcat'))).toHaveLength(1);},{deadline_ms:90000});},110000);
