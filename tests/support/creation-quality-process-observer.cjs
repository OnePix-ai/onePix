/* Fixture-only, original-handle observation. Must preload before business modules. */
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),threads=require('node:worker_threads');
const {createHash}=require('node:crypto'),{syncBuiltinESMExports}=require('node:module'),{promisify}=require('node:util'),{pathToFileURL}=require('node:url');
const key=Symbol.for('onepix.quality.observer');
function install(configPath=process.env.ONEPIX_QUALITY_OBSERVER_CONFIG){
 if(globalThis[key])return globalThis[key];
 if(!configPath||!path.isAbsolute(configPath))throw Error('quality_observer_config_required');
 const config=JSON.parse(fs.readFileSync(configPath,'utf8')),root=config.root;
 if(!path.isAbsolute(root)||!Number.isSafeInteger(config.deadline_at)||!['native','render','controlled','bytes'].every(k=>Number.isSafeInteger(config.limits[k])&&config.limits[k]>=0))throw Error('quality_observer_invalid_bounds');
 fs.mkdirSync(root,{recursive:true});const owner=`${process.pid}-${threads.threadId}`,journal=path.join(root,`originals-${owner}.jsonl`),pending=new Set(),live=new Map(),abortController=new AbortController();let sequence=0,finished=false;
 const record=value=>fs.appendFileSync(journal,JSON.stringify({owner_pid:process.pid,thread_id:threads.threadId,sequence:sequence++,at:new Date().toISOString(),...value})+'\n');
 const abortPath=path.join(root,'abort.json');
 const abort=reason=>{try{fs.writeFileSync(abortPath,JSON.stringify({reason,owner,at:new Date().toISOString()}),{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}if(!abortController.signal.aborted){record({event:'abort',reason});abortController.abort(Error(reason));for(const [id,entry] of live)record({event:'owner-abort-signaled',id,kind:entry.kind});}};
 const check=()=>{if(fs.existsSync(abortPath))abort(JSON.parse(fs.readFileSync(abortPath,'utf8')).reason);else if(Date.now()>=config.deadline_at)abort('quality_deadline');abortController.signal.throwIfAborted();};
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
  if(!resolved)throw Error(`quality_executable_unresolved:${file}`);const physical=fs.realpathSync(resolved),stat=fs.statSync(physical);return {path:physical,sha256:createHash('sha256').update(fs.readFileSync(physical)).digest('hex'),size:stat.size,mode:stat.mode};
 }
 function track(kind,child,request){
  const id=`${owner}-${sequence}`,terminalEvent=kind==='worker'||kind==='utility'?'exit':'close';let settle;const done=new Promise(resolve=>{settle=resolve;});pending.add(done);live.set(id,{kind,child});
  record({event:'launch',id,kind,pid:child.pid??null,worker_thread_id:child.threadId??null,...request});
  child.once('error',error=>record({event:'error',id,kind,message:String(error)}));
  if(kind!=='worker')child.once('spawn',()=>record({event:'spawn',id,kind,pid:child.pid??null}));
  child.once('exit',(code,signal)=>record({event:'exit',id,kind,code,signal:signal??null}));
  if(terminalEvent==='close')child.once('close',(code,signal)=>record({event:'close',id,kind,code,signal:signal??null}));
  child.once(terminalEvent,()=>{live.delete(id);pending.delete(done);settle();});
  for(const name of ['stdout','stderr'])child[name]?.on('data',chunk=>{const output=path.join(root,`${id}-${name}.bin`),buffer=Buffer.from(chunk);fs.appendFileSync(output,buffer);record({event:'stdio',id,stream:name,bytes:buffer.length,file:output});});
  return child;
 }
 const originalSpawn=cp.spawn;cp.spawn=function(file,args,options){reserve('native');const actualOptions=Array.isArray(args)?options:args,identity=executable(file,actualOptions?.env);return track('spawn',Reflect.apply(originalSpawn,this,arguments),{file,args:Array.isArray(args)?args:[],cwd:actualOptions?.cwd??process.cwd(),executable:identity});};
 const originalExecFile=cp.execFile;cp.execFile=function(file,...args){reserve('native');const argv=Array.isArray(args[0])?args[0]:[],options=args.find(value=>value&&typeof value==='object'&&!Array.isArray(value)),identity=executable(file,options?.env);return track('execFile',Reflect.apply(originalExecFile,this,[file,...args]),{file,args:argv,cwd:options?.cwd??process.cwd(),executable:identity});};
 Object.defineProperty(cp.execFile,promisify.custom,{value:function(...args){let child;const promise=new Promise((resolve,reject)=>{child=cp.execFile(...args,(error,stdout,stderr)=>{if(error){error.stdout=stdout;error.stderr=stderr;reject(error);}else resolve({stdout,stderr});});});promise.child=child;return promise;}});
 const OriginalWorker=threads.Worker;
 threads.Worker=class ObservedWorker extends OriginalWorker{constructor(filename,options={}){reserve('native');const execArgv=[...(options.execArgv??process.execArgv)];if(!execArgv.includes(__filename))execArgv.push('--require',__filename);super(filename,{...options,execArgv,env:options.env===threads.SHARE_ENV?options.env:{...process.env,...options.env,ONEPIX_QUALITY_OBSERVER_CONFIG:configPath}});track('worker',this,{filename:String(filename),execArgv});}};
 syncBuiltinESMExports();
 const api={signal:abortController.signal,record,reserve,check,abort,
  trackPromise(label,promise){record({event:'promise-start',label});const original=Promise.resolve(promise);pending.add(original);original.then(()=>{record({event:'promise-fulfilled',label});pending.delete(original);},error=>{record({event:'promise-rejected',label,message:String(error)});pending.delete(original);});return original;},
  installUtility(utilityProcess){const original=utilityProcess.fork;utilityProcess.fork=function(modulePath,args,options={}){reserve('native');const wrapper=path.join(root,`utility-entry-${owner}-${sequence}.cjs`);fs.writeFileSync(wrapper,`require(${JSON.stringify(__filename)}).install(${JSON.stringify(configPath)});void import(${JSON.stringify(pathToFileURL(modulePath).href)}).catch(e=>{console.error(e);process.exitCode=1;});\n`);const child=Reflect.apply(original,this,[wrapper,args,{...options,env:{...process.env,...options.env,ONEPIX_QUALITY_OBSERVER_CONFIG:configPath}}]);return track('utility',child,{original_module:modulePath,wrapper,args,service_name:options.serviceName});};},
  async join(){
   let hold;const deadline=new Promise((_,reject)=>{hold=setTimeout(()=>{abort('quality_join_deadline');record({event:'join-unresolved',live:[...live.keys()],pending:pending.size});reject(Error('quality_join_deadline'));},Math.max(1,config.deadline_at-Date.now()));});
   try{await Promise.race([(async()=>{while(pending.size)await Promise.allSettled([...pending]);})(),deadline]);record({event:'originals-joined',live:[...live.keys()]});}finally{clearTimeout(hold);}
  },
  finish(){if(pending.size||live.size)throw Error('quality_originals_not_joined');finished=true;clearInterval(timer);record({event:'observer-finished'});}
 };
 globalThis[key]=api;
 const timer=setInterval(()=>{try{check();if(bytes(root)>config.limits.bytes)abort('quality_bytes_limit');}catch(error){if(!abortController.signal.aborted)abort(String(error));}},200);timer.unref();
 process.once('exit',code=>record({event:'owner-exit',code,finished,live:[...live.keys()],pending:pending.size}));record({event:'observer-ready',config:configPath,role:process.type??'node',deadline_at:config.deadline_at});return api;
}
exports.install=install;
if(process.env.ONEPIX_QUALITY_OBSERVER_CONFIG)install();
