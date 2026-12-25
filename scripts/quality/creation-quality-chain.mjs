import {buildQualityUi} from "./creation-quality-ui-build.mjs";
import {createRequire} from 'node:module';
import {mkdir,writeFile,readFile,readdir,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
const mode=process.argv[2]??'standard-feedback',readOnly=mode==='readonly-ui',longMode=mode==='long-quality'||readOnly;
const require=createRequire(import.meta.url),packet=resolve('.superpowers/sdd/2026-09-07-creation-resource-integration/creation-quality'),root=join(packet,`native-${longMode?"long":"short"}-${Date.now()}-${process.pid}`);
if(!['standard-feedback','asset-continuity','asset-workflow','long-quality','readonly-ui'].includes(mode))throw Error('Unknown quality chain mode');process.env.ONEPIX_QUALITY_CHAIN_MODE=mode;
if(readOnly){const original=resolve(process.argv[3]??'');if(!original.startsWith(packet+'/native-long-')||original===root)throw Error('Exact retained long input required');const result=JSON.parse(await readFile(join(original,'chain-result.json'),'utf8'));if(result.kind!=='consolidated-long-quality-chain'||!result.final_report)throw Error('Completed genuine long input required');process.env.ONEPIX_QUALITY_READ_ROOT=original;}
await mkdir(root);await writeFile(join(root,'mode.json'),JSON.stringify({mode}));const config=join(root,'observer-config.json');await writeFile(config,JSON.stringify({root,deadline_at:Date.now()+(readOnly?600000:longMode?2400000:900000),limits:readOnly?{native:1200,render:2,controlled:0,bytes:512*1024*1024}:longMode?{native:8000,render:80,controlled:40,bytes:2*1024*1024*1024}:{native:4000,render:32,controlled:20,bytes:512*1024*1024}},null,2));
process.env.ONEPIX_QUALITY_OBSERVER_CONFIG=config;process.env.ONEPIX_QUALITY_CHAIN_ROOT=root;
const preload=resolve('tests/support/creation-quality-process-observer.cjs'),observer=require(preload).install(config);let esbuild;
const sourceIdentities={};const identify=async file=>{const data=await readFile(file),mode=(await stat(file)).mode;return {sha256:createHash('sha256').update(data).digest('hex'),bytes:data.length,mode};};
try{
 esbuild=await import('esbuild');const out=join(root,'build');await mkdir(out);
 const diagnosticSources=new Map([
  [resolve('packages/application/src/resources/owner-service.ts'),['export async function resourceOwnerResult<T>(run: () => Promise<T>): Promise<ResourceResult<T>> {', '} catch (error) {']],
  [resolve('packages/persistence/src/atomic-json.ts'),['export function asStorageFailure(error: unknown): StorageFailure {', '']],
 ]),diagnosticManifest={kind:'instrumented-original-error-observation',files:{}};
 const diagnostics={name:'quality-original-error-observation',setup(build){build.onLoad({filter:/(?:owner-service|atomic-json)\.ts$/},async args=>{
  const spec=diagnosticSources.get(args.path);if(!spec)return;
  const original=await readFile(args.path,'utf8'),[start,catcher]=spec;
  if(original.split(start).length!==2)throw Error('quality_diagnostic_function_not_unique');
  const startAt=original.indexOf(start)+start.length,bodyEnd=catcher?original.indexOf('\nconst result = resourceOwnerResult;',startAt):startAt;
  if(catcher&&(bodyEnd<startAt||original.slice(startAt,bodyEnd).split(catcher).length!==2))throw Error('quality_diagnostic_catch_not_unique');
  const offset=catcher?original.indexOf(catcher,startAt)+catcher.length:startAt;
  const probe='\n try { globalThis[Symbol.for("onepix.quality.observer")]?.record({event:"original-error-before-conversion",site:'+JSON.stringify(args.path)+',name:error instanceof Error?error.name.slice(0,128):typeof error,message:error instanceof Error?error.message.slice(0,4096):"Non-Error rejection",stack:error instanceof Error?error.stack?.slice(0,8192):undefined,code:typeof error?.code==="string"?error.code.slice(0,128):undefined}); } catch {}\n';
  const contents=original.slice(0,offset)+probe+original.slice(offset),name=createHash('sha256').update(args.path).digest('hex'),dir=join(root,'diagnostic-sources');await mkdir(dir,{recursive:true});
  const before=join(dir,`${name}.original.ts`),after=join(dir,`${name}.instrumented.ts`);await writeFile(before,original);await writeFile(after,contents);
  diagnosticManifest.files[args.path]={before:{path:before,...await identify(before)},after:{path:after,...await identify(after)},insertion_offset:offset};
  return {contents,loader:'ts',resolveDir:resolve(args.path,'..')};
 });}};
 for(const file of [preload,resolve('scripts/quality/creation-quality-chain.mjs'),resolve('pnpm-lock.yaml'),config])sourceIdentities[file]=await identify(file);
 for(const [entry,name] of [['tests/visual/fixtures/creation-quality-main.ts','main'],['tests/visual/fixtures/creation-quality-utility.ts','utility'],...(longMode?[['tests/visual/fixtures/creation-quality-ui-preload.ts','ui-preload']]:[])]){
  const built=await observer.trackPromise(`build:${name}`,esbuild.build({bundle:true,entryPoints:[resolve(entry)],external:['electron'],format:'cjs',platform:'node',target:'node24',outfile:join(out,`${name}.cjs`),logLevel:'silent',sourcemap:false,metafile:true,plugins:[diagnostics]}));
  await writeFile(join(out,`${name}-metafile.json`),JSON.stringify(built.metafile,null,2));
  for(const file of Object.keys(built.metafile.inputs))sourceIdentities[resolve(file)]=await identify(resolve(file));
  sourceIdentities[join(out,`${name}.cjs`)]=await identify(join(out,`${name}.cjs`));
 }
 await writeFile(join(root,'diagnostic-source-identities.json'),JSON.stringify(diagnosticManifest,null,2));
 const {buildDocumentRuntime}=await import('../../apps/desktop/src/build/document-runtime.ts');
 await observer.trackPromise('build:document-runtime',buildDocumentRuntime(join(out,'document-runtime')));
 const workerRoot=resolve('packages/node-engine/src/render-host');
 for(const file of ['apps/desktop/src/build/document-runtime.ts', ...(await readdir(workerRoot)).filter(name=>name.endsWith('.ts')).map(name=>join(workerRoot,name))])sourceIdentities[resolve(file)]=await identify(file);
 for(const file of ['manifest.json','style-worker.mjs','canvas.cjs','canvas.node'])sourceIdentities[join(out,'document-runtime',file)]=await identify(join(out,'document-runtime',file));
 await writeFile(join(root,'build-source-identities.json'),JSON.stringify(sourceIdentities,null,2));
 if(longMode){const built=await observer.trackPromise('build:current-ui',buildQualityUi(esbuild,join(out,'current-ui')));for(const file of Object.keys(built.metafile.inputs))sourceIdentities[resolve(file)]=await identify(resolve(file));sourceIdentities[resolve('scripts/quality/creation-quality-ui-build.mjs')]=await identify(resolve('scripts/quality/creation-quality-ui-build.mjs'));await writeFile(join(root,'build-source-identities.json'),JSON.stringify(sourceIdentities,null,2));}
 await esbuild.stop();await observer.join();
 const wrapper=join(out,'entry.cjs');await writeFile(wrapper,`require(${JSON.stringify(preload)}).install(${JSON.stringify(config)});require(${JSON.stringify(join(out,'main.cjs'))});\n`);
 const {spawn}=await import('node:child_process'),electron=require('electron');const child=spawn(electron,['--force-color-profile=srgb',wrapper],{cwd:resolve('.'),env:process.env,stdio:['ignore','pipe','pipe']});
 const terminal=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
 await observer.join();observer.record({event:'electron-original-terminal',...terminal});
 const result=JSON.parse(await readFile(join(root,'chain-result.json'),'utf8'));console.log(JSON.stringify({root,terminal,result},null,2));if(terminal.code!==0||result.fatal)process.exitCode=1;
}catch(error){observer.record({event:'driver-failure',error:error.stack??String(error)});console.error(JSON.stringify({root,error:error.stack??String(error)}));process.exitCode=1;
}finally{if(esbuild)await esbuild.stop();await observer.join();observer.finish();}
