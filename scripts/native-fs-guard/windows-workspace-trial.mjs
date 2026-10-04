// Test-only Windows execution route. It never installs, signs, packages, publishes or calls providers.
import {runOriginalProcess,drainOriginalProcesses} from './windows-workspace-process.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,lstat,readdir} from 'node:fs/promises';
import {resolve,join,isAbsolute} from 'node:path';
import {release,version} from 'node:os';
import {loadNativeFsGuardPolicy,nativeFsGuardSourceSha256} from './manifest.mjs';
const values=process.argv.slice(2);if(values.length!==8||values[0]!=='--output'||values[2]!=='--cargo'||values[4]!=='--rustc'||values[6]!=='--executor')throw Error('usage: --output NEW_ABSOLUTE_DIRECTORY --cargo ABSOLUTE_CARGO_EXE --rustc ABSOLUTE_RUSTC_EXE --executor ABSOLUTE_JOB_EXECUTOR_EXE');
const output=values[1],cargo=values[3],rustc=values[5],executor=values[7];for(const value of [output,cargo,rustc,executor])if(!isAbsolute(value))throw Error('explicit absolute prerequisite paths required');
await mkdir(output,{recursive:false});const fixture=join(output,'fixtures');await mkdir(fixture);const started=Date.now(),deadline=started+600000;
const write=(name,value)=>writeFile(join(output,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
await write('launch.json',{schema_version:1,id:randomUUID(),cwd:process.cwd(),argv:process.argv,platform:process.platform,arch:process.arch,os_release:release(),os_version:version(),node:process.version,source_ref:process.env.GITHUB_SHA??null,limits:{milliseconds:600000,owned_bytes:2147483648,native_launches:6000,render_jobs:0,paid_calls:0},prerequisites:'existing Node 24/25, pnpm dependencies, pinned Rust 1.85.1 MSVC toolchain/SDK/offline crates, reviewed FFmpeg development cache for actual shared startup, fixed local NTFS, symlink privilege; no missing prerequisite is PASS',release_evidence:false});
let sequence=0,failed=false,hostFacts,deadlineReached=false;
const before={};async function preserveBefore(path){let stat;try{stat=await lstat(path);}catch(error){if(error.code==='ENOENT'){before[path]={present:false};return;}throw error;}if(stat.isSymbolicLink())throw Error('build output symlink refused');if(stat.isDirectory()){before[path]={present:true,directory:true,mode:stat.mode&0o7777};for(const name of await readdir(path))await preserveBefore(join(path,name));}else if(stat.isFile()){const bytes=await readFile(path),sha256=digest(bytes);const store=join(output,'before-bytes');await mkdir(store,{recursive:true});try{await writeFile(join(store,sha256),bytes,{flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}before[path]={present:true,bytes:bytes.length,mode:stat.mode&0o7777,sha256};}}
const sources={};async function inventory(path){const stat=await lstat(path);if(stat.isSymbolicLink()){sources[path]={symlink:true};return;}if(stat.isDirectory()){for(const name of await readdir(path)){if(['node_modules','target','dist','out','build','.cache','.git','.superpowers'].includes(name))continue;await inventory(join(path,name));}}else if(stat.isFile()){const bytes=await readFile(path);sources[path]={sha256:digest(bytes),bytes:bytes.length,mode:stat.mode&0o7777};}}
async function ownedBytes(){let total=0;async function walk(path){for(const entry of await readdir(path,{withFileTypes:true})){const file=join(path,entry.name);if(entry.isDirectory())await walk(file);else if(entry.isFile())total+=(await lstat(file)).size;}}await walk(output);return total;}
async function run(name,command,argv,extraEnv={},seconds=120){
 if(deadlineReached||Date.now()>=deadline)throw Error('trial deadline');if(await ownedBytes()>2147483648)throw Error('owned byte limit');
 const prefix=`${String(++sequence).padStart(3,'0')}-${name}`,remaining=Math.max(1,Math.min(seconds*1000,deadline-Date.now()));
 const env={...process.env,CARGO_NET_OFFLINE:'true',RUSTC:rustc,TMPDIR:fixture,TMP:fixture,TEMP:fixture,...extraEnv};
 const config=join(output,`${prefix}-job-config.json`),jobReceipt=join(output,`${prefix}-job-receipt.json`);
 await write(`${prefix}-launch.json`,{command,argv,executor,cwd:process.cwd(),limit_ms:remaining,fixture_root:fixture,source_inventory:'source-inventory.json'});
 await writeFile(config,JSON.stringify({command,args:argv,cwd:process.cwd(),work_ms:remaining,cleanup_ms:8000,receipt:jobReceipt})+'\n',{flag:'wx'});
 const receipt=await runOriginalProcess({command:executor,args:[config],cwd:process.cwd(),env,workMs:remaining,cleanupMs:10000,prefix:join(output,prefix)});
 let containment;try{containment=JSON.parse(await readFile(jobReceipt,'utf8'));}catch(error){await write(`${prefix}-containment-unknown.json`,{error:String(error),original_receipt_missing:true});}
 if(receipt.timedOut||receipt.unknown)deadlineReached=true;
 if(receipt.close?.code!==0||receipt.timedOut||receipt.overflow||receipt.error||!containment||containment.unknown||containment.error||!containment.assigned_before_resume||containment.atomic_job_assignment!=="PROC_THREAD_ATTRIBUTE_JOB_LIST"||!containment.job_zero_observed||!containment.original_exit_observed||containment.original_exit_code!==0||!containment.stdout?.eof||!containment.stderr?.eof)throw Error(`${name} failed or UNKNOWN; original outputs preserved; no next action`);
 return readFile(join(output,prefix+'.stdout.log'),'utf8');
}

try{
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('actual win32-x64 required; other platforms are not Windows evidence');
 if(!/^(24|25)\./.test(process.versions.node))throw Error('Node 24/25 prerequisite missing');
 for(const path of ['packages','apps','native','scripts','resources','tests','.github/workflows/windows-native-workspace-test.yml','package.json','pnpm-lock.yaml','vitest.config.ts'])await inventory(path);await write('source-inventory.json',sources);
 await write('executor.json',{path:executor,sha256:digest(await readFile(executor)),source:'scripts/native-fs-guard/windows-job-executor.cs',source_sha256:digest(await readFile('scripts/native-fs-guard/windows-job-executor.cs')),containment:'original atomically Job-assigned at suspended creation before resume; KILL_ON_JOB_CLOSE; no breakaway; independent terminal deadline',windows_execution_proof:false});
 const policy=await loadNativeFsGuardPolicy();const source=await nativeFsGuardSourceSha256(process.cwd(),policy);if(source!==policy.reviewed_source_sha256)throw Error('current development source/policy mismatch');await write('native-source.json',{policy,source_sha256:source,independent_acceptance:false});
 const compiler=await run('rust-version',rustc,['--version']);if(!compiler.startsWith('rustc 1.85.1 '))throw Error('pinned installed compiler mismatch');await run('cargo-version',cargo,['--version']);
 const powershell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const facts=await run('host-facts',powershell,['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop'; $p=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()); [pscustomobject]@{ Elevated=$p.IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator); OS=[Environment]::OSVersion.VersionString; Volume=(Get-Volume -DriveLetter '${resolve(fixture)[0]}').FileSystem; DeveloperMode=(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock' -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense } | ConvertTo-Json -Compress`]);
 hostFacts=JSON.parse(facts);if(hostFacts.Volume!=='NTFS')throw Error('actual fixed local NTFS prerequisite required');
 await run('original-job-descendant',process.execPath,['scripts/native-fs-guard/windows-workspace-job-causal.mjs',executor],{},30);
 for(const path of ['.cache/native-fs-guard/win32-x64','native/onepix-fs-guard/target'])await preserveBefore(path);await write('build-output-before.json',before);
 await run('native-tests',cargo,['test','--locked','--offline','--manifest-path','native/onepix-fs-guard/Cargo.toml','--target','x86_64-pc-windows-msvc','--lib','--test','windows_native','--test','source','--test','protocol','--test','record','--test','workspace','--test','publication','--','--test-threads=1','--nocapture'],{CARGO_TARGET_DIR:join(output,'cargo-target')},600);
 await run('current-native-build',process.execPath,['scripts/native-fs-guard/windows-workspace-build.mjs',cargo,rustc,join(output,'native-binary.json')],{},600);
 const built=JSON.parse(await readFile(join(output,'native-binary.json'),'utf8'));await mkdir(join(output,'native-runtime'));for(const [name,path] of [['onepix-fs-guard.exe',built.binaryPath],['manifest.json',built.manifestPath],['test-job-executor.exe',executor]]){const bytes=await readFile(path);if(bytes.length>16777216)throw Error('runtime artifact exceeds bound');await writeFile(join(output,'native-runtime',name),bytes,{flag:'wx'});} 
 const observer=resolve('scripts/native-fs-guard/windows-workspace-observer.mjs');
 await run('main-chain',process.execPath,['--import',observer,'scripts/native-fs-guard/windows-workspace-test.mjs','.*','apps/desktop/test/main/windows-native-local-chain.test.ts','apps/desktop/test/native-workspace-client.test.ts','apps/desktop/test/main/windows-native-workspace-host.test.ts','packages/persistence/test/native-publication-observations.test.ts','packages/persistence/test/native-global-root-loss.test.ts','apps/desktop/test/project-output-publisher.test.ts'],{NODE_OPTIONS:`--import=${observer}`,ONEPIX_WINDOWS_NATIVE_TRIAL_TRACE:join(output,'children.jsonl')});
 await run('shared-node-cli',process.execPath,['--experimental-transform-types','--import',resolve('scripts/register-typescript-relative-loader.mjs'),'--import',observer,'scripts/native-fs-guard/windows-workspace-entries.mjs'],{NODE_OPTIONS:`--import=${observer}`,ONEPIX_WINDOWS_NATIVE_TRIAL_TRACE:join(output,'children.jsonl')});
 const trace=(await readFile(join(output,'children.jsonl'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);const native=trace.filter(item=>item.event==='spawn'&&String(item.command).includes('onepix-fs-guard')).length;
 if(native>6000||trace.some(item=>item.event==='process-exit'&&item.open_children?.length)||await ownedBytes()>2147483648)throw Error('unsettled child or evidence budget');
 await write('result.json',{status:'not-accepted-matrix-incomplete',development_tests_completed:true,windows_runtime:true,host_facts:hostFacts,ordinary_privilege_proven:hostFacts.Elevated===false,missing_matrix:['second real local NTFS volume cross-volume trial','ordinary user proof when host is elevated','actual Electron GUI entry on Windows'],source_sha256:source,native_launches:native,elapsed_ms:Date.now()-started,owned_bytes:await ownedBytes(),acceptance:'requires independent review of literal NTFS, privilege, fault and original-close evidence; not release evidence'});
 // The first route intentionally returns nonzero while actual required matrix
 // evidence is missing. Hosted administrator success cannot stand in for an
 // ordinary-user run or a second real NTFS volume.
 process.exitCode=1;
}catch(error){failed=true;await write('unknown-or-failed.json',{status:'not-accepted',error:String(error),elapsed_ms:Date.now()-started,original_outputs_preserved:true});console.error(String(error));process.exitCode=1;}

finally{
 const cleanup=await drainOriginalProcesses(0);
 await write('cleanup.json',{...cleanup,unknown:cleanup.missing.length>0,additional_grace_ms:0,note:'Original per-command 10s cleanup already elapsed if terminal UNKNOWN; no recovery or new effects during cleanup.'});
 if(cleanup.missing.length){process.exitCode=1;process.exit(1);}
}
