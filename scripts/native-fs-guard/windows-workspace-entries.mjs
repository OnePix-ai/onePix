// Actual shared Node/CLI entry trial. Imported only by the bounded development driver.
import {spawn} from 'node:child_process';
import {mkdir,writeFile,readFile,readdir,rename} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {createStandaloneCreationHost} from '@onepix/node-engine/standalone';
const root=join(tmpdir(),'actual-shared-node-cli');await mkdir(root);
const save=(path,value)=>writeFile(path,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
let sequence=0;
async function cli(storage,config,command,input){
 const prefix=join(storage,`${++sequence}-${command}`),request=prefix+'.request.json';await save(request,input);
 const args=['--experimental-transform-types','--import',resolve('scripts/register-typescript-relative-loader.mjs'),'scripts/onepix-agent.mjs','--host',config,command,request];
 await save(prefix+'.launch.json',{command:process.execPath,args,cwd:process.cwd()});
 const child=spawn(process.execPath,args,{env:process.env,stdio:['ignore','pipe','pipe','ipc'],shell:false});let stdout='',stderr='',exit,error,bytes=0;
 child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>1048576)child.kill('SIGKILL');else stdout+=chunk;});
 child.stderr.on('data',chunk=>{bytes+=chunk.length;if(bytes>1048576)child.kill('SIGKILL');else stderr+=chunk;});
 child.once('error',cause=>error=String(cause));child.once('exit',(code,signal)=>exit={code,signal,at:new Date().toISOString()});
 const close=await new Promise(done=>child.once('close',(code,signal)=>done({code,signal,at:new Date().toISOString()})));
 await writeFile(prefix+'.stdout.log',stdout,{flag:'wx'});await writeFile(prefix+'.stderr.log',stderr,{flag:'wx'});await save(prefix+'.close.json',{pid:child.pid,exit,close,error});
 if(close.code!==0||error||bytes>1048576)throw Error('original CLI failed');return JSON.parse(stdout).value;
}
try{
 for(const mode of ['unknown','fresh','replacement','missing']){
  const storage=join(root,mode);await mkdir(storage);const onepix=join(storage,'.onepix'),agent=join(onepix,'data','agent'),global=join(onepix,'data','workspace'),project=join(storage,'项目');await mkdir(agent,{recursive:true});await mkdir(global,{recursive:true});await mkdir(project);
  if(mode==='unknown')await mkdir(join(agent,'workspace-root-registrations-v2'));
  const original='original byte fixture';await writeFile(join(project,'notes.txt'),original);await writeFile(join(global,'retained.bin'),original);
  const configuration={schema_version:1,onePixRoot:onepix,resourcesRoot:resolve('resources'),nativeFsGuardResourcesRoot:resolve('.cache/native-fs-guard',`${process.platform}-${process.arch}`),repositoryRoot:process.cwd(),documentRuntimeRoot:resolve('resources'),executionMode:'development'};
  const config=join(storage,'host.json');await save(config,configuration);let host;
  try{host=await createStandaloneCreationHost(configuration);const result=await host.execute({command:'capabilities',input:{schema_version:1,limit:100}});await save(join(storage,'standalone.json'),result);if(result.status!=='ready')throw Error('standalone unavailable');}finally{await host?.close();}
  await cli(storage,config,'capabilities',{schema_version:1,limit:100});const registered=await cli(storage,config,'register-root',{schema_version:1,path:project,display_name:'original project'});await save(join(storage,'registered.json'),registered);
  const registrationRoot=join(agent,'workspace-root-registrations-v2'),originalRegistration=new Map(await Promise.all((await readdir(registrationRoot)).map(async name=>[name,await readFile(join(registrationRoot,name))])));
  if(mode==='replacement'||mode==='missing'){
   await rename(global,join(storage,'original-global'));if(mode==='replacement')await mkdir(global);
   let afterLoss;try{afterLoss=await createStandaloneCreationHost(configuration);const result=await afterLoss.execute({command:'capabilities',input:{schema_version:1,limit:100}});await save(join(storage,'root-loss-standalone.json'),result);if(result.status!=='ready')throw Error('global loss aborted actual assembly');}finally{await afterLoss?.close();}
   await cli(storage,config,'capabilities',{schema_version:1,limit:100});
   for(const [name,bytes] of originalRegistration)if(!(await readFile(join(registrationRoot,name))).equals(bytes))throw Error('original registration rewritten');
  }

  const names=await readdir(join(agent,'workspace-root-registrations-v2'));if(mode==='unknown'&&names.length)throw Error('original unknown registration rebound');
  for(const path of [join(project,'notes.txt'),join(mode==='replacement'||mode==='missing'?join(storage,'original-global'):global,'retained.bin')])if(await readFile(path,'utf8')!==original)throw Error('original byte preservation failed');
  await save(join(storage,'preservation.json'),{mode,registration_names:names,original_sha256:createHash('sha256').update(original).digest('hex'),media_claim:'byte fixture only',paid_calls:0,render_jobs:0});
 }
 await save(join(root,'result.json'),{actual_shared_node_cli:true,platform:process.platform,paid_calls:0,render_jobs:0});
}finally{await globalThis.__onepixWindowsDrain?.();}
