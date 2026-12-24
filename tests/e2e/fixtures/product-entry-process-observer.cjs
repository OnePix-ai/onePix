/* Fixture-only, original-handle observation. Must preload before business modules. */
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),threads=require('node:worker_threads');
const {createHash}=require('node:crypto'),{syncBuiltinESMExports}=require('node:module'),{promisify}=require('node:util'),{pathToFileURL}=require('node:url');
const {gzipSync,gunzipSync}=require('node:zlib');
const {createOriginalJournal}=require('./observer-jsonl.cjs');
const {isOriginalProductEntryOutput}=require('./product-entry-observer-scope.cjs');
function createOriginalStdioCapture(root,id,stream,record,sharedEmpty){
 const file=path.join(root,`${id}-${stream}.bin.gz`),rawHash=createHash('sha256');let rawBytes=0,storedBytes=0,chunks=0,finished=false,failed;
 const write=chunk=>{
  if(failed)throw failed;if(finished)throw Error('original_stdio_after_finish');
  try{const raw=Buffer.from(chunk),stored=gzipSync(raw);fs.appendFileSync(file,stored);rawHash.update(raw);rawBytes+=raw.length;storedBytes+=stored.length;chunks++;
   record({event:'stdio',id,stream,bytes:raw.length,file,encoding:'gzip-members',stored_bytes:stored.length,raw_sha256:createHash('sha256').update(raw).digest('hex'),stored_sha256:createHash('sha256').update(stored).digest('hex')});
  }catch(error){failed=error;throw error;}
 };
 return {write,finish(){
  if(failed)throw failed;if(finished)return;
  try{
   // Deduplicate only streams with no data events; retain every child/pipe record.
   if(!chunks&&sharedEmpty){
    const stat=fs.lstatSync(sharedEmpty.file);
    if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(sharedEmpty.file)!==sharedEmpty.file)throw Error('original_stdio_empty_changed');
    const stored=fs.readFileSync(sharedEmpty.file),storedDigest=createHash('sha256').update(stored).digest('hex');
    if(stored.length!==sharedEmpty.stored_bytes||storedDigest!==sharedEmpty.stored_sha256||gunzipSync(stored).length!==0)throw Error('original_stdio_empty_changed');
    const digest=rawHash.digest('hex');
    record({event:'stdio',id,stream,bytes:0,file:sharedEmpty.file,encoding:'gzip-members',stored_bytes:stored.length,raw_sha256:digest,stored_sha256:storedDigest});
    record({event:'stdio-finished',id,stream,file:sharedEmpty.file,encoding:'gzip-members',chunks:1,raw_bytes:0,stored_bytes:stored.length,raw_sha256:digest,stored_sha256:storedDigest});finished=true;return;
   }
   if(!chunks)write(Buffer.alloc(0));const stored=fs.readFileSync(file),raw=gunzipSync(stored),digest=rawHash.digest('hex');
   if(stored.length!==storedBytes||raw.length!==rawBytes||createHash('sha256').update(raw).digest('hex')!==digest)throw Error('original_stdio_roundtrip_mismatch');
   record({event:'stdio-finished',id,stream,file,encoding:'gzip-members',chunks,raw_bytes:rawBytes,stored_bytes:storedBytes,raw_sha256:digest,stored_sha256:createHash('sha256').update(stored).digest('hex')});finished=true;
  }catch(error){failed=error;throw error;}
 }};
}
exports.createOriginalStdioCapture=createOriginalStdioCapture;
const key=Symbol.for('onepix.quality.observer');
function install(configPath=process.env.ONEPIX_QUALITY_OBSERVER_CONFIG){
 if(globalThis[key]){if(globalThis[key].configPath!==configPath)throw Error('quality_observer_scope_already_active');return globalThis[key];}
 if(!configPath||!path.isAbsolute(configPath))throw Error('quality_observer_config_required');
 const config=JSON.parse(fs.readFileSync(configPath,'utf8')),root=config.root;
 if(!path.isAbsolute(root)||!Number.isSafeInteger(config.deadline_at)||!['native','render','controlled','bytes'].every(k=>Number.isSafeInteger(config.limits[k])&&config.limits[k]>=0))throw Error('quality_observer_invalid_bounds');
 const executableSnapshots=new Map();
 function executableVersion(file){
  const stat=fs.lstatSync(file,{bigint:true});
  if(!stat.isFile()||stat.isSymbolicLink())throw Error('quality_executable_snapshot_changed');
  return Object.fromEntries(['dev','ino','size','mode','uid','gid','nlink','mtimeNs','ctimeNs'].map(key=>[key,String(stat[key])]));
 }
 if(config.install_executable_snapshot!==undefined){
  const option=config.install_executable_snapshot,repo=fs.realpathSync(process.cwd());
  const scoped=path.join(repo,'.superpowers/sdd/2026-09-07-creation-resource-integration/whole-upgrade-review-fix1/executions/fresh-mixed-one-minute-08'),ui=path.join(repo,'test-results/playwright/whole-upgrade-fresh-mixed-08');
  const clock=config.original_scenario_clock;
  const activeClock=clock===undefined||(clock?.deadline_at===config.deadline_at&&clock.scenario_started_at<=Date.now()&&clock.deadline_at>Date.now());
  const originalEntry=option?.scope==='original-product-entry'&&activeClock&&isOriginalProductEntryOutput(path.dirname(root),repo,clock)&&/^process-observation-[A-Za-z0-9]{6}$/u.test(path.basename(root));
  const originalMixed=option?.scope==='fresh-mixed-one-minute-08'&&(root===scoped||root.startsWith(ui+path.sep));
  const expected=['ffmpeg','ffprobe'].map(name=>path.join(repo,'.cache/ffmpeg',`${process.platform}-${process.arch}`,name+(originalEntry&&process.platform==='win32'?'.exe':'')));
  if(!option||Object.keys(option).sort().join(',')!=='paths,scope'||(!originalEntry&&!originalMixed)||!Array.isArray(option.paths)||option.paths.length!==2||option.paths.some((file,index)=>file!==expected[index]))throw Error('quality_executable_snapshot_scope');
  let parent=root;while(!fs.existsSync(parent))parent=path.dirname(parent);
  if(fs.realpathSync(parent)!==parent)throw Error('quality_executable_snapshot_alias');
  for(const file of expected){
   if(fs.realpathSync(file)!==file)throw Error('quality_executable_snapshot_alias');
   const before=executableVersion(file),sha256=createHash('sha256').update(fs.readFileSync(file)).digest('hex'),after=executableVersion(file);
   if(JSON.stringify(before)!==JSON.stringify(after))throw Error('quality_executable_snapshot_changed');
   executableSnapshots.set(file,{path:file,sha256,size:Number(after.size),mode:Number(after.mode),identity_scope:'install_snapshot_stat_version',snapshot_at:new Date().toISOString(),stat_version:after});
  }
 }
 fs.mkdirSync(root,{recursive:true});const owner=`${process.pid}-${threads.threadId}`,journal=path.join(root,`originals-${owner}.jsonl`),pending=new Set(),live=new Map(),abortController=new AbortController();let sequence=0,finished=false,disposed=false;const listenerCleanups=new Set(),utilityPatches=new Map();
 const journalWriter=createOriginalJournal(journal,{owner_pid:process.pid,thread_id:threads.threadId},
  config.install_executable_snapshot?.scope==='original-product-entry');
 // One immutable empty blob per actor, only inside the fresh original entry scope.
 let sharedEmpty;
 if(config.install_executable_snapshot?.scope==='original-product-entry'){
  const file=path.join(root,`stdio-empty-${owner}.bin.gz`),stored=gzipSync(Buffer.alloc(0));
  fs.writeFileSync(file,stored,{flag:'wx'});
  sharedEmpty=Object.freeze({file,stored_bytes:stored.length,stored_sha256:createHash('sha256').update(stored).digest('hex')});
 }
 const record=value=>journalWriter.append({owner_pid:process.pid,thread_id:threads.threadId,sequence:sequence++,at:new Date().toISOString(),...value});
 const abortPath=path.join(root,'abort.json');
 const abort=reason=>{try{fs.writeFileSync(abortPath,JSON.stringify({reason,owner,at:new Date().toISOString()}),{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}if(!abortController.signal.aborted){record({event:'abort',reason});abortController.abort(Error(reason));for(const [id,entry] of live)record({event:'owner-abort-signaled',id,kind:entry.kind});}};
 const check=()=>{if(finished||disposed)throw Error('quality_observer_finished');if(fs.existsSync(abortPath))abort(JSON.parse(fs.readFileSync(abortPath,'utf8')).reason);else if(Date.now()>=config.deadline_at)abort('quality_deadline');abortController.signal.throwIfAborted();};
 const bytes=directory=>{try{return fs.readdirSync(directory,{withFileTypes:true}).reduce((n,entry)=>{const file=path.join(directory,entry.name);try{return n+(entry.isDirectory()?bytes(file):entry.isFile()?fs.statSync(file).size:0);}catch(error){if(error.code==='ENOENT')return n;throw error;}},0);}catch(error){if(error.code==='ENOENT')return 0;throw error;}};
 function reserve(kind){
  check();const lock=path.join(root,'counter.lock'),until=Date.now()+5000;
  for(;;){try{fs.mkdirSync(lock);break;}catch(error){if(error.code!=='EEXIST')throw error;if(Date.now()>=until){abort('quality_counter_lock_timeout');throw Error('quality_counter_lock_timeout');}Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);}}
  try{check();const file=path.join(root,'counters.json'),counts=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{native:0,render:0,controlled:0};
   if(bytes(root)>config.limits.bytes){abort('quality_bytes_limit');throw Error('quality_bytes_limit');}
   if(!(kind in counts)||counts[kind]>=config.limits[kind]){abort(`quality_${kind}_limit`);throw Error(`quality_${kind}_limit`);}
   counts[kind]++;fs.writeFileSync(file,JSON.stringify(counts));record({event:'reserved',kind,count:counts[kind]});
  }finally{fs.rmdirSync(lock);}
 }
 function executable(file,env=process.env){
  let resolved=file;if(!path.isAbsolute(file)){if(file.includes(path.sep))resolved=path.resolve(file);else resolved=(env.PATH??'').split(path.delimiter).map(dir=>path.join(dir,file)).find(p=>{try{fs.accessSync(p,fs.constants.X_OK);return true;}catch{return false;}});}
  if(!resolved)throw Error(`quality_executable_unresolved:${file}`);
  // Identify a pinned requested name before aliases can change its realpath.
  const requestedSnapshot=executableSnapshots.get(path.resolve(resolved));let physical;
  try{physical=fs.realpathSync(resolved);}catch(error){if(requestedSnapshot)throw Error('quality_executable_snapshot_changed');throw error;}
  const snapshot=requestedSnapshot??executableSnapshots.get(physical);
  if(snapshot){
   let current;try{if(resolved!==physical)throw Error('alias');current=executableVersion(physical);}catch{throw Error('quality_executable_snapshot_changed');}
   if(JSON.stringify(current)!==JSON.stringify(snapshot.stat_version))throw Error('quality_executable_snapshot_changed');
   return {...snapshot};
  }
  const stat=fs.statSync(physical);return {path:physical,sha256:createHash('sha256').update(fs.readFileSync(physical)).digest('hex'),size:stat.size,mode:stat.mode};
 }
 function track(kind,child,request){
  const id=`${owner}-${sequence}`,terminalEvent=kind==='worker'||kind==='utility'?'exit':'close';let settle;const done=new Promise(resolve=>{settle=resolve;});pending.add(done);live.set(id,{kind,child});
  record({event:'launch',id,kind,pid:child.pid??null,worker_thread_id:child.threadId??null,...request});
  const listeners=[];const listen=(emitter,event,callback,once=false)=>{listeners.push([emitter,event,callback]);emitter[once?'once':'on'](event,callback);};listenerCleanups.add(()=>{for(const [emitter,event,callback]of listeners)emitter.removeListener(event,callback);});
  listen(child,'error',error=>record({event:'error',id,kind,message:String(error)}),true);
  if(kind!=='worker')listen(child,'spawn',()=>record({event:'spawn',id,kind,pid:child.pid??null}),true);
  listen(child,'exit',(code,signal)=>record({event:'exit',id,kind,code,signal:signal??null}),true);
  if(terminalEvent==='close')listen(child,'close',(code,signal)=>record({event:'close',id,kind,code,signal:signal??null}),true);
  listen(child,terminalEvent,()=>{live.delete(id);pending.delete(done);settle();},true);
  for(const name of ['stdout','stderr'])if(child[name]){
   const capture=createOriginalStdioCapture(root,id,name,record,sharedEmpty);let settlePipe;const pipeDone=new Promise(resolve=>{settlePipe=resolve;});pending.add(pipeDone);
   const failed=error=>{record({event:'stdio-capture-failed',id,stream:name,message:String(error)});abort('original_stdio_capture_failed');};
   listen(child[name],'data',chunk=>{try{capture.write(chunk);}catch(error){failed(error);}});
   for(const event of ['end','close','error'])listen(child[name],event,error=>{if(event!=='error')try{capture.finish();}catch(failure){failed(failure);}record({event:'pipe-'+event,id,stream:name,message:error?.message});if(event!=='error'){pending.delete(pipeDone);settlePipe();}},true);
  }
  return child;
 }
 const originalSpawn=cp.spawn;cp.spawn=function(file,args,options){reserve('native');const actualOptions=Array.isArray(args)?options:args,identity=executable(file,actualOptions?.env);return track('spawn',Reflect.apply(originalSpawn,this,arguments),{file,args:Array.isArray(args)?args:[],cwd:actualOptions?.cwd??process.cwd(),executable:identity});};
 const originalExecFile=cp.execFile;cp.execFile=function(file,...args){reserve('native');const argv=Array.isArray(args[0])?args[0]:[],options=args.find(value=>value&&typeof value==='object'&&!Array.isArray(value)),identity=executable(file,options?.env);return track('execFile',Reflect.apply(originalExecFile,this,[file,...args]),{file,args:argv,cwd:options?.cwd??process.cwd(),executable:identity});};
 Object.defineProperty(cp.execFile,promisify.custom,{value:function(...args){let child;const promise=new Promise((resolve,reject)=>{child=cp.execFile(...args,(error,stdout,stderr)=>{if(error){error.stdout=stdout;error.stderr=stderr;reject(error);}else resolve({stdout,stderr});});});promise.child=child;return promise;}});
 const OriginalWorker=threads.Worker;
 threads.Worker=class ObservedWorker extends OriginalWorker{constructor(filename,options={}){reserve('native');const execArgv=[...(options.execArgv??process.execArgv)];if(!execArgv.includes(__filename))execArgv.push('--require',__filename);super(filename,{...options,execArgv,env:options.env===threads.SHARE_ENV?options.env:{...process.env,...options.env,ONEPIX_QUALITY_OBSERVER_CONFIG:configPath}});track('worker',this,{filename:String(filename),execArgv});}};
 syncBuiltinESMExports();
 const patchedSpawn=cp.spawn,patchedExecFile=cp.execFile,PatchedWorker=threads.Worker;
 const api={configPath,signal:abortController.signal,record,reserve,check,abort,
  trackPromise(label,promise){record({event:'promise-start',label});const original=Promise.resolve(promise);pending.add(original);original.then(()=>{record({event:'promise-fulfilled',label});pending.delete(original);},error=>{record({event:'promise-rejected',label,message:String(error)});pending.delete(original);});return original;},
  installUtility(utilityProcess){if(utilityPatches.has(utilityProcess))return;const original=utilityProcess.fork;utilityProcess.fork=function(modulePath,args,options={}){reserve('native');const wrapper=path.join(root,`utility-entry-${owner}-${sequence}.cjs`);fs.writeFileSync(wrapper,`require(${JSON.stringify(__filename)}).install(${JSON.stringify(configPath)});void import(${JSON.stringify(pathToFileURL(modulePath).href)}).catch(e=>{console.error(e);process.exitCode=1;});\n`);const child=Reflect.apply(original,this,[wrapper,args,{...options,env:{...process.env,...options.env,ONEPIX_QUALITY_OBSERVER_CONFIG:configPath}}]);return track('utility',child,{original_module:modulePath,wrapper,args,service_name:options.serviceName});};utilityPatches.set(utilityProcess,{original,patched:utilityProcess.fork});},
  async join(){
   let hold;const deadline=new Promise((_,reject)=>{hold=setTimeout(()=>{abort('quality_join_deadline');record({event:'join-unresolved',live:[...live.keys()],pending:pending.size});reject(Error('quality_join_deadline'));},Math.max(1,config.deadline_at-Date.now()));});
   try{await Promise.race([(async()=>{while(pending.size)await Promise.allSettled([...pending]);})(),deadline]);record({event:'originals-joined',live:[...live.keys()]});}finally{clearTimeout(hold);}
  },
  finish(){if(finished)return;abortController.signal.throwIfAborted();if(pending.size||live.size)throw Error('quality_originals_not_joined');finished=true;clearInterval(timer);record({event:'observer-finished'});journalWriter.verify();},
  dispose(){
   if(pending.size||live.size)throw Error('quality_originals_not_joined');if(disposed)return;disposed=true;clearInterval(timer);
   if(cp.spawn===patchedSpawn)cp.spawn=originalSpawn;if(cp.execFile===patchedExecFile)cp.execFile=originalExecFile;if(threads.Worker===PatchedWorker)threads.Worker=OriginalWorker;
   for(const [port,patch]of utilityPatches)if(port.fork===patch.patched)port.fork=patch.original;
   for(const cleanup of listenerCleanups)cleanup();listenerCleanups.clear();utilityPatches.clear();process.removeListener('exit',onExit);if(globalThis[key]===api)delete globalThis[key];syncBuiltinESMExports();
   record({event:'observer-disposed',finished,aborted:abortController.signal.aborted});journalWriter.verify();
  }
 };
 globalThis[key]=api;
 const timer=setInterval(()=>{try{check();if(bytes(root)>config.limits.bytes)abort('quality_bytes_limit');}catch(error){if(!abortController.signal.aborted)abort(String(error));}},200);timer.unref();
 const onExit=code=>{record({event:'owner-exit',code,finished,live:[...live.keys()],pending:pending.size});journalWriter.verify();};process.once('exit',onExit);for(const snapshot of executableSnapshots.values())record({event:'executable-install-snapshot',...snapshot});record({event:'observer-ready',config:configPath,role:process.type??'node',deadline_at:config.deadline_at});return api;
}
exports.install=install;
if(process.env.ONEPIX_QUALITY_OBSERVER_CONFIG)install();
