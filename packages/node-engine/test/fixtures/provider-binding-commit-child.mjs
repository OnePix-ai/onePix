import { createOnePixUserDataLayoutFromRoot, onePixPathFlavorForPlatform } from "../../src/internal/shared/onepix-user-data-layout.js";
import {mkdir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {NativeExecutionOwnership} from '../../src/execution-ownership.ts';
import {NativeProviderBindingCommitLease} from '../../src/internal/utility/provider/binding-commit-lease.ts';
import {FsWorkflowTaskBindingPersistence,FsDirectMediaTaskBindingPersistence} from '@onepix/persistence';
import {WorkflowTaskBindingStore,DefaultDirectMediaTaskBindingStore} from '@onepix/provider-adapters';
const request=JSON.parse(process.argv[2]),tasksRoot=createOnePixUserDataLayoutFromRoot(request.onePixRoot, onePixPathFlavorForPlatform(process.platform)).tasksRoot;
await mkdir(tasksRoot,{recursive:true});
const options={onePixRoot:request.onePixRoot,nativeFsGuardResourcesRoot:resolve('.cache/native-fs-guard',`${process.platform}-${process.arch}`),executionMode:'development'};
const owner=new NativeExecutionOwnership(options),native=new NativeProviderBindingCommitLease({tasksRoot,ownership:owner,...options});
const release=Promise.withResolvers();process.on('message',message=>{if(message?.type==='release')release.resolve();});
const port={capture:()=>native.capture(),withLease:(root,document,original,operation)=>native.withLease(root,document,original,async guard=>{
 process.send?.({type:'document-acquired',task_id:request.taskId});
 if(request.hold)await release.promise;
 return operation(guard);
})};
try{
 await owner.withTask(request.taskId,new AbortController().signal,async()=>{
  process.send?.({type:'owner-acquired',task_id:request.taskId});
  if(request.kind==='workflow')await new WorkflowTaskBindingStore(new FsWorkflowTaskBindingPersistence(tasksRoot,port)).bind(request.binding);
  else await new DefaultDirectMediaTaskBindingStore(new FsDirectMediaTaskBindingPersistence(tasksRoot,port),{isDurable:async()=>true}).bind(request.binding);
 });
 await globalThis.__onepixObservedChildrenDrain?.();process.send?.({type:'committed',task_id:request.taskId});process.disconnect();
}catch(error){process.send?.({type:'failed',code:typeof error?.code==='string'?error.code:'binding_child_failed'});process.exitCode=1;await globalThis.__onepixObservedChildrenDrain?.();process.disconnect();}
