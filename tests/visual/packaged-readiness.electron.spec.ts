import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {createRequire} from "node:module";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {test,expect} from "@playwright/test";
import {build} from "vite";
import {PNG} from "pngjs";
import {FfmpegRuntimeResolver} from "@onepix/media/node";
import {bundleElectronFixture} from "../support/electron-fixture-launch.js";
const launch=promisify(execFile),root=resolve(".");
test("renders constant-content admitted creation frames with two exact packaged Style choices",async({},info)=>{
 // The original Electron child may use 240s; two independent frame decodes admit 60s each.
 test.setTimeout(480000);
 const main=info.outputPath("main.cjs"),host=info.outputPath("host"),managed=info.outputPath("managed"),output=info.outputPath("output");
 await mkdir(managed,{recursive:true});await mkdir(output,{recursive:true});
 await bundleElectronFixture({entryPath:join(root,"tests/visual/fixtures/template-visual-electron-main.ts"),outputPath:main});
 await build({configFile:false,logLevel:"silent",base:"./",root:join(root,"apps/desktop/src/render-window"),build:{outDir:host,emptyOutDir:true,assetsDir:".",cssCodeSplit:false,rollupOptions:{input:join(root,"apps/desktop/src/render-window/index.html"),output:{entryFileNames:"host.js",chunkFileNames:"[name].js",assetFileNames:asset=>asset.names.some(name=>name.endsWith(".css"))?"host.css":"[name][extname]"}}}});
 const resultFile=join(output,"result.json"),electron=createRequire(import.meta.url)("electron") as string;
 const argv=["--force-color-profile=srgb",main,resultFile,host,join(root,"resources"),output];
 await writeFile(info.outputPath("original-launch.json"),JSON.stringify({executable:electron,argv,timeout_ms:240000},null,2));
 let failure:unknown;
 const original=launch(electron,argv,{timeout:240000,maxBuffer:262144,env:{...process.env,ONEPIX_FULL_PIPELINE_FIXTURE:"1",ONEPIX_PACKAGED_STYLE_PAIR:"1",ONEPIX_VISUAL_MANAGED_ROOT:managed}}),child=original.child;
 await writeFile(info.outputPath("original-child.json"),JSON.stringify({pid:child.pid,executable:child.spawnfile,argv:child.spawnargs},null,2));
 try{await original;}catch(error){failure=error;await writeFile(info.outputPath("original-launch-failure.txt"),String(error));}finally{await writeFile(info.outputPath("original-child-terminal.json"),JSON.stringify({pid:child.pid,exit_code:child.exitCode,signal:child.signalCode,original_promise_settled:true},null,2));}
 const result=JSON.parse(await readFile(resultFile,"utf8").catch(error=>{throw failure??error;}));
 expect(result.fatal,String(failure??"")).toBeUndefined();expect(failure).toBeUndefined();
 const pair=result.fullPipeline.summaries;
 expect(pair.map((item:any)=>item.kind)).toEqual(["style-neutral","style-editorial"]);
 for(const item of pair){expect(item.completed).toBe("completed");expect(item.admission.source.kind).toBe("direct");expect(item.origin.kind).toBe("creation");expect(item.confirmations).toBe(0);expect(item.source_preserved).toBe(true);expect(item.source_audio_preserved).toBe(true);expect(item.music_preserved).toBe(true);expect(item.styles).toHaveLength(1);expect(item.styles[0]).toEqual(item.admission.request.input.authoring.style);}
 const prepared=result.fullPipeline.creatorPreparations;
 expect(prepared.filter((item:any)=>item.trigger.ref.kind==="style").map((item:any)=>item.trigger.ref)).toEqual(pair.map((item:any)=>item.styles[0]));
 for(const item of pair){expect(item.admission.resource_selection_intent).toBeDefined();expect(prepared.some((entry:any)=>entry.trigger.owner.operation_id===item.admission.operation_id&&entry.trigger.owner.identity_digest===item.admission.identity_digest)).toBe(true);}
 const first=pair[0],second=pair[1];
 expect(first.styles[0].id).toBe("onepix-neutral");expect(second.styles[0].id).toBe("onepix.1080x1920.image-default");
 const normalize=(value:any):any=>Array.isArray(value)?value.map(normalize):value&&typeof value==="object"?value.task_id&&value.digest&&value.schema_version===1?{schema_version:1,digest:value.digest}:Object.fromEntries(Object.entries(value).filter(([key])=>key!=="style").map(([key,item])=>[key,normalize(item)])):value;
 expect(normalize(first.admission.request.input)).toEqual(normalize(second.admission.request.input));
 expect(first.document.brief).toEqual(second.document.brief);
 const content=(item:any)=>item.document.shots.map((shot:any)=>({id:shot.id,intent:shot.intent,caption:shot.caption,duration_frames:shot.duration_frames,locked:shot.locked}));
 expect(content(first)).toEqual(content(second));
 expect(first.document.artifacts.map((item:any)=>({kind:item.kind,digest:item.digest}))).toEqual(second.document.artifacts.map((item:any)=>({kind:item.kind,digest:item.digest})));
 const runtime=await new FfmpegRuntimeResolver().resolve({isPackaged:false,repositoryRoot:root}),decoded=[];
 for(const item of pair){const frame=join(output,`${item.kind}-frame0.png`),args=["-hide_banner","-loglevel","error","-i",join(output,`${item.kind}.mp4`),"-frames:v","1",frame];await writeFile(join(output,`${item.kind}-decode-argv.json`),JSON.stringify({executable:runtime.ffmpegPath,argv:args,timepoint:{frame:0,fps:30}},null,2));await launch(runtime.ffmpegPath,args,{timeout:60000,maxBuffer:262144});decoded.push(PNG.sync.read(await readFile(frame)));}
 expect(decoded[0]!.width).toBe(1080);expect(decoded[0]!.height).toBe(1920);expect(decoded[1]!.width).toBe(decoded[0]!.width);expect(decoded[1]!.height).toBe(decoded[0]!.height);
 let changed=0,total=0;const regions=[0,0,0];
 for(let pixel=0;pixel<1080*1920;pixel++){let difference=0;for(let channel=0;channel<3;channel++)difference+=Math.abs(decoded[0]!.data[pixel*4+channel]!-decoded[1]!.data[pixel*4+channel]!);total+=difference;if(difference>48){changed++;regions[Math.min(2,Math.floor(pixel/1080/640))]!++;}}
 expect(changed).toBeGreaterThan(1000);
 expect(result.diagnostics.network).toEqual([]);expect(result.diagnostics.protocol).toEqual([]);
 await writeFile(join(output,"actual-pixel-comparison.json"),JSON.stringify({first:{style:first.styles[0],admission:first.admission,owner:first.owner_record.id,execution:first.execution},second:{style:second.styles[0],admission:second.admission,owner:second.owner_record.id,execution:second.execution},creator_preparations:prepared,constant_inputs:normalize(first.admission.request.input),same_content:content(first),timepoint:{frame:0,fps:30},width:1080,height:1920,changed_pixels_rgb_sum_over_48:changed,changed_pixels_by_vertical_third:regions,mean_absolute_rgb_difference:total/(1080*1920*3),render_boundary:"Fresh Electron RenderWindowPool DOM captures, production Access preparation after genuine original direct admissions, shared deterministic media kernel; provider text/vision fixture responses are substituted."},null,2));
});
