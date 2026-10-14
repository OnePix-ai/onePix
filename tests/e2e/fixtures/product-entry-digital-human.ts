import {PNG} from "pngjs";
import {createHash} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {expect,type Page,type ElectronApplication} from "@playwright/test";
import {pipelineCheckpointSchema,taskIdSchema} from "@onepix/domain";
import {readJsonl} from "./product-entry-jsonl.cjs";

/** Real Product form and task.start; preserve the original downstream failure, never claim a completed DH video. */
export async function exerciseOriginalDigitalHuman(input:{page:Page;app:ElectronApplication;profile:string;owned:string;ipc:string;origin:string;textProfile:string;calls:readonly {operation:string;prompt:string;content:string}[]}){
 const {page,profile,owned,ipc,origin,textProfile,calls}=input;
 const profiles=await page.evaluate(async origin=>{
  const media=await window.onePix.providers.create({alias:"Original digital human media",template_id:"dashscope-media"});
  await window.onePix.providers.setCredential(media.profile_id,{kind:"bearer",secret:"synthetic-local-fixture-only"});
  await window.onePix.providers.update({profile_id:media.profile_id,enabled:true});
  const speech=await window.onePix.providers.create({alias:"Original digital human speech",template_id:"chatterbox-local"});
  await window.onePix.providers.update({profile_id:speech.profile_id,enabled:true,endpoint:{origin}});
  return {media:media.profile_id,speech:speech.profile_id};
 },origin);
 await page.locator(".new-task-button").click();
 await page.getByRole("switch",{name:"Manual parameters",exact:true}).click();
 await page.getByRole("button",{name:"Avatar",exact:true}).click();
 await page.getByRole("button",{name:"Product",exact:true}).click();
 for(const [label,selection] of [
  ["Narration provider",[textProfile,"ollama","entry-model",null]],
  ["Character provider",[profiles.media,"dashscope","wan2.7-image",null]],
  ["Create video provider",[profiles.media,"dashscope","wan2.7-r2v-2026-06-12",null]],
  ["Speech",[profiles.speech,"chatterbox-local","chatterbox",null]],
 ] as const)await page.getByRole("combobox",{name:label,exact:true}).selectOption(JSON.stringify(selection));
 const voice=page.getByRole("combobox",{name:"Voice",exact:true});await expect(voice).toHaveJSProperty("tagName","INPUT");await expect(voice).toBeEditable();await voice.fill("original-local-voice");
 for(const role of ["character","product"]){const picker=page.locator(".role-picker").filter({has:page.getByRole("button",{name:`Select ${role}`,exact:true})});await picker.getByRole("button",{name:`Select ${role}`,exact:true}).click();await expect(picker.getByText("Selected",{exact:true})).toBeVisible();}
 await page.getByRole("textbox",{name:"Product name",exact:true}).fill("onePix source camera");
 await page.getByRole("textbox",{name:"Narration",exact:true}).fill("");
 for(const width of [1280,860]){await page.setViewportSize({width,height:800});const geometry=await page.evaluate(()=>({clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth,innerWidth,innerHeight,outerWidth,outerHeight,devicePixelRatio,visible_buttons:[...document.querySelectorAll("button")].filter(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0).length}));expect(geometry.clientWidth).toBe(width);expect(geometry.scrollWidth).toBeLessThanOrEqual(width);expect(geometry.visible_buttons).toBeGreaterThan(0);const png=await page.screenshot({path:join(owned,`digital-human-original-form-${width}.png`),fullPage:true,scale:"css"});expect(PNG.sync.read(png).width).toBe(width);await writeFile(join(owned,`digital-human-original-form-${width}-geometry.json`),JSON.stringify({...geometry,viewport:page.viewportSize(),screenshot_scale:"css",scope:"Actual responsive rendered viewport, not native-window resize"}));}
 await page.getByRole("button",{name:"Create",exact:true}).click();
 await expect.poll(()=>calls.filter(row=>row.operation==="DIGITAL_HUMAN_PRODUCT_SCRIPT_V1").length,{timeout:90000,intervals:[1000,2000]}).toBe(1);
 const entries=readJsonl(ipc).trim().split("\n").map(line=>JSON.parse(line));
 const start=entries.findLast(row=>row.event==="request"&&row.channel==="task:start");
 const taskId=taskIdSchema.parse(start?.request.task_id),directory=join(profile,"home/.onepix/runtime-v1/data/tasks",taskId);
 const checkpoint=async()=>pipelineCheckpointSchema.parse(JSON.parse(await readFile(join(directory,"checkpoint.json"),"utf8")));
 await expect.poll(async()=>(await checkpoint()).completed_stage,{timeout:90000,intervals:[1000,2000]}).toBe("resolve_script");
 const script=calls.find(row=>row.operation==="DIGITAL_HUMAN_PRODUCT_SCRIPT_V1")!;
 const saved=await checkpoint();expect(saved.task_id).toBe(taskId);expect(saved.context).toMatchObject({task_id:taskId,resolved_script:script.content});expect(script.prompt).toContain("onePix source camera");
 await expect.poll(async()=>JSON.parse(await readFile(join(directory,"run.json"),"utf8")).status,{timeout:90000,intervals:[1000,2000]}).toBe("failed");
 const records=[];
 for(const name of ["run.json","checkpoint.json","metadata.json","resource-usage.json"]){const bytes=await readFile(join(directory,name));records.push({path:join(directory,name),bytes:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),value:JSON.parse(bytes.toString())});}
 const usage=records.find(row=>row.path.endsWith("resource-usage.json"))!.value;
 expect(usage.task_id).toBe(taskId);expect(usage.snapshot.generation_requests).toBeGreaterThanOrEqual(1);expect(usage.snapshot.input_tokens).toBeGreaterThan(0);expect(usage.snapshot.output_tokens).toBeGreaterThan(0);expect(usage.requests.some((row:{validated:boolean})=>row.validated)).toBe(true);
 await writeFile(join(owned,"digital-human-original-script.json"),JSON.stringify({scope:"Real Product form/task.start/script generation/current task accounting; original downstream failure preserved, no completed digital-human video claimed",task_id:taskId,start,script,records},null,2));
 await page.screenshot({path:join(owned,"digital-human-script-downstream-failure.png"),fullPage:true});
}
