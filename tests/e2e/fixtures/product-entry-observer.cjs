/* Portable fixture default. Explicit original observation scopes remain authoritative. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {isOriginalProductEntryOutput}=require('./product-entry-observer-scope.cjs');
let defaultScope;
const sameEnvironment=scope=>process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER===scope.module&&process.env.ONEPIX_QUALITY_OBSERVER_CONFIG===scope.config;
function observerConfigFor(log,originalObservation){
 if(defaultScope&&!sameEnvironment(defaultScope)){if(defaultScope.api)throw Error('product_entry_scope_active_environment_changed');defaultScope=undefined;}
 if(process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER){
  if(!process.env.ONEPIX_QUALITY_OBSERVER_CONFIG)throw Error('explicit_product_entry_observer_requires_config');
  return {module:process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER,config:process.env.ONEPIX_QUALITY_OBSERVER_CONFIG};
 }
 if(typeof log!=='string'||!path.isAbsolute(log))throw Error('owned_product_entry_log_required');
 const parent=path.dirname(log),owned=path.resolve('test-results/playwright');
 if(!parent.startsWith(owned+path.sep))throw Error('product_entry_default_requires_owned_playwright_output');
 let deadline=Date.now()+900000+10000;
 if(originalObservation!==undefined){
  const relative=path.relative(owned,parent),clock=originalObservation,segments=relative.split(path.sep);
  const fresh=segments.length===3&&/^invocation-[A-Za-z0-9]{6}$/u.test(segments[0])&&/^e2e-whole-upgrade-mixed\.[A-Za-z0-9_.-]{1,160}$/u.test(segments[1])&&/^fresh-mixed-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(segments[2]);
  const completeResearch=segments.length===3&&/^invocation-[A-Za-z0-9]{6}$/u.test(segments[0])&&segments[1]==='e2e-product-entry-resource-c80dc-esearch-across-cold-restart'&&/^original-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(segments[2]);
  if(!fresh&&!completeResearch&&!['whole-upgrade-fresh-mixed-03','whole-upgrade-fresh-mixed-04','whole-upgrade-fresh-mixed-05','whole-upgrade-fresh-mixed-06','whole-upgrade-fresh-mixed-07','whole-upgrade-fresh-mixed-08'].includes(segments[0]))throw Error('exact_mixed03_observation_output_required');
  if(!Number.isSafeInteger(clock.scenario_started_at)||!Number.isSafeInteger(clock.deadline_at)||clock.deadline_at-clock.scenario_started_at!==1330000||clock.scenario_started_at>Date.now()||clock.deadline_at<=Date.now())throw Error('original_mixed03_observation_clock_invalid');
  deadline=clock.deadline_at;
 }
 fs.mkdirSync(parent,{recursive:true});
 if(fs.realpathSync(parent)!==parent)throw Error('product_entry_default_symlink_refused');
 const root=fs.mkdtempSync(path.join(parent,'process-observation-')),config=path.join(root,'config.json'),module=path.join(__dirname,'product-entry-process-observer.cjs');
 const originalEntry=originalObservation===undefined&&isOriginalProductEntryOutput(parent,process.cwd());
 const snapshot=originalObservation!==undefined&&path.relative(owned,parent).split(path.sep)[0]==='whole-upgrade-fresh-mixed-08'?{install_executable_snapshot:{scope:'fresh-mixed-one-minute-08',paths:['ffmpeg','ffprobe'].map(file=>path.join(process.cwd(),'.cache/ffmpeg',`${process.platform}-${process.arch}`,file))}}:originalEntry?{install_executable_snapshot:{scope:'original-product-entry',paths:['ffmpeg','ffprobe'].map(file=>path.join(process.cwd(),'.cache/ffmpeg',`${process.platform}-${process.arch}`,file+(process.platform==='win32'?'.exe':'')))}}:{};
 fs.writeFileSync(config,JSON.stringify({root,deadline_at:deadline,...snapshot,...(originalObservation===undefined?{}:{original_scenario_clock:originalObservation}),limits:{native:10000,render:128,controlled:256,bytes:128*1024*1024}}),{flag:'wx'});
 defaultScope={module,config,parent,references:0};
 process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER=module;process.env.ONEPIX_QUALITY_OBSERVER_CONFIG=config;
 return {module,config};
}
exports.observerConfigFor=observerConfigFor;
function installProductEntryObserver(log,originalObservation){const value=observerConfigFor(log,originalObservation),api=require(value.module).install(value.config);if(defaultScope&&sameEnvironment(defaultScope))defaultScope.api=api;return api;}
exports.installProductEntryObserver=installProductEntryObserver;
exports.acquireProductEntryObserver=(log,originalObservation)=>{
 const api=installProductEntryObserver(log,originalObservation),scope=defaultScope&&sameEnvironment(defaultScope)?defaultScope:undefined;
 if(scope){if(scope.closing)throw Error('product_entry_scope_closing');if(path.dirname(log)!==scope.parent)throw Error('product_entry_scope_active');scope.references++;}
 let closed;
 return Object.assign(Object.create(api),{close(){
  if(closed)return closed;if(!scope)return closed=Promise.resolve();
  scope.references--;if(scope.references)return closed=Promise.resolve();
  scope.closing=true;
  return closed=(async()=>{
   const errors=[];try{await api.join();}catch(error){errors.push(error);}
   try{api.finish();}catch(error){if(!errors.includes(error))errors.push(error);}
   let disposed=false;try{api.dispose();disposed=true;}catch(error){if(!errors.includes(error))errors.push(error);}
   if(disposed){if(sameEnvironment(scope)){delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;}if(defaultScope===scope)defaultScope=undefined;}
   if(errors.length===1)throw errors[0];if(errors.length)throw new AggregateError(errors,'Original observer scope cleanup failed',{cause:errors[0]});
  })();
 }});
};
exports.withProductEntryObserver=async(log,clock,run)=>{
 const observer=exports.acquireProductEntryObserver(log,clock);
 try{return await run(observer);}catch(error){try{await observer.close();}catch(cleanup){if(cleanup!==error)throw new AggregateError([error,cleanup],'Model fixture startup and original observer cleanup failed',{cause:error});}throw error;}
};
exports.closeProductEntryServer=async(server,observer)=>{
 let failure;try{await new Promise((resolve,reject)=>server.close(error=>{try{observer.record({event:'controlled-server-close',error:error?.message});error?reject(error):resolve();}catch(recordError){reject(recordError);}}));}catch(error){failure=error;}
 try{await observer.close();}catch(error){if(failure&&failure!==error)throw new AggregateError([failure,error],'Model server and original observer cleanup failed',{cause:failure});throw error;}
 if(failure)throw failure;
};
