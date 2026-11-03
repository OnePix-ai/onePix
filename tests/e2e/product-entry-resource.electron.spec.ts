import {PNG} from "pngjs";
import {readJsonl} from "./fixtures/product-entry-jsonl.cjs";
import {randomUUID,createHash} from "node:crypto";
import {mkdir,readFile,writeFile,appendFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {_electron,expect,test,type ElectronApplication,type Page} from "@playwright/test";
import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import {onePixElectronArgs} from "./support/onepix-electron-launch.js";
import {originalCreationRecords} from "./support/product-entry-records.js";
import {listenProductEntryModel} from "./fixtures/product-entry-model.js";
import {configureEntryTextProvider} from "./support/entry-text-provider.js";
const root=resolve("."),electron=createRequire(import.meta.url)("electron") as string;
const scenario=process.env.ONEPIX_ENTRY_SCENARIO??"script";
if(!["script","resources","lifecycle","files","research","files-research"].includes(scenario))throw Error("Unknown bounded entry scenario");
test(`original interactive form ${scenario} across cold restart`,async({},info)=>{
 const scenarioStarted=Date.now();
 // Preserve each model/browser call and restart limit. The complete
 // file/research case declares one clock shared with its process observer.
 test.setTimeout(scenario==="files-research"?1290000:scenario==="lifecycle"?870000:570000);
 const owned=info.outputPath(`original-${randomUUID()}`),profile=join(owned,"profile"),ipc=join(owned,"ipc.jsonl");await mkdir(profile,{recursive:true});
 if(["files","files-research"].includes(scenario)){await mkdir(join(profile,"home/.onepix/data/workspace/entry-global"),{recursive:true});await writeFile(join(profile,"home/.onepix/data/workspace/entry-global/original-user-source.txt"),"Original user source bytes: the library opened in 1998.\n");}
 const model=await listenProductEntryModel(join(owned,"model.jsonl"),scenario==="files-research"?{originalObservation:{scenario_started_at:scenarioStarted,deadline_at:scenarioStarted+1330000}}:{});let app:ElectronApplication|undefined,page:Page|undefined;
 const launch=async()=>{
  const application=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(value=>value.endsWith("onepix-home-electron-main.cjs")?join(root,"tests/e2e/fixtures/product-entry-electron-main.cjs"):value),chromiumSandbox:true,cwd:root,executablePath:electron,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES:"1",ONEPIX_PRODUCT_ENTRY_IPC:ipc,...(["research","files-research"].includes(scenario)?{ONEPIX_PRODUCT_ENTRY_RESEARCH_ORIGIN:model.origin}:{})},timeout:20000});
  app=application;const surface=await application.firstWindow();page=surface;await surface.waitForLoadState("domcontentloaded");
  application.process().stderr?.on("data",data=>{void appendFile(join(owned,"app-stderr.log"),data);});
  await expect.poll(()=>surface.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:20000}).toBe(true);
  return surface;
 };
 const waitReply=async(text:string,previous:number)=>Promise.race([expect(page!.getByText(text,{exact:true})).toHaveCount(previous+1,{timeout:300000}),model.failure.then(error=>{throw error;})]);
 const detail=async(id:string)=>page!.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
 const save=async(name:string,value:unknown)=>writeFile(join(owned,`${name}.json`),JSON.stringify(value,null,2));
 // A visible review or reply can precede durable tail writes. A yielded outer
 // loop can still host a conversation, so observe every captured task as idle.
 const waitForIdle=async(taskSessionId:string)=>expect.poll(async()=>{
  const heads=Object.values(await originalCreationRecords(profile)).flatMap(({record})=>{
   const value=record as {record?:{task_session_id?:string;continuation?:{status?:string;conversation?:unknown}}};
   return value.record?.continuation?[value.record]:[];
  });
  return {current_task_yielded:heads.some(head=>head.task_session_id===taskSessionId&&head.continuation?.status==="yielded"),pending_task_ids:heads.filter(head=>head.continuation?.status==="active"||head.continuation?.conversation).map(head=>head.task_session_id)};
 },{timeout:20000}).toEqual({current_task_yielded:true,pending_task_ids:[]});
 const snapshot=async(name:string)=>{
  for(const size of [{width:1280,height:900},{width:860,height:760}]){
   await page!.setViewportSize(size);
   const geometry=await page!.evaluate(()=>({clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,innerWidth,innerHeight,outerWidth,outerHeight,devicePixelRatio,buttons:[...document.querySelectorAll("button")].filter(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0).map(e=>({text:e.getAttribute("aria-label")??e.textContent,rect:e.getBoundingClientRect().toJSON()}))}));
   expect(geometry.clientWidth).toBe(size.width);expect(geometry.scrollWidth).toBeLessThanOrEqual(size.width);expect(geometry.buttons.length).toBeGreaterThan(0);
   const png=await page!.screenshot({path:join(owned,`${name}-${size.width}.png`),fullPage:true,scale:"css"});expect(PNG.sync.read(png).width).toBe(size.width);
   await save(`${name}-${size.width}-geometry`,{...geometry,viewport:page!.viewportSize(),screenshot_scale:"css",scope:"Actual responsive rendered viewport, not native-window resize"});
  }
 };
 try{
  await launch();
  await page!.getByTestId("configuration-nav").getByRole("button",{name:/^(Settings|设置)$/u}).click();await page!.locator(".language-preference__control").selectOption("en-US");
  // User provider configuration only. No task, document, review, resource or pipeline record is seeded.
  await page!.evaluate(configureEntryTextProvider,{alias:"Product entry local text",origin:model.origin});
  if(["research","files-research"].includes(scenario))await page!.evaluate(async()=>{const api=window.onePix.searchConnectors;if(!api)throw Error("Actual search settings unavailable");await api.setCredential("tavily","synthetic-local-fixture-only");await api.setEnabled("tavily",true);await api.setPrimary("tavily");});
  await page!.locator(".new-task-button").click();await page!.locator('.new-agent-task-composer select:has(option[value="interactive"])').selectOption("interactive");
  await expect(page!.getByRole("checkbox",{name:"Understand",exact:true})).toHaveCount(0);await expect(page!.getByRole("checkbox",{name:"Allow saving global assets",exact:true})).toHaveCount(0);
  await expect(page!.getByRole("checkbox",{name:"Explore",exact:true})).toBeChecked();
  await expect(page!.getByRole("checkbox",{name:"Limit research cost",exact:true})).toHaveCount(0);
  await page!.locator("#new-agent-task-message").fill("Create a short video. Review the script before producing any media. Keep source facts accurate.");
  await snapshot("interactive-form");
  for(const control of [page!.locator(".new-agent-task-composer").getByRole("group",{name:"Task settings",exact:true}),page!.locator(".new-agent-task-composer").getByRole("button",{name:"Model settings",exact:true}),page!.getByRole("checkbox",{name:"Explore",exact:true})]){
   await expect(control).toBeVisible();
   const rects=await control.evaluateAll(elements=>elements.map(element=>element.getBoundingClientRect().toJSON()));
   expect(rects.length).toBeGreaterThan(0);expect(rects.every(rect=>rect.height>=16&&rect.width>=16)).toBe(true);
  }
  const bindings=(await readFile(join(profile,"home/.onepix/cache/product-entry-runtime-bindings.jsonl"),"utf8")).trim().split("\n").map(line=>JSON.parse(line));
  expect(bindings.at(-1)).toMatchObject({metadata_failure_fixture:false,local_task_fixtures:false,provider_tasks_enabled:true,lookup_task_store_is_original:true,lookup_event_store_is_original:true});
  const mainBindings=(await readFile(join(profile,"home/.onepix/cache/product-entry-main-runtime-bindings.jsonl"),"utf8")).trim().split("\n").map(line=>JSON.parse(line));
  expect(mainBindings.at(-1)).toMatchObject({role:"main",unpackaged:true,research_browser_forward_fixture:["research","files-research"].includes(scenario)});
  await save("before-entry-bindings",{actualRuntimeBindings:bindings,actualMainBindings:mainBindings,modelEndpoint:model.origin,externalBoundary:"Local OpenAI-compatible text only; deterministic external media capabilities enabled",productionFactory:"createProviderTasks",taskPersistence:"taskStore.saveMetadata",statusLookup:"DesktopCreationEntry.lookup -> current taskStore/events",forbiddenFixtures:{metadataFailure:false,localTaskOverrides:false,agentRuntime:false},mainSha256:createHash("sha256").update(await readFile("apps/desktop/out/main/index.js")).digest("hex")});
  await page!.getByRole("button",{name:"Start",exact:true}).click();
  let id="";
  await expect.poll(async()=>{const rows=readJsonl(ipc).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));id=rows.find(row=>row.event==="request"&&row.channel==="task-session:create-agent")?.request.task_session_id??"";return Boolean(id);},{timeout:20000}).toBe(true);
  let creationReply:{ok:boolean;error?:unknown}|undefined;
  await expect.poll(async()=>{const rows=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line));const request=rows.find(row=>row.event==="request"&&row.channel==="task-session:create-agent");creationReply=rows.find(row=>row.event==="response"&&row.id===request?.id)?.response;return !!creationReply;},{timeout:90000}).toBe(true);
  expect(creationReply).toMatchObject({ok:true});
  for(const stage of ["brief","research"]){
   await expect.poll(async()=>{const d=await detail(id);return d.creation?.pending_review?.stage;},{timeout:scenario==="script"?90000:60000,intervals:[2000,5000]}).toBe(stage);
   await waitForIdle(id);
   const reviewDialog=page!.getByRole("dialog",{name:/^(?:Current work|当前作品)/u});
   if(!await reviewDialog.count())await page!.getByRole("button",{name:/^(?:View Current work|查看当前作品)/}).click();
   await expect(reviewDialog).toBeVisible();
   await reviewDialog.getByRole("button",{name:"Confirm this version and continue",exact:true}).click();
   if(await reviewDialog.count())await reviewDialog.getByRole("button",{name:/^(?:Close|关闭)$/u}).click();
   await expect(reviewDialog).toHaveCount(0);
  }
  await expect.poll(async()=>{const d=await detail(id);return d.creation?.pending_review?.stage;},{timeout:scenario==="script"?90000:60000,intervals:[2000,5000]}).toBe("script");
  await waitForIdle(id);
  const initial=await detail(id);await save("script-initial",initial);
  const versions:TaskSessionDetailViewV1[]=[initial];
  for(const [index,text] of (scenario==="script"?["Open with the source fact.","Explain the second sentence more clearly.","End with a concrete next step."]:[]).entries()){
   await page!.locator("#task-session-message").fill(`Revision ${index+1}: ${text}`);await page!.getByRole("button",{name:"Start",exact:true}).click();
   await expect.poll(async()=>{const d=await detail(id);return d.creation?.pending_review?.document_revision;},{timeout:90000,intervals:[2000,5000]}).toBe(initial.creation_document!.revision+index+1);
   await waitForIdle(id);
   const current=await detail(id);expect(current.creation!.current_stage).toBe("script");expect(current.creation_document!.artifacts.findLast(a=>a.kind==="text")?.content).toBe(`Revision ${index+1}: ${text}`);versions.push(current);await save(`script-feedback-${index+1}`,current);
  }
  await snapshot(scenario==="script"?"three-script-revisions":"pending-script");
  const before=await detail(id);
  if(scenario==="lifecycle"){
   if(!model.lifecycles.size)throw Error("Exact lifecycle kind required");
   for(const [kind,lifecycle] of model.lifecycles){
   if(kind==="memory"){await page!.locator("#task-session-message").fill(`Remember: ${lifecycle.marker}`);await page!.getByRole("button",{name:"Start",exact:true}).click();await expect(page!.getByText("Original preference message received; resource validation will verify it independently.",{exact:true})).toBeVisible({timeout:90000});}
   if(kind==="skill"&&lifecycle.group==="publication"){
    await page!.locator("#task-session-message").fill("Exercise the complete resource lifecycle for skill, Prepare publication only: discover, create, update and fully read the new Skill source. Reply with the actual content and stop before validation/default publication. Preserve this exact work and review.");await page!.getByRole("button",{name:"Start",exact:true}).click();
    await waitReply(`Prepared skill source. I fully read: ${lifecycle.marker} Validation and publication await your next request; the current work and review are unchanged.`,0);
    const prepared=await detail(id);expect(prepared.creation!.pending_review).toEqual(before.creation!.pending_review);expect(prepared.creation_document).toEqual(before.creation_document);await save("skill-source-prepared",{detail:prepared,observed:lifecycle.observed,ref:lifecycle.ref});
   }
   await page!.locator("#task-session-message").fill(`Exercise the complete resource lifecycle for ${kind}, ${kind==="skill"&&lifecycle.group==="publication"?"Continue publication of the source just created and fully read, ":""}scoped to ${lifecycle.group==="publication"?"discover, create, update and full read; validate before default publication, resolve and use the latest permitted source":"create, clone, trash, restore, and fully read the restored clone"}. Use the new permitted content in your reply, preserving this exact pending script review and historical work pins.`);await page!.getByRole("button",{name:"Start",exact:true}).click();
   const reply=`Lifecycle complete. I read and will use this permitted content: ${lifecycle.marker} The confirmed work pins and pending review are unchanged.`;
   await waitReply(reply,0);
   const after=await detail(id);expect(after.creation!.pending_review).toEqual(before.creation!.pending_review);expect(after.creation_document).toEqual(before.creation_document);await save(`lifecycle-${kind}-waiting-maintenance`,{detail:after,observed:lifecycle.observed,ref:lifecycle.ref});await snapshot(`lifecycle-${kind}-waiting-maintenance`);
   const label=({style:"Assets",knowledge:"Knowledge",memory:"Memory",skill:"Skill library"} as Record<string,string>)[kind]!;
   await page!.getByTestId("configuration-nav").getByRole("button",{name:label,exact:true}).click();if(kind==="style")await page!.getByRole("tab",{name:"Styles",exact:true}).click();await expect(page!.getByText(`Entry ${kind}`,{exact:true}).first()).toBeVisible();await snapshot(`lifecycle-${lifecycle.group}-${kind}`);
   if(kind==="style"&&lifecycle.group==="publication"){const card=page!.locator(".render-style-table tbody tr").filter({has:page!.getByText("Entry style",{exact:true})});await expect(card.getByRole("button",{name:"Use for task",exact:true})).toBeEnabled();await card.getByRole("button",{name:"Use for task",exact:true}).click();await expect(page!.locator(".new-agent-task-composer")).toBeVisible();await snapshot("style-used-in-current-composer");await page!.locator(`.project-task-item[data-task-session-id="${id}"] .project-task-label`).click();}
   await page!.locator(`.project-task-item[data-task-session-id="${id}"] .project-task-label`).click();
   if((process.env.ONEPIX_RESOURCE_CLONE_AFTER??"").split(",").includes(kind)){
    await page!.locator("#task-session-message").fill(`Exercise the complete resource lifecycle for ${kind}, Continue cloning the published original: clone its exact current ref, trash the clone, restore it and fully read it. Preserve the published original/default and this exact work/review.`);await page!.getByRole("button",{name:"Start",exact:true}).click();await waitReply(reply,1);
    const cloned=await detail(id);expect(cloned.creation!.pending_review).toEqual(before.creation!.pending_review);expect(cloned.creation_document).toEqual(before.creation_document);await save(`lifecycle-${kind}-published-clone`,{detail:cloned,observed:lifecycle.observed,ref:lifecycle.ref});await page!.getByTestId("configuration-nav").getByRole("button",{name:label,exact:true}).click();await snapshot(`lifecycle-published-clone-${kind}`);await page!.locator(`.project-task-item[data-task-session-id="${id}"] .project-task-label`).click();
   }
   }
  }
  if(["files","files-research"].includes(scenario)){
   if(process.env.ONEPIX_ENTRY_GLOBAL_ONLY!=="1"){
   await page!.locator("#task-session-message").fill("Exercise the original file lifecycle in the authentic current task output directory: write the original source fact, patch it without changing the date, read all bytes, copy, move, trash, restore, then read the restored file. Keep this exact script review and work unchanged.");await page!.getByRole("button",{name:"Start",exact:true}).click();
   await expect(page!.getByText(`Task file lifecycle complete. I read the restored original bytes: ${model.files.updated.trim()} The current work and review are unchanged.`,{exact:true})).toBeVisible({timeout:300000});
   const after=await detail(id);expect(after.creation!.pending_review).toEqual(before.creation!.pending_review);expect(after.creation_document).toEqual(before.creation_document);await save("file-lifecycle",{observed:model.files.observed,prefix:model.files.prefix,detail:after});
   for(const name of ["entry-source.txt","entry-restored.txt"]){const bytes=await readFile(join(profile,"home/.onepix/data/workspace",model.files.prefix,name));expect(bytes.toString()).toBe(model.files.updated);await save(name+"-bytes",{sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length,text:bytes.toString()});}
   await snapshot("file-lifecycle");
   }
   if(!await page!.locator(".workspace-file-panel").isVisible())await page!.getByRole("button",{name:"Open files",exact:true}).click();
   await page!.locator('.project-file-tree button[title="entry-global"]').click();await page!.getByRole("checkbox",{name:"Write entry-global",exact:true}).check();
   await expect.poll(()=>{const rows=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line));const request=rows.findLast(row=>row.event==="request"&&row.channel==="workspace-grant:update");return rows.find(row=>row.event==="response"&&row.id===request?.id)?.response?.ok??false;},{timeout:30000}).toBe(true);await snapshot("global-folder-grant");
   await page!.locator("#task-session-message").fill(`Exercise the original file lifecycle in the granted global folder entry-global: write a new entry-source.txt fact note, attempt one write with a deliberately incorrect valid-format SHA and observe the conflict without changing bytes, then update it with the original correct digest without changing the date, read full bytes, trash and restore it, then read all restored bytes. Preserve original-user-source.txt and this pending script review.`);await page!.getByRole("button",{name:"Start",exact:true}).click();
   await expect(page!.getByText(`Global file lifecycle complete. I read the restored original bytes: ${model.globalFiles.updated.trim()} The current work and review are unchanged.`,{exact:true})).toBeVisible({timeout:300000});
   expect(await readFile(join(profile,"home/.onepix/data/workspace/entry-global/original-user-source.txt"),"utf8")).toBe("Original user source bytes: the library opened in 1998.\n");expect(await readFile(join(profile,"home/.onepix/data/workspace/entry-global/entry-source.txt"),"utf8")).toBe(model.globalFiles.updated);
   {expect(model.globalFiles.observed).toHaveLength(7);expect(model.globalFiles.observed[1]).toMatchObject({command:{operation:"write",expected_sha256:"0".repeat(64)},output:{status:"conflict"}});}
   const globalAfter=await detail(id);expect(globalAfter.creation!.pending_review).toEqual(before.creation!.pending_review);expect(globalAfter.creation_document).toEqual(before.creation_document);await save("global-file-lifecycle",{observed:model.globalFiles.observed,prefix:model.globalFiles.prefix,detail:globalAfter});await snapshot("global-file-lifecycle");
  }
  if(["research","files-research"].includes(scenario)){
   if(!model.research)throw Error("Original research fixture missing");
   await page!.locator("#task-session-message").fill(`Research the original dynamic library source: search for its original opening record, open the returned source, expand its record using the observed DOM control, read the exact year, attempt one download with a deliberately incorrect valid-format SHA and observe its refusal, refresh the real page observation, then capture the page and download its original brand image with the correct digest. Keep the source URL, byte provenance and unknown rights. Preserve this exact pending script review and work.`);await page!.getByRole("button",{name:"Start",exact:true}).click();
   // This observes eight separately bounded tools plus the final model reply;
   // it is not a per-tool deadline. Preserve every browser/model limit.
   await expect(page!.getByText(`Research complete. I observed the expanded original page: ${model.research.fact} I retained the actual screenshot and downloaded source bytes. Source rights remain unknown. The current work and review are unchanged. Sources: https://entry-source.onepix.test/entry ; https://entry-source.onepix.test/brand.png.`,{exact:true})).toBeVisible({timeout:600000});
   const after=await detail(id);expect(after.creation!.pending_review).toEqual(before.creation!.pending_review);expect(after.creation_document).toEqual(before.creation_document);
   expect(model.research.imports).toHaveLength(2);
   {expect(model.research.observed).toHaveLength(8);expect(model.research.observed[3]).toMatchObject({tool:"browser.download",status:"failed",negative_digest:true,output:{reason:"research_operation_failed"}});expect(model.research.observed[4]).toMatchObject({tool:"browser.read",status:"succeeded"});expect(model.research.requests.filter(row=>row.path==="/brand.png")).toHaveLength(2);}
   for(const imported of model.research.imports){const bytes=await readFile(join(profile,"home/.onepix/data/workspace",imported.workspace.path));expect(bytes.length).toBe(imported.byte_count);expect(createHash("sha256").update(bytes).digest("hex")).toBe(imported.source.content_digest);}
   await save("research-source-and-imports",{observed:model.research.observed,imports:model.research.imports,requests:model.research.requests,detail:after,public_network_or_tls_proven:false});await snapshot("research-maintenance");
  }
  if(scenario==="resources"){await page!.locator("#task-session-message").fill("Create all four entry resources: a readable style, research collection, concise memory and source-preserving Skill candidate. Read each full source back. Keep this exact script review pending.");await page!.getByRole("button",{name:"Start",exact:true}).click();
  await expect(page!.getByText("Created and read all four entry resources. The current script review is unchanged.",{exact:true})).toBeVisible({timeout:180000});
  const after=await detail(id);expect(after.creation!.pending_review).toEqual(before.creation!.pending_review);expect(after.creation_document).toEqual(before.creation_document);await save("waiting-maintenance",after);
  expect(model.receipts.size).toBe(4);await snapshot("waiting-resource-maintenance");
  for(const [kind,label] of [["style","Styles"],["knowledge","Knowledge"],["memory","Memory"],["skill","Skill library"]] as const){
   await page!.getByTestId("configuration-nav").getByRole("button",{name:label,exact:true}).click();if(kind==="style")await page!.getByRole("tab",{name:"Styles",exact:true}).click();await expect(page!.getByText(`Entry ${kind}`,{exact:true}).first()).toBeVisible({timeout:20000});await snapshot(`resource-${kind}`);
  }
  }
  await expect.poll(async()=>{const rows=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line));const request=rows.findLast(row=>row.event==="request"&&row.channel==="task-session:send");return rows.find(row=>row.event==="response"&&row.id===request?.id)?.response?.ok??false;},{timeout:90000,intervals:[2000,5000]}).toBe(true);
  if(process.env.ONEPIX_RESOURCE_NEW_DEFAULT==="memory"){
   const memory=model.lifecycles.get("memory");if(!memory?.ref)throw Error("Actual published memory missing");await page!.locator(".new-task-button").click();await page!.locator('.new-agent-task-composer select:has(option[value="interactive"])').selectOption("interactive");await page!.locator("#new-agent-task-message").fill("Use my current default memory and acknowledge its actual content without generating media.");await page!.getByRole("button",{name:"Start",exact:true}).click();
   await expect(page!.getByText(`I received this current default memory in the new task context: ${memory.marker}`,{exact:true})).toBeVisible({timeout:90000});
   const rows=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line)),newId=rows.findLast(row=>row.event==="request"&&row.channel==="task-session:create-agent")?.request.task_session_id;if(!newId||newId===id)throw Error("Actual distinct new task required");await save("new-task-current-memory-context",await detail(newId));await snapshot("new-task-default-memory-context");await page!.locator(`.project-task-item[data-task-session-id="${id}"] .project-task-label`).click();
  }
  await waitForIdle(id);
  const durableBefore=await originalCreationRecords(profile);await save("durable-before-cold-restart",durableBefore);
  const calls=model.calls.length;await app!.close();app=undefined;await launch();
  await page!.locator(`.project-task-item[data-task-session-id="${id}"] .project-task-label`).click();
  const durableAfter=await originalCreationRecords(profile);expect(durableAfter).toEqual(durableBefore);await save("durable-after-cold-restart",durableAfter);
  await expect(page!.locator(`.task-session-route[data-task-session-id="${id}"]`)).toBeVisible();
  const reopened=await detail(id);expect(reopened.creation!.pending_review).toEqual(before.creation!.pending_review);expect(reopened.creation_document).toEqual(before.creation_document);expect(model.calls).toHaveLength(calls);await save("script-cold-restart",reopened);await snapshot("cold-script-review");
  await save("result",{task_session_id:id,scriptRevisions:versions.map(v=>v.creation_document!.revision),resourceRefs:[...model.receipts.values()],modelCalls:calls,scope:"Actual fresh interactive entry through pending script cold restart; downstream media not yet exercised"});
 }finally{await app?.close();await model.close();}
});
