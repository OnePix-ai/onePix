import {freshOutputRoot} from "../support/invocation-output.js";
import {cp,mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {createHash,randomUUID} from "node:crypto";
import {join,resolve} from "node:path";
import {expect,test} from "@playwright/test";
import {launchCleanupElectron} from "./support/configuration-cleanup-electron-evidence.js";

test("retained genuine local-source work opens through built Main Utility and existing source preview surfaces",async({},info)=>{
 test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit original-profile diagnostic; fresh mixed-project coverage is separate");
 test.setTimeout(200000);
 const packet=resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding/fix1");
 const source=process.env.ONEPIX_MIXED_UI_SOURCE;
 if(!source||!source.startsWith(join(packet,"fixtures/mixed-source-flow-")))throw Error("Exact completed original fixture required");
 const events=(await readFile(join(source,"native-child-events.jsonl"),"utf8")).trim().split("\n").map(line=>JSON.parse(line));
 expect(events.some(event=>event.event==="mixed_current_work")).toBe(true);expect(events.at(-1).event).toBe("owner_shutdown");
 const profile=info.outputPath(`asset-understanding-${randomUUID()}`),data=join(profile,"home/.onepix/data"),agent=join(data,"agent");await mkdir(agent,{recursive:true});
 const manifest:Array<{source:string;destination:string;sha256:string;bytes:number}>=[];
 const record=async(from:string,to:string):Promise<void>=>{for(const entry of await readdir(from,{withFileTypes:true})){if(entry.isSymbolicLink())throw Error("Fixture symlink refused");const a=join(from,entry.name),b=join(to,entry.name);if(entry.isDirectory())await record(a,b);else {const bytes=await readFile(a);expect(await readFile(b)).toEqual(bytes);manifest.push({source:a,destination:b,sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length});}}};
 for(const entry of await readdir(source,{withFileTypes:true})){if(!entry.isDirectory()||!(entry.name.startsWith("creation-")||["tasks","task-sessions","task-session-search","workspace-owners-v1","workspace-imports-v1","workspace-operations-v1","planes"].includes(entry.name)))continue;const target=entry.name==="tasks"?join(data,"tasks"):join(agent,entry.name);await cp(join(source,entry.name),target,{recursive:true});await record(join(source,entry.name),target);}
 await writeFile(info.outputPath("retained-history-copy.json"),JSON.stringify({source,profile,manifest},null,2));
 const original=await launchCleanupElectron(profile, { observeRequests: true });
 let bodyError: unknown;
 try{
  const page=await original.application.firstWindow({timeout:20000});await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}})).toBe(true);
  await page.getByRole("button",{name:"Local source work",exact:true}).first().click();
  await page.getByRole("button",{name:/查看当前作品/}).click({timeout:90000});const work=page.getByRole("dialog").locator(".creation-work");
  const sources=work.getByRole("region",{name:"素材来源"});await expect(sources).toBeVisible();await expect(sources.locator(":scope > details")).toHaveCount(6);
  const changed=sources.locator(":scope > details").filter({hasText:"来源内容已变更"}).first();await changed.locator(":scope > summary").click();await expect(changed).toContainText("受影响镜头：3");
  await expect(changed.getByRole("button",{name:"请求刷新来源",exact:true})).toBeEnabled();
  await changed.getByText("查看图像预览",{exact:true}).click();await expect.poll(()=>changed.locator("img").evaluate((image:HTMLImageElement)=>image.complete&&image.naturalWidth>0)).toBe(true);
  await page.screenshot({path:info.outputPath("retained-source-status.png"),fullPage:true});
  const videoDetails=work.locator(":scope > details").filter({hasText:"视频产物"}).last();await videoDetails.locator(":scope > summary").click();await videoDetails.getByText("查看视频预览",{exact:true}).click();const video=videoDetails.locator("video");await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.readyState)).toBeGreaterThanOrEqual(1);await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.duration)).toBeGreaterThan(5.9);
  await video.evaluate(async(element:HTMLVideoElement)=>{element.muted=true;await element.play();});await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.currentTime)).toBeGreaterThan(0.2);await video.evaluate((element:HTMLVideoElement)=>{element.pause();element.currentTime=5.2;});await expect.poll(()=>video.evaluate((element:HTMLVideoElement)=>element.seeking)).toBe(false);await page.screenshot({path:info.outputPath("retained-current-export-preview.png"),fullPage:true});
  await page.getByRole("dialog").getByRole("button",{name:"关闭",exact:true}).click();await page.getByTestId("configuration-nav").getByRole("button",{name:/^(Settings|设置)$/u}).click();await page.getByRole("combobox", { name: /^(?:Interface language|界面语言)$/u }).selectOption("en-US");
  await page.getByRole("button",{name:"Local source work",exact:true}).first().click();
  await page.getByRole("button",{name:/^View Current work/}).click({timeout:90000});await expect(work).toBeVisible();
  const englishSources=work.getByRole("region",{name:"Source materials"});await expect(englishSources).toBeVisible();
  const englishChanged=englishSources.locator(":scope > details").filter({hasText:"Source content changed"}).first();if(!await englishChanged.evaluate((element:HTMLDetailsElement)=>element.open))await englishChanged.locator(":scope > summary").click();
  await expect(englishChanged).toContainText("Affected shots: 3");await expect(englishChanged).toContainText("Last checked:");await expect(englishChanged.getByRole("button",{name:"Request source refresh",exact:true})).toBeEnabled();
  await page.screenshot({path:info.outputPath("retained-source-status-en.png"),fullPage:true});
  await page.getByRole("dialog").getByRole("button",{name:"Close",exact:true}).click();
  for(const name of ["Styles","Knowledge","Skill library","Settings"])await expect(page.getByTestId("configuration-nav").getByRole("button",{name,exact:true})).toBeVisible();
  await page.locator(".new-task-button").click();await expect(page.locator(".new-agent-task-composer")).toBeVisible();await page.screenshot({path:info.outputPath("existing-agent-surface.png"),fullPage:true});await page.locator(".creation-mode-switch").click();await expect(page.locator(".quick-create-form")).toBeVisible();await page.screenshot({path:info.outputPath("existing-one-click-surface.png"),fullPage:true});
 }catch(error){bodyError=error;}finally{
  try {
   for(const page of original.application.windows())await page.goto("about:blank");
   await original.close();
  }catch(closeError){if(bodyError)throw new AggregateError([bodyError,closeError],"UI assertion and original shutdown failed");throw closeError;}
  finally{await cp(info.outputDir,join(freshOutputRoot("asset-understanding-ui"),"captured-output"),{recursive:true});}
 }
 if(bodyError)throw bodyError;
});
