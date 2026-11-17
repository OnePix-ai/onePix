import { requireVideoCreationDocument } from "@onepix/domain";
import {creationStateSchema} from "@onepix/application";
import {copyHistoricalProfile} from "../support/historical-profile.js";
import {createHash} from "node:crypto";
import {listenCreationModelFixture} from "./fixtures/live-stage-model-server.js";
import {hasReviewedNewPreview} from "../support/live-stage-preview-review.js";
import {liveStageIntentDispatch,liveStageIntentRequest,readLiveStageJournal,settledLiveStageTurn} from "../support/live-stage-turn-proof.js";
import {execFile} from "node:child_process";
import {mkdir,readFile,writeFile,appendFile,access,readdir} from "node:fs/promises";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {_electron,expect,test} from "@playwright/test";
import {build} from "vite";
import {bundleElectronFixture} from "../support/electron-fixture-launch.js";
import {onePixElectronArgs} from "../e2e/support/onepix-electron-launch.js";
const root=resolve("."),electron=createRequire(import.meta.url)("electron") as string,launch=promisify(execFile);
const packet=join(root,".superpowers/sdd/2026-09-07-creation-entry-integration/live-stage-ui");
test("existing product App explicit takeover and three editing rounds with real previews",async({},info)=>{
 // The retained 900s failure reached the first new preview at 864s, before its
 // actual review was published. Cover 420s preparation plus both independent
 // 720s composition waits and 120s of UI/review/export work per route.
 test.setTimeout(2100000);
 const reuseSource=process.env.ONEPIX_LIVE_STAGE_REUSE;
 if(reuseSource)test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit copied-profile visual diagnostic");
 const reuse=reuseSource?await copyHistoricalProfile(reuseSource,info.outputPath("replayed-work")):undefined;
 const uiEvidence=info.outputPath("ui-after");
 const fixturePath=(name:string)=>reuse?join(reuse,name):info.outputPath(name);
 const main=fixturePath("main.cjs"),host=fixturePath("host"),managed=fixturePath("managed"),output=fixturePath("output"),profile=fixturePath("app-profile");
 await mkdir(managed,{recursive:true});await mkdir(output,{recursive:true});await mkdir(profile,{recursive:true});if(!reuse)await buildHarness(main,host);
 const resultFile=join(output,"result.json");
 if(!reuse){const child=await launch(electron,["--force-color-profile=srgb",main,resultFile,host,join(root,"resources"),output],{timeout:420000,maxBuffer:256*1024,env:{...process.env,ONEPIX_FULL_PIPELINE_FIXTURE:"1",ONEPIX_VISUAL_MANAGED_ROOT:managed,ONEPIX_LIVE_STAGE_SHORT:"1",ONEPIX_LIVE_STAGE_APP_PROFILE:profile}});await writeFile(join(output,"preparation-child.json"),JSON.stringify(child,null,2));}
 const prepared=reuse?{fullPipeline:{summaries:await Promise.all((await Promise.all(["direct","approved"].map(async kind=>{try{await access(join(output,`${kind}-completed.json`));return kind;}catch{return undefined;}}))).filter((kind):kind is string=>kind!==undefined).map(async kind=>JSON.parse(await readFile(join(output,`${kind}-completed.json`),"utf8")).summary))}}:JSON.parse(await readFile(resultFile,"utf8"));expect(prepared.fatal).toBeUndefined();
 const model=await listenCreationModelFixture();
 const app=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(arg=>arg.endsWith("onepix-home-electron-main.cjs")?join(root,"tests/visual/fixtures/live-stage-electron-main.cjs"):arg),chromiumSandbox:true,cwd:root,executablePath:electron,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES:"1",ONEPIX_LIVE_STAGE_IPC_LOG:info.outputPath("creation-ipc.jsonl")},timeout:30000}).catch(async error=>{await model.close();throw error;});
 try{
  app.process().stderr?.on("data",data=>{void appendFile(info.outputPath("app-stderr.log"),data);});
  app.process().stdout?.on("data",data=>{void appendFile(info.outputPath("app-stdout.log"),data);});
  const page=await app.firstWindow();await page.waitForLoadState("domcontentloaded");
  await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:30000}).toBe(true);
  const openWork=async()=>{
   if(!await page.getByRole("dialog").count())await page.getByRole("button",{name:/^(?:查看当前作品|View Current work)/}).click();
   const dialog=page.getByRole("dialog");await expect(dialog.locator(".creation-work")).toBeVisible();return dialog;
  };
  const closeWork=async()=>{if(await page.getByRole("dialog").count())await page.getByRole("dialog").getByRole("button",{name:/^(?:关闭|Close)$/}).click();};
  const mutate = async (channel: string, action: () => Promise<unknown>) => {
    const log = info.outputPath("creation-ipc.jsonl");
    const offset = (await readFile(log, "utf8").catch(() => "")).length;
    await action();
    let dispatched: { request: {operation_id?:string;idempotency_key?:string} } | undefined;
    await expect.poll(async () => {
      const rows = (await readFile(log, "utf8").catch(() => "")).slice(offset).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
      dispatched = rows.find(row => row.type === "request" && row.channel === channel);
      return dispatched !== undefined;
    }, {timeout:15000, intervals:[100,500]}).toBe(true);
    let response: { ok?: boolean; error?: unknown } | undefined;
    await expect.poll(async () => {
      const rows = (await readFile(log, "utf8").catch(() => "")).slice(offset).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
      const request = rows.find(row => row.type === "request" && row.channel === channel);
      const id = request?.request.operation_id ?? request?.request.idempotency_key;
      response = request && rows.find(row => row.type === "response" && row.channel === channel && row.operation_id === id);
      return response !== undefined;
    }, { timeout: 300000, intervals: [100, 500, 1000] }).toBe(true);
    expect(response).toMatchObject({ ok: true });
    if(!dispatched)throw Error("mutation_request_missing");return dispatched.request;
  };
  await page.evaluate(async()=>{const settings=await window.onePix.settings.get();await window.onePix.settings.update({...settings,ui_language:"zh-CN",task_configuration:{schema_version:2,max_calls:8,max_tool_calls:null,max_no_progress_retries:2,cost_policy:{kind:"unknown_allowed"}}});});
  await page.evaluate(async origin=>{
   const existing=(await window.onePix.providers.list()).find(item=>item.alias==="Local creation fixture");
   const provider=existing??await window.onePix.providers.create({alias:"Local creation fixture",template_id:"ollama"});
   try { await window.onePix.providers.update({enabled:true,endpoint:{origin},...(existing?{}:{model_ids:["live-stage-fixture"]}),profile_id:provider.profile_id}); } catch(error) { throw Error(`fixture provider update: ${String(error)} profile=${JSON.stringify(provider)}`); }
   const catalog=await window.onePix.providers.refreshModels(provider.profile_id);if(!catalog.models.some(model=>model.model_id==="live-stage-fixture"))throw Error("fixture_model_catalog_missing");
   try { await window.onePix.providers.setDefault({capability:"text",model_id:"live-stage-fixture",profile_id:provider.profile_id}); } catch(error) { throw Error(`fixture provider default: ${String(error)}`); }
   const probe=await window.onePix.providers.probeModelCapabilities({schema_version:1,model_id:"live-stage-fixture",profile_id:provider.profile_id,reuse_verified:true,probe_authorization:{allow_unknown_cost:true,max_calls:1}});if(probe.observation.state!=="supported")throw Error(`fixture_model_probe:${probe.observation.reason}`);
  },model.origin);
  await page.evaluate(async()=>window.onePix.taskSession.createAgent({schema_version:1,task_session_id:`task_session_${"z".repeat(26)}`,idempotency_key:`task_session_operation_${"z".repeat(26)}`,display_title:"Live stage baseline",output_policy:"global",agent_composition:{schema_version:3,source_selections:{knowledge:[],skills:[]}}}));
  await page.reload();await page.getByText("Live stage baseline",{exact:true}).first().click();await expect(page.locator(".task-session-conversation")).toBeVisible();
  await expect(page.locator(".agent-model-settings")).toBeVisible();
  await mkdir(uiEvidence,{recursive:true});
  for(const size of [{width:1280,height:900},{width:860,height:760}]){
   await app.evaluate(({BrowserWindow},value)=>BrowserWindow.getAllWindows()[0]!.setContentSize(value.width,value.height),size);
   await page.screenshot({path:join(uiEvidence,`${size.width}x${size.height}.png`),fullPage:true});
   const geometry=await page.evaluate(()=>Object.fromEntries([".app-shell",".workspace-main",".task-session-conversation",".task-session-timeline",".task-session-composer",".agent-planning-actions"].map(selector=>{const element=document.querySelector(selector);return [selector,element?{x:element.getBoundingClientRect().x,y:element.getBoundingClientRect().y,width:element.getBoundingClientRect().width,height:element.getBoundingClientRect().height}:null];})));
   await writeFile(join(uiEvidence,`${size.width}x${size.height}.json`),JSON.stringify(geometry,null,2));
  }
  for(const item of prepared.fullPipeline.summaries.filter((item: {kind:string})=>!process.env.ONEPIX_LIVE_STAGE_KIND||item.kind===process.env.ONEPIX_LIVE_STAGE_KIND)){
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(860,760));
   const commandsBefore=model.calls.filter(call=>call.command).length;
   const reviewsBefore=model.reviews.length;
   const id=item.origin.task_session_id as string;
   await page.getByText(item.kind,{exact:true}).first().click();
   const entryDetail=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
   await writeFile(info.outputPath(`${item.kind}-entry-detail.json`),JSON.stringify(entryDetail,null,2));
   if(process.env.ONEPIX_LIVE_STAGE_CANCEL_NEW&&await page.getByRole("button",{name:"取消任务",exact:true}).count()){
    await page.getByRole("button",{name:"取消任务",exact:true}).click();
    let cancellation: {ok:boolean;error?:unknown}|undefined;
    await expect.poll(async()=>{
     const records=(await readFile(info.outputPath("creation-ipc.jsonl"),"utf8")).trim().split("\n").flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
     const request=records.findLast(record=>record.type==="request"&&record.channel==="task-session:cancel"&&record.request.task_session_id===id);
     cancellation=request&&records.find(record=>record.type==="response"&&record.operation_id===request.request.idempotency_key);
     return Boolean(cancellation);
    },{timeout:60000,intervals:[1000,2000]}).toBe(true);
    if(!cancellation?.ok)throw Error(`cancel_failed:${JSON.stringify(cancellation?.error)}`);
    const current=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
    await writeFile(info.outputPath(`${item.kind}-cancelled-detail.json`),JSON.stringify(current,null,2));
    expect(current.phase).not.toBe("running");
   }
   const resumeReorder = process.env.ONEPIX_LIVE_STAGE_RESUME_REORDER === "1";
   const resumeQuick = process.env.ONEPIX_LIVE_STAGE_RESUME_QUICK === "1";
   const journalRoot=join(profile,"home/.onepix/data/agent");
   let intentProof:{userEventId:string;dispatchMs:number}|undefined;
   if (!resumeReorder && !resumeQuick) {
   if(entryDetail.kind==="manual")await page.getByRole("button",{name:/^(?:对话编辑|Edit in conversation)$/}).click();
   else {expect(entryDetail.kind).toBe("agent");await expect(page.locator(".task-session-conversation")).toBeVisible({timeout:30000});}
   await page.getByRole("combobox",{name:"创作方式",exact:true}).selectOption("interactive");
   await page.getByRole("checkbox",{name:"研究探索",exact:true}).uncheck();
   const initialMessage="保留原素材和音轨，修改字幕与镜头顺序",initialReply=`本地模型第 ${model.calls.length+1} 次回复：保留当前素材与音轨`;
   let initialOperationId:string|undefined;
   await page.locator("#task-session-message").fill(initialMessage);
   if(process.env.ONEPIX_LIVE_STAGE_RETRY_REQUEST){
    const records=(await readFile(process.env.ONEPIX_LIVE_STAGE_RETRY_REQUEST,"utf8")).trim().split("\n").map(line=>JSON.parse(line));
    const original=records.find(record=>record.type==="request"&&record.channel==="task-session:creation-new-intent").request;
    await page.evaluate(request=>window.onePix.taskSession.creationNewIntent(request),original);
    initialOperationId=original.operation_id;
   }else {
    await page.getByRole("button",{name:"开始",exact:true}).click();
    let terminal: {request: {operation_id?:string}; response: {ok: boolean; error?: unknown}} | undefined;
    await expect.poll(async()=>{
     const lines=(await readFile(info.outputPath("creation-ipc.jsonl"),"utf8")).trim().split("\n");
     const records=lines.flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
     const request=records.findLast(record=>record.type==="request"&&record.channel==="task-session:creation-new-intent"&&record.request.task_session_id===id);
     const response=request&&records.find(record=>record.type==="response"&&record.operation_id===request.request.operation_id);
     if(response)terminal={request:liveStageIntentRequest(request),response};
     return response!==undefined;
    },{timeout:60000}).toBe(true);
    if(!terminal?.response.ok){
     await writeFile(info.outputPath(`${item.kind}-grant-failure.json`),JSON.stringify({...terminal,detail:await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id)},null,2));
     throw Error(`new_intent_failed:${JSON.stringify(terminal?.response.error)}`);
    }
    initialOperationId=terminal.request.operation_id;
   }
   if(!initialOperationId)throw Error("initial_intent_request_missing");
   intentProof=await liveStageIntentDispatch(journalRoot,id,initialOperationId);
   await expect.poll(async()=>settledLiveStageTurn(await readLiveStageJournal(journalRoot,id),{userEventId:intentProof!.userEventId,message:initialMessage,reply:initialReply},"review"),{timeout:intentProof.dispatchMs,intervals:[500,1500]}).toBe(true);
   }
   await expect.poll(async()=>{const current=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);return requireVideoCreationDocument(current.creation_document)?.shots.length;},{timeout:30000}).toBe(3);
   if (!resumeReorder && !resumeQuick) await expect(page.getByRole("button",{name:/^(Confirm this version and continue|确认此版本并继续)$/u,exact:true})).toBeEnabled({timeout:30000});
   await openWork();await closeWork();
   const before=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
   expect(requireVideoCreationDocument(before.creation_document!).shots).toHaveLength(3);
   const preparedWork=creationStateSchema.parse(JSON.parse(await readFile(join(output,`${item.kind}-session.json`),"utf8")));
   expect(preparedWork.current_quality?.document_revision).toBe(preparedWork.document.revision);
   const reviewed=model.reviews[reviewsBefore];expect(reviewed).toBeDefined();
   expect(before.creation?.pending_review?.artifacts.items).toEqual([reviewed!.artifact]);
   const selectedReview=before.creation_document!.artifacts.find(artifact=>artifact.id===reviewed!.artifact.id&&artifact.revision===reviewed!.artifact.revision);
   expect(selectedReview?.content).toEqual(preparedWork.current_quality!.output);expect(reviewed!.content).toEqual(preparedWork.current_quality!.output);
   expect(reviewed!.content.digest).toBe(createHash("sha256").update(await readFile(join(output,`${item.kind}.mp4`))).digest("hex"));
   const stage=before.creation!.current_stage;
   for(let round=0;round<(resumeReorder||process.env.ONEPIX_LIVE_STAGE_RESUME_ROUNDS||process.env.ONEPIX_LIVE_STAGE_CANCEL_NEW||process.env.ONEPIX_LIVE_STAGE_QUICK_ACCEPTANCE?0:3);round++){
    const replyIndex=model.calls.length+1;
    const message=`同阶段第 ${round+1} 轮：保留原音轨并完善当前版本`;
    await page.locator("#task-session-message").fill(message);
    const request=await mutate("task-session:send", () => page.getByRole("button",{name:"开始",exact:true}).click());
    if(!request.idempotency_key||!intentProof)throw Error("feedback_request_proof_missing");
    await expect.poll(async()=>settledLiveStageTurn(await readLiveStageJournal(journalRoot,id),{userEventId:request.idempotency_key!,message,reply:`本地模型第 ${replyIndex} 次回复：保留当前素材与音轨`},"reply"),{timeout:intentProof.dispatchMs,intervals:[500,1500]}).toBe(true);
    await expect(page.locator(".task-session-timeline").getByText(`本地模型第 ${replyIndex} 次回复：保留当前素材与音轨`,{exact:true})).toBeVisible({timeout:30000});
    expect(model.calls).toHaveLength(replyIndex);
    await expect(page.getByRole("button",{name:/^(Confirm this version and continue|确认此版本并继续)$/u,exact:true})).toBeEnabled({timeout:30000});
    const current=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
    expect(current.creation!.current_stage).toBe(stage);
    expect(current.creation!.confirmations.total_count).toBe(before.creation!.confirmations.total_count);
    expect(model.calls.filter(call=>call.command)).toHaveLength(commandsBefore);
   }
   if(process.env.ONEPIX_LIVE_STAGE_RESUME_ROUNDS){
    for(let round=1;round<=3;round++)await expect(page.getByText(`同阶段第 ${round} 轮：保留原音轨并完善当前版本`,{exact:true})).toBeVisible();
    await expect(page.getByText("本地模型第 4 次回复：保留当前素材与音轨",{exact:true})).toBeVisible();
    expect(model.calls).toHaveLength(0);
   }
   if (resumeReorder) {
    // Aggregate revisions also include late outcome reconciliation on restart.
    expect(requireVideoCreationDocument(before.creation_document!).shots.map(shot => shot.id)).toEqual(["video", "source", "graphic"]);
    expect(before.creation_budget).toEqual({ max_calls: 8, cost_policy: { kind: "unknown_allowed" } });
    const records = await Promise.all((await readdir(join(profile,"home/.onepix/data/agent/creation-intents-v1"))).filter(name => name.endsWith(".json")).map(async name => JSON.parse(await readFile(join(profile,"home/.onepix/data/agent/creation-intents-v1",name),"utf8"))));
    const retainedGrant = records.find(value => value.record?.operation_id === "task_session_operation_d4fd482782ba48bea7cd9ba6af");
    expect(retainedGrant?.record?.task_session_id).toBe(id);
    expect(createHash("sha256").update(JSON.stringify(retainedGrant.record)).digest("hex")).toBe(createHash("sha256").update(JSON.stringify(JSON.parse(await readFile(join(packet,"diagnostics/app19-original-grant.json"),"utf8")).record)).digest("hex"));
    expect(before.creation_document!.revision).toBe(14);
    expect(model.calls).toHaveLength(0);
   } else {
   if (resumeQuick) {
    const original = JSON.parse(await readFile(join(packet, "diagnostics/app27-original-grant.json"), "utf8"));
    const records = await Promise.all((await readdir(join(profile, "home/.onepix/data/agent/creation-intents-v1"))).filter(name => name.endsWith(".json")).map(async name => JSON.parse(await readFile(join(profile, "home/.onepix/data/agent/creation-intents-v1", name), "utf8"))));
    expect(records.find(value => value.record?.operation_id === original.record.operation_id)).toEqual(original);
    expect(requireVideoCreationDocument(before.creation_document!).shots[0]!.caption).toBe("第一轮：用户修改字幕");
    expect(model.calls).toHaveLength(0);
   } else {
   const caption=(await openWork()).getByLabel("镜头 1 字幕",{exact:true});await caption.fill("第一轮：用户修改字幕");await mutate("task-session:creation-edit", () => caption.press("Tab"));
   await expect.poll(async()=>{const v=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);return requireVideoCreationDocument(v.creation_document)?.shots[0]?.caption;},{timeout:15000}).toBe("第一轮：用户修改字幕");
   }
   await openWork();
   if (process.env.ONEPIX_LIVE_STAGE_QUICK_ACCEPTANCE) {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1280,1200));
    const handle = page.getByRole("button", {name: "拖动镜头 2 到目标镜头之前", exact: true});
    await expect(handle).toBeEnabled({timeout:15000});
    await expect(handle).toHaveAttribute("draggable", "true");
    await page.evaluate(() => {
      const events: unknown[] = [];
      (window as unknown as {liveDragEvents: unknown[]}).liveDragEvents = events;
      for (const type of ["mousedown", "mousemove", "mouseup", "dragstart", "dragover", "drop", "dragend"]) document.addEventListener(type, event => {
        const target = event.target as HTMLElement;
        events.push({type, at:Date.now(), tag:target.tagName, label:target.getAttribute("aria-label"), draggable:target.draggable});
      }, true);
    });
    await writeFile(info.outputPath("drag-before.json"), JSON.stringify({draggable:await handle.getAttribute("draggable"), summary:await page.getByRole("dialog").locator("h2").textContent(), detail:await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id)},null,2));
    try {
      const target = page.getByRole("button", {name:"拖动镜头 1 到目标镜头之前",exact:true});
      await handle.scrollIntoViewIfNeeded();
      const sourceBox = await handle.boundingBox(), targetBox = await target.boundingBox();
      await writeFile(info.outputPath("drag-coordinates.json"),JSON.stringify({sourceBox,targetBox,viewport:await page.evaluate(()=>({width:innerWidth,height:innerHeight}))},null,2));
      if(!sourceBox||!targetBox)throw Error("drag_box_missing");
      await page.bringToFront();
      await mutate("task-session:creation-edit", async () => {
        await page.mouse.move(sourceBox.x+sourceBox.width/2,sourceBox.y+sourceBox.height/2);
        await page.mouse.down();
        await page.mouse.move(sourceBox.x+sourceBox.width/2+10,sourceBox.y+sourceBox.height/2,{steps:5});
        await target.scrollIntoViewIfNeeded();
        const visibleTarget = await target.boundingBox();
        if(!visibleTarget || visibleTarget.y<0)throw Error("drag_target_outside_viewport");
        await writeFile(info.outputPath("drag-drop-coordinates.json"),JSON.stringify(visibleTarget,null,2));
        await page.mouse.move(visibleTarget.x+visibleTarget.width/2,visibleTarget.y+visibleTarget.height/2,{steps:20});
        await page.mouse.up();
      });
    } finally {
      await writeFile(info.outputPath("drag-events.json"), JSON.stringify(await page.evaluate(()=>(window as unknown as {liveDragEvents:unknown[]}).liveDragEvents),null,2));
    }
   } else await mutate("task-session:creation-edit", () => page.getByRole("button",{name:"下移镜头 1",exact:true}).click());
   await expect.poll(async()=>{const v=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);return requireVideoCreationDocument(v.creation_document)?.shots[0]?.id;},{timeout:15000}).toBe(requireVideoCreationDocument(before.creation_document!).shots[1]!.id);
   }
   await closeWork();
   await mutate("task-session:creation-undo", () => page.getByRole("button",{name:"撤销",exact:true}).click());
   await expect.poll(async()=>{const v=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);return requireVideoCreationDocument(v.creation_document)?.shots[0]?.id;},{timeout:15000}).toBe(requireVideoCreationDocument(before.creation_document!).shots[resumeReorder ? 1 : 0]!.id);
   await mutate("task-session:creation-redo", () => page.getByRole("button",{name:"重做",exact:true}).click());
   await expect.poll(async()=>{const v=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);return requireVideoCreationDocument(v.creation_document)?.shots[0]?.id;},{timeout:15000}).toBe(requireVideoCreationDocument(before.creation_document!).shots[resumeReorder ? 0 : 1]!.id);
   const final=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
   expect(requireVideoCreationDocument(final.creation_document!).audio_tracks).toEqual(requireVideoCreationDocument(before.creation_document!).audio_tracks);
   await openWork();
   if (process.env.ONEPIX_LIVE_STAGE_QUICK_ACCEPTANCE) {
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(860,760));
    await page.locator(".creation-shots > li").first().getByRole("checkbox").first().check();
    await page.getByLabel("起始秒", { exact: true }).fill("0");
    await page.getByLabel("结束秒", { exact: true }).fill("0.8");
    for (const track of requireVideoCreationDocument(final.creation_document!).audio_tracks.filter(track => track.role === "narration" && track.locked)) {
      await expect(page.getByLabel(`锁定旁白 ${track.id}`, { exact: true })).toBeChecked();
    }
    await page.getByLabel("选区修改意见", { exact: true }).focus();
    await expect(page.getByLabel("选区修改意见", { exact: true })).toBeFocused();
    await page.screenshot({ path: info.outputPath("direct-narrow-editor.png"), fullPage: true });
   }
   await page.getByLabel("选区修改意见",{exact:true}).fill("第三轮：保留旁白，微调画面");await page.getByRole("button",{name:"将选区意见带入对话",exact:true}).click();
   await expect(page.locator("#task-session-message")).toHaveValue(/第三轮/);
   // The explicit feedback keeps final review open until the new immutable preview exists.
   model.compose();
   await page.locator("#task-session-message").fill("按本轮字幕和镜头顺序修改合成新预览，保留原素材与音轨");
   await mutate("task-session:send", () => page.getByRole("button",{name:"开始",exact:true}).click());
   const executionRoot=join(profile,"home/.onepix/data/agent/composition-executions-v1");
   let lastProgress="",terminalFailure:string|undefined;
   // Allow the admitted per-stage budgets, recording transitions instead of a 180s total window.
   await expect.poll(async()=>{
    const current=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
    const latest=current.runs.at(-1);
    const executions=[];
    for(const name of await readdir(executionRoot)){
     if(!/^r[a-f0-9]+\.json$/u.test(name))continue;
     const envelope=JSON.parse(await readFile(join(executionRoot,name),"utf8"));
     if(envelope.record?.binding?.task_id===latest?.task_id)executions.push(envelope.record.attempts);
    }
    const progress=JSON.stringify({run:latest,phase:current.creation?.phase,executions});
    if(progress!==lastProgress){await appendFile(info.outputPath("compose-progress.jsonl"),JSON.stringify({at:Date.now(),progress:JSON.parse(progress)})+"\n");lastProgress=progress;}
    if(latest&&![...final.runs.map(run=>run.task_id)].includes(latest.task_id)&&["failed","cancelled"].includes(latest.status))terminalFailure=`compose_terminal:${progress}`;
    return Boolean(terminalFailure)||hasReviewedNewPreview(current,final.creation_document!);
   },{timeout:720000,intervals:[2000]}).toBe(true);
   if(terminalFailure)throw Error(terminalFailure);
   expect(model.calls.filter(call=>call.command)).toHaveLength(commandsBefore+1);
   await expect(page.getByRole("button",{name:/^(Confirm this version and continue|确认此版本并继续)$/u,exact:true})).toBeEnabled({timeout:30000});
   const composed=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);
   const newArtifact=composed.creation_document!.artifacts.find(artifact=>artifact.kind==="video"&&!final.creation_document!.artifacts.some(previous=>previous.id===artifact.id&&previous.revision===artifact.revision)&&composed.creation?.pending_review?.artifacts.items.some(ref=>ref.id===artifact.id&&ref.revision===artifact.revision));
   if(!newArtifact||newArtifact.kind!=="video")throw Error("new_preview_missing");
   const previewIndex=composed.creation_document!.artifacts.indexOf(newArtifact);
   await openWork();
   await page.locator(".creation-work > details").nth(previewIndex).locator(":scope > summary").click();
   await page.locator(".creation-work > details").nth(previewIndex).locator(".creation-preview-disclosure > summary").click();
   const video=page.locator(".creation-work > details").nth(previewIndex).locator("video");await expect(video).toBeVisible();
   await expect.poll(()=>video.evaluate(v=>(v as HTMLVideoElement).readyState),{timeout:15000}).toBeGreaterThanOrEqual(2);
   await video.evaluate(async v=>{const video=v as HTMLVideoElement;video.currentTime=0.5;await video.play();});
   await expect.poll(()=>video.evaluate(v=>(v as HTMLVideoElement).currentTime),{timeout:10000}).toBeGreaterThan(0.6);
   const playback=await video.evaluate(v=>{const media=v as HTMLVideoElement;return {currentTime:media.currentTime,duration:media.duration,readyState:media.readyState,error:media.error?{code:media.error.code,message:media.error.message}:null,previewSrc:media.currentSrc};});
   expect(playback.error).toBeNull();
   await writeFile(info.outputPath(`${item.kind}-playback.json`),JSON.stringify(playback,null,2));
   await page.screenshot({path:join(uiEvidence,`${item.kind}-interactive.png`),fullPage:true});
   await writeFile(join(uiEvidence,`${item.kind}-detail.json`),JSON.stringify(composed,null,2));
   await video.evaluate(v=>(v as HTMLVideoElement).pause());
   await closeWork();
   const saved=join(output,`${item.kind}-user-saved.mp4`);
   await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0]!.setContentSize(1280,900));
   await expect(page.locator(".workspace-root")).toHaveAttribute("data-viewport","wide",{timeout:30000});
   const runPanel=page.locator(".task-run-panel");
   const expand=page.getByRole("button",{name:/^(?:展开上下文面板|Expand context panel)$/});
   if(await expand.isVisible())await expand.click();
   await expect(runPanel).toBeVisible({timeout:30000});
   await expect(runPanel.getByRole("combobox",{name:/^(?:选择生成版本|Select generated version)$/})).toHaveValue(newArtifact.content.task_id,{timeout:30000});
   await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},saved);
   await mutate("history:save-video", () => runPanel.getByRole("button",{name:"保存最终视频",exact:true}).click());
   await expect.poll(async()=>{try{return (await readFile(saved)).length;}catch{return 0;}},{timeout:15000}).toBeGreaterThan(0);
   const originalBytes=await readFile(join(output,`${item.kind}.mp4`)),savedBytes=await readFile(saved);
   expect(createHash("sha256").update(savedBytes).digest("hex")).toBe(newArtifact.content.digest);
   expect(createHash("sha256").update(savedBytes).digest("hex")).not.toBe(createHash("sha256").update(originalBytes).digest("hex"));
   await mutate("task-session:creation-confirm-review", () => page.getByRole("button",{name:/^(Confirm this version and continue|确认此版本并继续)$/u,exact:true}).click());
   await expect.poll(async()=>{const current=await page.evaluate(id=>window.onePix.taskSession.get({schema_version:1,task_session_id:id}),id);return current.creation?.phase;},{timeout:30000}).toBe("completed");
   await writeFile(join(uiEvidence,`${item.kind}-export.json`),JSON.stringify({saved,sha256:createHash("sha256").update(savedBytes).digest("hex"),bytes:savedBytes.length,...playback},null,2));
  }
 }finally{await writeFile(info.outputPath("model-calls.json"),JSON.stringify(model.calls,null,2));await app.close();await model.close();}
});
async function buildHarness(main: string, host: string): Promise<void> {
  await Promise.all([
    bundleElectronFixture({
      entryPath: join(root, "tests/visual/fixtures/live-stage-media-main.ts"),
      outputPath: main,
    }),
    build({
      configFile: false, logLevel: "silent", base: "./",
      root: join(root, "apps/desktop/src/render-window"),
      build: {
        outDir: host, emptyOutDir: true, assetsDir: ".", cssCodeSplit: false,
        rollupOptions: {
          input: join(root, "apps/desktop/src/render-window/index.html"),
          output: {
            entryFileNames: "host.js", chunkFileNames: "[name].js",
            assetFileNames: (asset) => asset.names.some((name) => name.endsWith(".css")) ? "host.css" : "[name][extname]",
          },
        },
      },
    }),
  ]);
}
