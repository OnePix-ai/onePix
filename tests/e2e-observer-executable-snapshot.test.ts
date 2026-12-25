import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {mkdtemp,readFile,realpath,rename,rm,symlink,writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {gunzipSync,gzipSync} from "node:zlib";
import {expect,it} from "vitest";

it.each(["installation","empty-children","changed-bytes","replacement","executable-alias","missing","root-alias","wrong-output","wrong-scope","wrong-path","wrong-clock","expired-clock"])("retains scoped executable snapshot boundaries: %s",async kind=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-observer-snapshot-")));
 try{
  const program=String.raw`
   const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),crypto=require('node:crypto');
   const module=process.argv[1],kind=process.argv[2],repo=process.cwd(),cache=path.join(repo,'.cache/ffmpeg',process.platform+'-'+process.arch);
   fs.mkdirSync(cache,{recursive:true});const paths=['ffmpeg','ffprobe'].map(name=>path.join(cache,name+(process.platform==='win32'?'.exe':'')));
   for(const file of paths)fs.writeFileSync(file,'original executable fixture bytes',{mode:0o755});
   const clockCase=kind.endsWith('-clock'),deadline=kind==='expired-clock'?Date.now()-1:Date.now()+1330000;
   const clock=clockCase?{scenario_started_at:deadline-1330000,deadline_at:deadline}:undefined;
   const parent=clockCase?path.join(repo,'test-results/playwright/invocation-Ab123C','e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video','fresh-mixed-12345678-1234-1234-1234-123456789abc'):path.join(repo,'test-results/playwright/invocation-Ab123C',kind==='wrong-output'?'e2e-unrelated':'e2e-product-entry-quick.el-abc-real-pipeline-output','original-12345678-1234-1234-1234-123456789abc');fs.mkdirSync(parent,{recursive:true});
   const root=fs.mkdtempSync(path.join(parent,'process-observation-')),config=path.join(repo,'config.json');
   const option={scope:kind==='wrong-scope'?'unreviewed':'original-product-entry',paths:kind==='wrong-path'?[process.execPath,paths[1]]:paths};
   if(kind==='root-alias'){fs.renameSync(root,root+'-actual');fs.symlinkSync(root+'-actual',root,'junction');}
   fs.writeFileSync(config,JSON.stringify({root,install_executable_snapshot:option,original_scenario_clock:clock,deadline_at:kind==="expired-clock"?deadline:Date.now()+30000,limits:{native:kind==='empty-children'?2:1,render:0,controlled:0,bytes:1024*1024}}));
   const install=require(module).install;
   if(['root-alias','wrong-output','wrong-scope','wrong-path','wrong-clock','expired-clock'].includes(kind))assert.throws(()=>install(config),/quality_executable_snapshot_(?:scope|alias)/);
   else{
    const api=install(config);
    if(kind==='changed-bytes')fs.writeFileSync(paths[0],'changed executable fixture bytes!');
    if(kind==='replacement'){fs.renameSync(paths[0],paths[0]+'.original');fs.copyFileSync(paths[0]+'.original',paths[0]);}
    if(kind==='executable-alias'){fs.renameSync(cache,cache+'.original');fs.mkdirSync(cache+'.other');for(const file of paths)fs.writeFileSync(path.join(cache+'.other',path.basename(file)),'untrusted replacement');fs.symlinkSync(cache+'.other',cache,'junction');}
    if(kind==='missing')fs.unlinkSync(paths[0]);
    if(!['installation','empty-children'].includes(kind))assert.throws(()=>require('node:child_process').spawn(paths[0],[]),/quality_executable_snapshot_changed/);
    (async()=>{
     if(kind==='empty-children'){const env={...process.env};delete env.NO_COLOR;delete env.FORCE_COLOR;const exec=require('node:util').promisify(require('node:child_process').execFile);for(let i=0;i<2;i++){const r=await exec(process.execPath,['-e','process.exit(0)'],{env});assert.equal(r.stdout,'');assert.equal(r.stderr,'');}}
     await api.join();api.finish();api.dispose();
     const read=require(path.join(path.dirname(module),'observer-jsonl.cjs')).readOriginalJournal;
     const rows=read(path.join(root,'originals-'+process.pid+'-0.jsonl')).bytes.toString().trim().split('\n').map(JSON.parse);
     const snapshots=rows.filter(row=>row.event==='executable-install-snapshot');assert.equal(snapshots.length,2);assert.ok(snapshots.every(row=>row.identity_scope==='install_snapshot_stat_version'&&row.sha256===crypto.createHash('sha256').update('original executable fixture bytes').digest('hex')));assert.equal(rows.filter(row=>row.event==='launch').length,kind==='empty-children'?2:0);
     if(kind==='empty-children'){const empty=rows.filter(row=>row.event==='stdio-finished');assert.equal(empty.length,4);assert.ok(empty.every(row=>row.raw_bytes===0&&row.chunks===1));assert.equal(new Set(empty.map(row=>row.file)).size,1);}
     console.log('PASS');
    })().catch(error=>{console.error(error);process.exitCode=1;});
   }
  `;
  const result=await promisify(execFile)(process.execPath,["-e",program,resolve("tests/e2e/fixtures/product-entry-process-observer.cjs"),kind],{cwd:root,env:{...process.env,ONEPIX_QUALITY_OBSERVER_CONFIG:"",ONEPIX_PRODUCT_ENTRY_OBSERVER:""},timeout:10000,maxBuffer:65536});
  if(["installation","empty-children","changed-bytes","replacement","executable-alias","missing"].includes(kind))expect(result.stdout).toContain("PASS");
 }finally{await rm(root,{recursive:true,force:true});}
});

it.each(["unchanged","nonempty","zero-data","corrupt","missing","alias","parent-alias"])("retains exact shared empty stdio evidence: %s",async kind=>{
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-observer-empty-")));
 try{
  const file=join(root,"empty.bin.gz"),stored=gzipSync(Buffer.alloc(0));
  await writeFile(file,stored);
  const shared=Object.freeze({file,stored_bytes:stored.length,stored_sha256:createHash("sha256").update(stored).digest("hex")});
  const records:Array<Record<string,unknown>>=[];
  const {createOriginalStdioCapture}=createRequire(import.meta.url)("./e2e/fixtures/product-entry-process-observer.cjs");
  const capture=createOriginalStdioCapture(root,"child","stdout",(row:Record<string,unknown>)=>records.push(row),shared);
  if(kind==="corrupt")await writeFile(file,gzipSync(Buffer.from("changed")));
  if(kind==="missing")await rm(file);
  if(kind==="alias"){await rename(file,file+".original");await symlink(file+".original",file);}
  if(kind==="parent-alias"){await rename(root,root+".original");await symlink(root+".original",root,"junction");}
  if(["corrupt","missing","alias","parent-alias"].includes(kind)){
   expect(()=>capture.finish()).toThrow();expect(records).toEqual([]);expect(()=>capture.finish()).toThrow();
  }else{
   if(kind==="nonempty")capture.write(Buffer.from("actual child output"));
   if(kind==="zero-data")capture.write(Buffer.alloc(0));
   capture.finish();capture.finish();
   expect(records.map(row=>row.event)).toEqual(["stdio","stdio-finished"]);
   const result=records[1]!;
   expect(result.file).toBe(kind==="unchanged"?file:join(root,"child-stdout.bin.gz"));
   const bytes=await readFile(result.file as string);
   expect(gunzipSync(bytes).toString()).toBe(kind==="nonempty"?"actual child output":"");
   expect(result.stored_sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
   expect(result.raw_bytes).toBe(kind==="nonempty"?19:0);
   expect(await readFile(file)).toEqual(stored);
   expect(existsSync(join(root,"child-stdout.bin.gz"))).toBe(kind!=="unchanged");
  }
 }finally{await rm(root,{recursive:true,force:true});await rm(root+".original",{recursive:true,force:true});}
});
