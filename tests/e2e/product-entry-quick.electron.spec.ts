import {PNG} from "pngjs";
import {pipelineRunCompositionRecordSchema,pipelineRunCompositionPublicationSchema,standardInputSchema} from "@onepix/application";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import {exerciseOriginalDigitalHuman} from "./fixtures/product-entry-digital-human.js";
import {roughCutMaintenanceMessage} from "./fixtures/product-entry-roughcut.js";
import {readJsonl} from "./fixtures/product-entry-jsonl.cjs";
import {randomUUID,createHash} from "node:crypto";
import {mkdir,readFile,writeFile,appendFile,readdir} from "node:fs/promises";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {_electron,expect,test,type ElectronApplication} from "@playwright/test";
import {taskIdSchema,taskSessionIdSchema,resourceRefSchema,artifactRecordSchema,artifactRefSchema} from "@onepix/domain";
import {onePixElectronArgs} from "./support/onepix-electron-launch.js";
import {listenProductEntryPipelineModel} from "./fixtures/product-entry-pipeline-model.js";
import {originalMediaCheckpoint} from "./support/product-entry-recovery.js";
const {selectedTestTimeout,roughCutObservationMs,roughCutReviewSnapshot}=createRequire(import.meta.url)("./fixtures/product-entry-observation-scope.cjs") as {selectedTestTimeout:(scenario:string,maintenance:string)=>number;roughCutObservationMs:number;roughCutReviewSnapshot:(detail:TaskSessionDetailViewV1)=>TaskSessionDetailViewV1|undefined};
const root=resolve("."),electron=createRequire(import.meta.url)("electron") as string;
const scenario=process.env.ONEPIX_PIPELINE_ENTRY??"quick";
const recovery=process.env.ONEPIX_ENTRY_RECOVERY==="1";
const interactiveMaintenance=process.env.ONEPIX_INTERACTIVE_MAINTENANCE??"resource-files";
if(!["resource-files","research"].includes(interactiveMaintenance))throw Error("Exact bounded interactive maintenance group required");
if(!["quick","plan","direct","interactive","dh-script"].includes(scenario))throw Error("Unknown original pipeline entry");
test(scenario==="dh-script"?"original digital-human Product form binds SCRIPT to its actual task and accounting":`original ${scenario} form persists its session and plays the real pipeline output`,async({},info)=>{
 test.setTimeout(selectedTestTimeout(scenario,interactiveMaintenance));
 const owned=info.outputPath(`original-${randomUUID()}`),profile=join(owned,"profile"),ipc=join(owned,"ipc.jsonl");await mkdir(profile,{recursive:true});
 const model=await listenProductEntryPipelineModel(join(owned,"model.jsonl"));let app:ElectronApplication|undefined;
 const save=(name:string,value:unknown)=>writeFile(join(owned,`${name}.json`),JSON.stringify(value,null,2));
 const captureBindings=async()=>{const bindings=(await readFile(join(profile,"home/.onepix/cache/product-entry-runtime-bindings.jsonl"),"utf8")).trim().split("\n").map(line=>JSON.parse(line));expect(bindings.at(-1)).toMatchObject({metadata_failure_fixture:false,local_task_fixtures:false,provider_tasks_enabled:true,lookup_task_store_is_original:true,lookup_event_store_is_original:true});await save("before-entry-bindings",{bindings,mainBindings:(await readFile(join(profile,"home/.onepix/cache/product-entry-main-runtime-bindings.jsonl"),"utf8")).trim().split("\n").map(line=>JSON.parse(line)),endpoint:model.origin});};
 try{
  app=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(value=>value.endsWith("onepix-home-electron-main.cjs")?join(root,"tests/e2e/fixtures/product-entry-electron-main.cjs"):value),chromiumSandbox:true,cwd:root,executablePath:electron,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES:"1",ONEPIX_PRODUCT_ENTRY_IPC:ipc,ONEPIX_PRODUCT_ENTRY_ASSEMBLY_DIAGNOSTIC:"1",...(scenario==="interactive"?{ONEPIX_PRODUCT_ENTRY_RESEARCH_ORIGIN:model.origin}:{}),...(scenario!=="quick"?{ONEPIX_PRODUCT_ENTRY_MEDIA_ORIGIN:model.origin}:{})},timeout:20000});
  const page=await app.firstWindow({ timeout: 90_000 });await page.waitForLoadState("domcontentloaded");const snapshot=async(name:string,width:number)=>{await page.setViewportSize({width,height:800});const geometry=await page.evaluate(()=>({clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,innerWidth,innerHeight,outerWidth,outerHeight,devicePixelRatio,visible_buttons:[...document.querySelectorAll("button")].filter(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0).length}));expect(geometry.clientWidth).toBe(width);expect(geometry.scrollWidth).toBeLessThanOrEqual(width);expect(geometry.visible_buttons).toBeGreaterThan(0);const png=await page.screenshot({path:join(owned,`${name}-${width}.png`),fullPage:true,scale:"css"});expect(PNG.sync.read(png).width).toBe(width);await save(`${name}-${width}-geometry`,{...geometry,viewport:page.viewportSize(),screenshot_scale:"css",scope:"Actual responsive rendered viewport, not native-window resize"});};app.process().stderr?.on("data",data=>{void appendFile(join(owned,"app-stderr.log"),data);});
  await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:20000}).toBe(true);
  await page.getByTestId("configuration-nav").getByRole("button",{name:/^(Settings|设置)$/u}).click();await page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u }).selectOption("en-US");
  const provider=await page.evaluate(async origin=>{const p=await window.onePix.providers.create({alias:"Entry pipeline text",template_id:"ollama"});await window.onePix.providers.update({profile_id:p.profile_id,enabled:true,endpoint:{origin},model_ids:["entry-model"]});await window.onePix.providers.setDefault({capability:"text",model_id:"entry-model",profile_id:p.profile_id});return p.profile_id;},model.origin);
  if(!["quick","dh-script"].includes(scenario))await page.evaluate(async()=>{const image=await window.onePix.providers.create({alias:"Owned controlled image",template_id:"openai-image"});await window.onePix.providers.setCredential(image.profile_id,{kind:"bearer",secret:"controlled-local-fixture-only"});await window.onePix.providers.update({profile_id:image.profile_id,enabled:true});});
  if(scenario==="interactive")await page.evaluate(async()=>{const api=window.onePix.searchConnectors;if(!api)throw Error("Actual search settings unavailable");await api.setCredential("tavily","synthetic-local-fixture-only");await api.setEnabled("tavily",true);await api.setPrimary("tavily");});
  await page.locator(".new-task-button").click();
  if(scenario==="dh-script"){await captureBindings();await exerciseOriginalDigitalHuman({page,app,profile,owned,ipc,origin:model.origin,textProfile:provider,calls:model.calls});await save("digital-human-independent-scope",{scope:"Fresh original Product form/task.start/DH SCRIPT/current-task accounting; original downstream failure preserved, no completed DH video. Direct02 video/policy/eight-file evidence remains its original literal failed command",model_calls:model.calls});return;}
  if(scenario==="quick"){
  await page.getByRole("switch",{name:"Manual parameters",exact:true}).click();
  await expect(page.getByRole("button",{name:"Create",exact:true})).toBeEnabled({timeout:20000});
  await page.getByRole("combobox",{name:"Script provider",exact:true}).selectOption(JSON.stringify([provider,"ollama","entry-model",null]));
  await page.getByRole("combobox",{name:"Visual workflow",exact:true}).selectOption(JSON.stringify(["provider_profile_00000000000000000000000000","deterministic","fixture",null]));
  await page.getByRole("spinbutton",{name:"Scenes",exact:true}).fill("1");await page.getByRole("textbox",{name:"Script",exact:true}).fill("Create a short source-preserving video with one scene and a useful next step.");
  }else if(scenario==="interactive"){
   await page.locator('.new-agent-task-composer select:has(option[value="interactive"])').selectOption("interactive");await expect(page.getByRole("checkbox",{name:"Explore",exact:true})).toBeChecked();await expect(page.getByRole("checkbox",{name:"Limit research cost",exact:true})).toHaveCount(0);await page.locator("#new-agent-task-message").fill("Create a silent portrait source-preserving video. Review the script before any media, then let me review the actual storyboard before final generation.");
  }else if(scenario==="direct"){await page.locator('.new-agent-task-composer select:has(option[value="direct"])').selectOption("direct");await page.locator("#new-agent-task-message").fill("Create a short silent portrait 1080 by 1920 video with one scene and no narration. Generate it now within my selected direct policy.");}
  else await page.locator("#new-agent-task-message").fill("Create a short silent portrait 1080 by 1920 onePix brand video with one scene and no narration. Show the original brand icon and a source-checking next step. I will review the exact plan before generation.");
  await captureBindings();
  for(const width of [1280,860])await snapshot("quick-form",width);
  await page.setViewportSize({width:1280,height:800});
  await page.setViewportSize({width:1280,height:800});
  if(scenario==="quick")await page.getByRole("button",{name:"Create",exact:true}).click();
  else if(scenario==="interactive"){
   await page.getByRole("button",{name:"Start",exact:true}).click();await expect(page.locator(".task-session-route")).toBeVisible({timeout:90000});
   const entries=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line)),id=taskSessionIdSchema.parse(entries.find(row=>row.event==="request"&&row.channel==="task-session:create-agent")?.request.task_session_id);
   for(const stage of ["brief","research","script"]){await expect.poll(async()=>(await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id)).creation?.pending_review?.stage,{timeout:90000,intervals:[2000,5000]}).toBe(stage);if(stage==="script"){expect(model.calls.filter(row=>row.operation.startsWith("STANDARD_")||row.operation==="OPENAI_IMAGE_GENERATE")).toHaveLength(0);await save("exact-script-before-media",await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id));}if(!await page.getByRole("dialog").count())await page.getByRole("button",{name:/^(?:View Current work|查看当前作品)/}).click();await page.getByRole("dialog").getByRole("button",{name:"Confirm this version and continue",exact:true}).click();if(await page.getByRole("dialog").count())await page.getByRole("dialog").getByRole("button",{name:/^(?:Close|关闭)$/u}).click();}
  }
  else if(scenario==="direct"){await page.getByRole("button",{name:"Start",exact:true}).click();await expect(page.locator(".task-session-route")).toBeVisible({timeout:90000});}
  else{
   await page.getByRole("button",{name:"Start",exact:true}).click();
   await expect(page.locator(".task-session-route")).toBeVisible({timeout:90000});
   const requests=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line));
   const id=taskSessionIdSchema.parse(requests.find(row=>row.event==="request"&&row.channel==="task-session:create-agent")?.request.task_session_id);
   const detail=()=>page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
   await page.getByRole("button",{name:"View Plan review",exact:true}).click({timeout:90000});await expect(page.getByRole("dialog").getByRole("button",{name:"Approve generation",exact:true})).toBeVisible({timeout:90000});
   const first=await detail();await save("plan-original",first);expect(first.plan).toBeDefined();expect(first.runs).toHaveLength(0);expect(model.calls.filter(call=>call.operation.startsWith("STANDARD_"))).toHaveLength(0);
   await page.screenshot({path:join(owned,"plan-original.png"),fullPage:true});
   await page.getByRole("dialog").getByRole("button",{name:"Revise",exact:true}).click();await expect(page.getByText("Describe what to change, then start to generate a revised plan.",{exact:true})).toBeVisible({timeout:30000});
   await page.locator("#task-session-message").fill("Change the ending to a concrete source-checking step and use a documentary tone.");await page.getByRole("button",{name:"Start",exact:true}).click();
   await expect.poll(async()=>(await detail()).plan?.bundle_digest,{timeout:90000,intervals:[2000,5000]}).not.toBe(first.plan!.bundle_digest);
   await page.getByRole("button",{name:"View Plan review",exact:true}).click({timeout:90000});await expect(page.getByRole("dialog").getByRole("button",{name:"Approve generation",exact:true})).toBeVisible({timeout:90000});
   const revised=await detail();expect(revised.plan).toBeDefined();expect(revised.plan!.bundle_digest).not.toBe(first.plan!.bundle_digest);expect(revised.plan!.context_digest).not.toBe(first.plan!.context_digest);expect(revised.revision).toBeGreaterThan(first.revision);expect(revised.plan!.steps[0]!.description).toContain("documentary tone");expect(revised.runs).toHaveLength(0);
   const plans=model.calls.filter(call=>call.operation==="EXACT_PLAN");expect(plans).toHaveLength(2);expect(JSON.parse(plans[1]!.content).execution_request.input.text).toContain("documentary tone");expect(model.calls.filter(call=>call.operation.startsWith("STANDARD_"))).toHaveLength(0);await save("plan-revised",revised);
   for(const width of [1280,860])await snapshot("plan-revised",width);
   await page.setViewportSize({width:1280,height:800});
   await page.setViewportSize({width:1280,height:800});await page.getByRole("dialog").getByRole("button",{name:"Approve generation",exact:true}).click();
  }
  // The manual form publishes its first run after cold resource preparation.
  await expect(page.locator(".task-run-panel")).toBeVisible({timeout:scenario==="quick"?180000:90000});
  if(scenario==="interactive"){
   const entries=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line)),id=taskSessionIdSchema.parse(entries.find(row=>row.event==="request"&&row.channel==="task-session:create-agent")?.request.task_session_id),detail=()=>page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
   let before:TaskSessionDetailViewV1|undefined;
   await expect.poll(async()=>{before=roughCutReviewSnapshot(await detail());return before!==undefined;},{timeout:roughCutObservationMs,intervals:[2000,5000]}).toBe(true);
   if(!before)throw Error("Original coherent rough-cut observation missing");await save("rough-cut-original-review",before);expect(before.runs.at(-1)?.status).toBe("awaiting_review");expect(model.calls.filter(row=>row.operation==="OPENAI_IMAGE_GENERATE")).toHaveLength(0);
   if(!await page.getByRole("dialog").count())await page.getByRole("button",{name:/^(?:View Current work|查看当前作品)/}).click();const section=page.getByRole("region",{name:"Stage rough-cut preview"});await section.locator("summary").click();const preview=section.locator("video");await expect(preview).toBeVisible();const playback=await preview.evaluate(async element=>{const v=element as HTMLVideoElement;v.muted=true;await v.play();const before=v.currentTime;await new Promise(resolve=>setTimeout(resolve,500));v.pause();return {before,after:v.currentTime,duration:v.duration,error:v.error?.code??null,src:v.currentSrc};});expect(playback.error).toBeNull();expect(playback.after).toBeGreaterThan(playback.before);await save("rough-cut-preview-playback",playback);
   if(await page.getByRole("dialog").count())await page.getByRole("dialog").getByRole("button",{name:/^(?:Close|关闭)$/u}).click();
   if(interactiveMaintenance==="resource-files"){
   await page.locator("#task-session-message").fill(roughCutMaintenanceMessage);await page.getByRole("button",{name:"Start",exact:true}).click();await expect(page.getByText(`Rough-cut maintenance complete. I read the resource and file: ${model.roughcut.text.trim()} The original pipeline command, work and pending review remain unchanged.`,{exact:true})).toBeVisible({timeout:300000});
   const after=await detail();expect(after.creation_document).toEqual(before.creation_document);expect(after.creation?.pending_review).toEqual(before.creation?.pending_review);expect(after.runs).toEqual(before.runs);expect(await readFile(join(profile,"home/.onepix/data/workspace",model.roughcut.path),"utf8")).toBe(model.roughcut.text);await save("rough-cut-maintenance",{detail:after,observed:model.roughcut.observed});
   }else{
   if(!model.research)throw Error("Actual research fixture unavailable");await page.locator("#task-session-message").fill("Research the original dynamic library source during this rough-cut: search its record, open the returned page, expand the actual DOM record, capture it and download its source image. Preserve the current pipeline operation, work and review.");await page.getByRole("button",{name:"Start",exact:true}).click();await expect(page.getByText(`Research complete. I observed the expanded original page: ${model.research.fact} I retained the actual screenshot and downloaded source bytes. Source rights remain unknown. The current work and review are unchanged. Sources: https://entry-source.onepix.test/entry ; https://entry-source.onepix.test/brand.png.`,{exact:true})).toBeVisible({timeout:300000});
   const researched=await detail();expect(researched.creation_document).toEqual(before.creation_document);expect(researched.creation?.pending_review).toEqual(before.creation?.pending_review);expect(researched.runs).toEqual(before.runs);expect(model.research.imports).toHaveLength(2);for(const imported of model.research.imports){const bytes=await readFile(join(profile,"home/.onepix/data/workspace",imported.workspace.path));expect(bytes.length).toBe(imported.byte_count);expect(createHash("sha256").update(bytes).digest("hex")).toBe(imported.source.content_digest);}await save("rough-cut-research",{detail:researched,observed:model.research.observed,imports:model.research.imports,requests:model.research.requests,public_network_or_tls_proven:false});
   }
   for(const width of [1280,860])await snapshot("rough-cut-maintenance",width);
   await page.setViewportSize({width:1280,height:800});
   if(!await page.getByRole("dialog").count())await page.getByRole("button",{name:/^(?:View Current work|查看当前作品)/}).click();await page.getByRole("dialog").getByRole("button",{name:"Confirm this version and continue",exact:true}).click();if(await page.getByRole("dialog").count())await page.getByRole("dialog").getByRole("button",{name:/^(?:Close|关闭)$/u}).click();
  }
  let recoveryEvidence:Awaited<ReturnType<typeof originalMediaCheckpoint>>;
  if(recovery){
   const rows=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line));
   const sessionId=taskSessionIdSchema.parse(rows.find(row=>row.event==="request"&&row.channel===(scenario==="quick"?"task-session:create-manual":"task-session:create-agent"))?.request.task_session_id);
   const session=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),sessionId);
   const taskId=taskIdSchema.parse(session.runs.at(-1)?.task_id);
   await expect.poll(async()=>{recoveryEvidence=await originalMediaCheckpoint(profile,taskId);return Boolean(recoveryEvidence);},{timeout:180000,intervals:[100,100]}).toBe(true);
   const originalCalls=structuredClone(model.calls);
   await app.evaluate(({app})=>{const crash=(app as typeof app & Record<symbol,unknown>)[Symbol.for("onepix.e2e.crash-utility.v1")];if(typeof crash!=="function"||crash()!==true)throw Error("Original Utility crash hook is unavailable");});
   await save("original-nonterminal-media-checkpoint",{...recoveryEvidence,endpoint:model.origin,modelCalls:originalCalls});
   await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:90000}).toBe(true);
   await expect(page.getByRole("button",{name:"Check task recovery",exact:true})).toBeEnabled({timeout:90000});
   await save("original-interrupted-session",await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),sessionId));
   await page.screenshot({path:join(owned,"original-interrupted.png"),fullPage:true});
   expect(model.calls).toEqual(originalCalls);
   await page.getByRole("button",{name:"Check task recovery",exact:true}).click();
  }
  await expect.poll(async()=>page.locator(".task-status").evaluateAll(elements=>elements[0]?.textContent?.trim().toLowerCase()),{timeout:300000,intervals:[1000,3000]}).toMatch(/^(completed|failed|interrupted|cancelled)$/u);
  expect((await page.locator(".task-status").textContent())?.trim().toLowerCase()).toBe("completed");
  const rows=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line)),manual=rows.find(row=>row.event==="request"&&row.channel==="task-session:create-manual"),start=rows.find(row=>row.event==="request"&&row.channel==="task:start");
  if(scenario==="quick"){expect(manual).toBeDefined();expect(start).toBeDefined();expect(rows.filter(row=>row.event==="request"&&/approve|confirm-stage|generate-plan/u.test(row.channel))).toHaveLength(0);}else if(scenario==="interactive"){expect(rows.filter(row=>row.event==="request"&&row.channel==="task-session:approve")).toHaveLength(0);expect(rows.filter(row=>row.event==="request"&&row.channel.includes("confirm-review"))).toHaveLength(4);}else if(scenario==="direct"){expect(rows.filter(row=>row.event==="request"&&/approve|confirm-review|generate/u.test(row.channel))).toHaveLength(0);expect(model.calls.some(call=>call.operation==="AGENT_DIRECT_CONVERSATION")).toBe(true);}else{expect(rows.filter(row=>row.event==="request"&&row.channel==="task-session:approve")).toHaveLength(1);expect(rows.filter(row=>row.event==="request"&&row.channel.includes("confirm-review"))).toHaveLength(0);}await save("entry-requests",{scenario,manual,start,requests:rows.filter(row=>row.event==="request"&&/generate|approve|reject/.test(row.channel))});
  const video=page.locator('video[aria-label="Completed video"],video[aria-label="Final video"]');await expect(video).toBeVisible();
  const playback=await video.evaluate(async element=>{const media=element as HTMLVideoElement;media.muted=true;await media.play();const before=media.currentTime;await new Promise(resolve=>setTimeout(resolve,500));media.pause();return {before,after:media.currentTime,duration:media.duration,width:media.videoWidth,height:media.videoHeight,error:media.error?.code??null,src:media.currentSrc};});expect(playback.error).toBeNull();expect(playback.after).toBeGreaterThan(playback.before);expect(playback.duration).toBeGreaterThan(0);if(scenario!=="quick"){expect(playback).toMatchObject({width:1080,height:1920});const imageCalls=model.calls.filter(call=>call.operation==="OPENAI_IMAGE_GENERATE");expect(imageCalls).toHaveLength(scenario==="interactive"?2:1);for(const call of imageCalls)expect(JSON.parse(call.prompt).size).toBe("1088x1920");}await save("playback",playback);
  for(const width of [1280,860])await snapshot("quick-completed",width);
  await page.setViewportSize({width:1280,height:800});
  if(scenario==="interactive"){
   expect(playback.duration).toBeCloseTo(6,1);
   for(const [index,time]of [0.5,3.5].entries()){
    await video.evaluate(async(element,time)=>{const media=element as HTMLVideoElement;await new Promise<void>(resolve=>{media.addEventListener("seeked",()=>resolve(),{once:true});media.currentTime=time;});},time);
    await video.screenshot({path:join(owned,`actual-per-shot-frame-${index}.png`)});
   }
  }
  if(scenario==="direct"){
   const sessionId=taskSessionIdSchema.parse(rows.find(row=>row.event==="request"&&row.channel==="task-session:create-agent")?.request.task_session_id);
   const detail=()=>page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),sessionId);
   let beforePolicy=await detail();
   await expect.poll(async()=>{beforePolicy=await detail();return {phase:beforePolicy.creation?.phase,stage:beforePolicy.creation?.current_stage};},{timeout:90000,intervals:[250,1000]}).toEqual({phase:"completed",stage:"final"});
   const effects=model.calls.filter(call=>call.operation.startsWith("STANDARD_")||call.operation==="OPENAI_IMAGE_GENERATE");
   const taskId=taskIdSchema.parse(beforePolicy.runs.at(-1)?.task_id),taskRoot=join(profile,"home/.onepix/data/tasks",taskId),compositionRoot=join(profile,"home/.onepix/data/agent/pipeline-run-compositions-v1");
   const originalMedia=async()=>{
    const records=await Promise.all((await readdir(compositionRoot)).filter(name=>name.endsWith(".json")).map(async name=>{const bytes=await readFile(join(compositionRoot,name));return {name,sha256:createHash("sha256").update(bytes).digest("hex"),value:JSON.parse(bytes.toString()).record};}));
    const owner=records.flatMap(row=>{const parsed=pipelineRunCompositionRecordSchema.safeParse(row.value);return parsed.success&&parsed.data.run.task_id===taskId&&parsed.data.phase.kind==="final"?[{...row,value:parsed.data}]:[];}).at(-1);if(!owner)throw Error("Actual completed final composition missing");
    const publication=records.flatMap(row=>{const parsed=pipelineRunCompositionPublicationSchema.safeParse(row.value);return parsed.success&&parsed.data.id===owner.value.id?[{...row,value:parsed.data}]:[];}).at(-1);if(!publication)throw Error("Actual successful final publication missing");
    const resource=async(raw:unknown)=>{const ref=resourceRefSchema.parse(raw);expect(ref.task_id).toBe(taskId);const bytes=await readFile(join(taskRoot,"resources",`j${ref.digest.slice(0,58)}.json`));expect(createHash("sha256").update(bytes).digest("hex")).toBe(ref.digest);return {ref,bytes:bytes.length,value:JSON.parse(bytes.toString())};};
    const receipt=await resource(publication.value.receipt_ref),videoReceipt=await resource(receipt.value.video_receipt),artifact=artifactRefSchema.parse(videoReceipt.value.artifact),record=artifactRecordSchema.parse(videoReceipt.value.record),media=await readFile(join(taskRoot,record.path));expect(artifact.task_id).toBe(taskId);expect(record.task_id).toBe(taskId);expect(artifact.kind).toBe("video");expect(artifact.digest).toBe(record.sha256);expect(media.length).toBe(record.size);expect(createHash("sha256").update(media).digest("hex")).toBe(record.sha256);
    return {owner,publication,receipt,videoReceipt,media:{path:record.path,bytes:media.length,sha256:record.sha256}};
   };
   const mediaBefore=await originalMedia(),callsBeforePolicy=structuredClone(model.calls),requestsBeforePolicy=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line)).filter(row=>row.event==="request"&&/confirm|generate|approve/.test(row.channel));
   await page.getByRole("button",{name:/^(?:View Current work|查看当前作品)/}).click();const work=page.getByRole("dialog").locator(".creation-work");await work.locator('select:has(option[value="direct"]):has(option[value="plan_review"]):has(option[value="interactive"])').selectOption("interactive");
   await expect.poll(async()=>(await detail()).creation?.current_mode,{timeout:90000,intervals:[2000,5000]}).toBe("interactive");
   const before=await detail();expect(before.creation_document).toEqual(beforePolicy.creation_document);expect(before.runs).toEqual(beforePolicy.runs);expect(before.creation?.pending_review).toEqual(beforePolicy.creation?.pending_review);expect(await originalMedia()).toEqual(mediaBefore);expect(model.calls).toEqual(callsBeforePolicy);expect(readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line)).filter(row=>row.event==="request"&&/confirm|generate|approve/.test(row.channel))).toEqual(requestsBeforePolicy);
   await save("completed-policy-transition",{before:beforePolicy,after:before,mediaBefore,mediaAfter:await originalMedia(),scope:"Completed direct to interactive policy preservation and subsequent ordinary maintenance only; no claim for new video progression under the new policy"});await save("completed-before-maintenance",before);
   await page.getByRole("dialog").getByRole("button",{name:/^(Close|关闭)$/u}).click();await page.locator("#task-session-message").fill("Exercise the original file lifecycle in this completed task output directory: write the original source fact, patch without changing the date, full read, copy, move, trash, restore and full read the restored file. Keep this completed video and work unchanged; do not generate another video.");await page.getByRole("button",{name:"Start",exact:true}).click();
   // Nine model turns share the existing whole-test deadline; do not end the
   // observation on a second, shorter deadline before the final reply arrives.
   await expect(page.getByText(`Task file lifecycle complete. I read the restored original bytes: ${model.files.updated.trim()} The current work and review are unchanged.`,{exact:true})).toBeVisible({timeout:info.timeout});
   const after=await detail();expect(after.creation_document).toEqual(before.creation_document);expect(after.creation?.pending_review).toEqual(before.creation?.pending_review);expect(after.runs).toEqual(before.runs);expect(model.calls.filter(call=>call.operation.startsWith("STANDARD_")||call.operation==="OPENAI_IMAGE_GENERATE")).toEqual(effects);
   for(const name of ["entry-source.txt","entry-restored.txt"]){const bytes=await readFile(join(profile,"home/.onepix/data/workspace",model.files.prefix,name));expect(bytes.toString()).toBe(model.files.updated);await save(`completed-${name}-bytes`,{bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),text:bytes.toString()});}
   expect(await originalMedia()).toEqual(mediaBefore);await save("completed-file-maintenance",{detail:after,observed:model.files.observed,prefix:model.files.prefix,original_media:mediaBefore});
   for(const width of [1280,860])await snapshot("completed-conversation",width);
   await page.setViewportSize({width:1280,height:800});
  }
  if(scenario==="direct")await exerciseOriginalDigitalHuman({page,app,profile,owned,ipc,origin:model.origin,textProfile:provider,calls:model.calls});
  const records:{path:string;sha256:string;value:unknown}[]=[];
  const collect=async(path:string):Promise<void>=>{for(const entry of await readdir(path,{withFileTypes:true})){const child=join(path,entry.name);if(entry.isDirectory())await collect(child);else if(entry.name.endsWith(".json")){const bytes=await readFile(child);records.push({path:child.slice(profile.length+1),sha256:createHash("sha256").update(bytes).digest("hex"),value:JSON.parse(bytes.toString())});}}};await collect(join(profile,"home/.onepix/data"));await save("durable-completed-records",records);
  if(scenario==="interactive"){
   const proposals=model.calls.filter(row=>row.operation==="INTERACTIVE_CONVERSATION").map(row=>({row,decision:JSON.parse(row.content)})).filter(row=>row.decision.type==="command"&&row.decision.tool.id==="pipeline.execute");
   expect(proposals).toHaveLength(1);const proposal=proposals[0]!,input=standardInputSchema.parse(proposal.decision.input.input);
   const start=proposal.row.prompt.indexOf('{"capabilities"'),end=proposal.row.prompt.indexOf("\n\n[OUTPUT_JSON_SCHEMA]",start),envelope=JSON.parse(proposal.row.prompt.slice(start,end));
   expect(envelope.available_tools.some((row:{tool:{id:string}})=>row.tool.id==="pipeline.execute")).toBe(true);
   expect(envelope.execution_inputs.authoring_recipes.some((row:{bundle:unknown})=>JSON.stringify(row.bundle)===JSON.stringify(input.authoring?.shots?.[0]?.recipe?.bundle))).toBe(true);
   const owners=records.flatMap(row=>{const raw=row.value as {record?:unknown},parsed=pipelineRunCompositionRecordSchema.safeParse(raw.record);return parsed.success?[{path:row.path,sha256:row.sha256,value:parsed.data}]:[];});
   const final=owners.findLast(row=>row.value.phase.kind==="final");expect(final).toBeDefined();if(!final)throw Error("Original final owner missing");
   expect(standardInputSchema.parse(final.value.request.input).authoring).toEqual(input.authoring);
   expect(final.value.document.brief.output).toMatchObject({width:1080,height:1920,duration_frames:180});
   expect(final.value.document.shots).toHaveLength(2);
   expect(final.value.document.shots[0]).toMatchObject({id:"brand_source",caption:"Verify the original source date.",recipe:{policy:"caption-recipe-v1",title:"Original source",layout:{id:"video-caption"}}});
   expect(final.value.document.shots[1]).toMatchObject({id:"source_followup"});expect(final.value.document.shots[1]).not.toHaveProperty("recipe");
   const visuals=final.value.document.shots.map(shot=>final.value.document.artifacts.find(artifact=>artifact.id===shot.selected_visual?.id&&artifact.revision===shot.selected_visual.revision));
   expect(visuals.every(Boolean)).toBe(true);expect(new Set(visuals.map(row=>row!.digest)).size).toBe(2);
   const manifests=records.filter(row=>{const value=row.value as {work?:{digest?:string};scene?:{shot_id?:string};media_source?:unknown};return value.work?.digest===final.value.document_digest&&value.scene?.shot_id&&value.media_source;});
   expect(new Set(manifests.map(row=>(row.value as {scene:{shot_id:string}}).scene.shot_id)).size).toBe(2);
   await save("actual-per-shot-authoring",{offered:envelope.execution_inputs,registered_tools:envelope.available_tools,current_document_at_proposal:envelope.current_document,proposal:proposal.decision,owners,selected_visuals:visuals,rendered_scene_manifests:manifests,scope:"Actual first-shot verified caption regions and explicit text; second-shot automatic Style layout. Fixed supported recipe regions, not arbitrary layout capability."});
  }
  if(recoveryEvidence){const bytes=await readFile(join(profile,"home/.onepix/data/tasks",recoveryEvidence.checkpoint.value.task_id,recoveryEvidence.media.path));expect(createHash("sha256").update(bytes).digest("hex")).toBe(recoveryEvidence.media.sha256);expect(model.calls.filter(call=>call.operation.startsWith("STANDARD_"))).toHaveLength(3);}
  await save("result",{scenario,recovery,...(scenario==="interactive"?{interactive_maintenance:interactiveMaintenance}:{}),scope:recovery?"Original rendered form → captured running produce_assets/post_production checkpoint and successful storyboard receipt → original Utility interruption → real UI resume → completed playback":"Original rendered form → exact entry owner → real completed pipeline; nonterminal recovery not yet exercised",modelCalls:model.calls.length,playback});
 }finally{await app?.close();await model.close();}
});
