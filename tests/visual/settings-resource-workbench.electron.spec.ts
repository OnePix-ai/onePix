import {PNG} from "pngjs";
import { createRequire } from "node:module";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { _electron, expect, test, type TestInfo } from "@playwright/test";
import { styleSourceBodySchema, type ResourceRevisionRef } from "@onepix/domain";
import { observeElectronProcess, onePixElectronArgs } from "../e2e/support/onepix-electron-launch.js";
import { source as representativeStyle } from "../../packages/resources/test/style-profile-fixture.js";
import { desktopCreationResourcePolicyKeys } from "../../packages/node-engine/src/internal/utility/resources/creation-access.js";
import { createDesktopCreationResourceSources } from "../../packages/node-engine/src/internal/utility/resources/sources.js";
import { prepareOnePixUserDataLayout } from "../../apps/desktop/src/main/onepix-user-data-bootstrap.js";

// Exercise a normal installed workbench. Keep the two real initialization
// phases separate, as in the desktop host. Each test owns its settings,
// resource lifecycle, style projections, preview renders and media permissions.
const cacheNames = ["packaged-resource-cache-v1", `knowledge-index-${desktopCreationResourcePolicyKeys.knowledge}`];
let seedRoot: string;
let seed: Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
test.beforeAll(async ({}, info) => {
  await import("../support/configure-record-lease.js");
  seedRoot = await mkdtemp(join(info.project.outputDir, "workbench-seed-"));
  const signal = new AbortController().signal;
  seed = await createDesktopCreationResourceSources({
    root: seedRoot, resourcesRoot: resolve("resources"), policyKeys: desktopCreationResourcePolicyKeys,
    now: () => new Date().toISOString(), signal, deferredKnowledgeSignal: signal,
  });
});
test.beforeAll(async () => {
  await seed.ensureKnowledge();
  for (const { metadata } of await seed.inventory.headers("knowledge")) {
    await seed.readiness.assert(metadata.ref);
  }
});

async function isolatedProfile(info: TestInfo): Promise<string> {
  const profile = info.outputPath("isolated-profile");
  const home = join(profile, "home");
  await mkdir(home, { recursive: true, mode: 0o700 });
  const layout = await prepareOnePixUserDataLayout(home);
  await Promise.all(cacheNames.map(name =>
    cp(join(seedRoot, name), join(layout.agentRoot, name), {
      recursive: true,
      filter: source => !source.endsWith("record-namespace.lock"),
    }),
  ));
  return profile;
}

test("loads shared Style and Skill settings within the existing narrow and normal regions", async ({}, info) => {
  test.setTimeout(90000);
  const profile = await isolatedProfile(info);
  const app = await _electron.launch({
    args: onePixElectronArgs(profile, ["--force-color-profile=srgb", "--lang=en-US"]),
    executablePath: createRequire(import.meta.url)("electron") as string,
    cwd: resolve("."), chromiumSandbox: true,
    env: {...process.env, ONEPIX_E2E_TEST_MODE:"1"}, timeout:30000,
  });
  const observe=observeElectronProcess(app,profile);
  try {
    const page=await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:30000}).toBe(true);
    for(const size of [{width:1280,height:900},{width:860,height:760}]){
      await app.evaluate(({BrowserWindow},value)=>BrowserWindow.getAllWindows()[0]!.setContentSize(value.width,value.height),size);
      await expect(page.locator("main")).toHaveAttribute("data-layout", size.width === 1280 ? "wide" : "medium");
      // DSH keeps the full-width footer mounted until its rail transition settles.
      const nav = page.locator(`.studio-navigation[data-collapsed="${size.width === 860}"]`)
        .getByRole("navigation", { name: "配置", exact: true });
      await expect(nav).toBeVisible();
      const baseline=await nav.boundingBox();
      await nav.getByRole("button",{name:"资产",exact:true}).click();
      await page.getByRole("tab",{name:"样式",exact:true}).click();
      await expect(page.getByRole("tab",{name:"样式",exact:true})).toHaveAttribute("aria-selected","true");
      await expect(page.locator(".render-style-table tbody tr").first()).toBeVisible({timeout:30000});
      await expect(page.locator("main .render-style-state[role=alert]")).toHaveCount(0);
      await page.locator(".render-style-name").first().click();
      if(await page.getByRole("button",{name:"打开资产"}).isVisible().catch(()=>false))await page.getByRole("button",{name:"打开资产"}).click();
      await expect(page.getByRole("checkbox",{name:"简述"})).toBeVisible({timeout:30000});
      const styleFooter=page.locator(".typed-resource-editor .typed-resource-actions");
      await expect(styleFooter).toBeVisible();
      expect(await styleFooter.evaluate(element=>{const outer=element.getBoundingClientRect();return [...element.querySelectorAll("button")].every(button=>{const box=button.getBoundingClientRect();return box.left>=outer.left-1&&box.right<=outer.right+1&&box.height<=40;});})).toBe(true);
      await page.screenshot({path:info.outputPath(`${size.width}-style.png`),fullPage:true});
      if(await page.locator(".workspace-drawer-backdrop").isVisible().catch(()=>false))await page.keyboard.press("Escape");
      await nav.getByRole("button",{name:"技能",exact:true}).click();
      await expect(page.getByRole("heading",{name:"技能库",exact:true}).first()).toBeVisible();
      const skillRow=page.locator(".skill-table tbody tr").first();
      await expect(skillRow).toBeVisible({timeout:30000});
      await expect(page.locator("main .library-error")).toHaveCount(0);
      await skillRow.locator(".library-row-select").click();
      if(await page.getByRole("button",{name:"打开技能"}).isVisible().catch(()=>false))await page.getByRole("button",{name:"打开技能"}).click();
      await expect(page.getByLabel("方法描述")).toBeVisible({timeout:30000});
      const skillFooter=page.locator(".typed-resource-editor .typed-resource-actions");
      await expect(skillFooter).toBeVisible();
      expect(await skillFooter.evaluate(element=>{const outer=element.getBoundingClientRect();return [...element.querySelectorAll("button")].every(button=>{const box=button.getBoundingClientRect();return box.left>=outer.left-1&&box.right<=outer.right+1&&box.height<=40;});})).toBe(true);
      const geometry=await skillRow.evaluate(row=>{
        const outer=row.getBoundingClientRect();
        return {outer:{left:outer.left,right:outer.right},children:[...row.querySelectorAll(":scope > td")].map(item=>{const box=item.getBoundingClientRect();return {left:box.left,right:box.right};})};
      });
      expect(geometry.children).toHaveLength(6);
      expect(geometry.children.every(child=>child.left>=geometry.outer.left-1&&child.right<=geometry.outer.right+1)).toBe(true);
      expect(await nav.boundingBox()).toEqual(baseline);
      await page.screenshot({path:info.outputPath(`${size.width}-skill.png`),fullPage:true});
      if(await page.locator(".workspace-drawer-backdrop").isVisible().catch(()=>false))await page.keyboard.press("Escape");
    }
  } finally {await app.close();await observe();}
});

test("loads actual custom Style preview bytes in the existing detail with video controls", async ({}, info) => {
  test.setTimeout(240000);
  const profile = await isolatedProfile(info);
  const app=await _electron.launch({args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]),executablePath:createRequire(import.meta.url)("electron") as string,cwd:resolve("."),chromiumSandbox:true,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1"},timeout:30000});
  const observe=observeElectronProcess(app,profile);
  try {
    const page=await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:30000}).toBe(true);
    const result=await page.evaluate(async body=>{
      const id="style.preview-smoke",target={kind:"workspace" as const};
      const call=async(action:any)=>{
        const response=await window.onePix.taskResources.settings({target,action});
        if(response.kind!=="settings")throw Error(JSON.stringify(response));
        return response.value;
      };
      const saved=await call({kind:"save_style",id,expected_revision:null,fields:{name:"Preview Smoke",summary:"Local representative preview",applicability:{stages:[],tags:[],languages:[],condition:""}},body});
      if(saved.kind!=="mutation")throw Error("style_save_missing");
      const identity={kind:"style" as const,id,scope:{kind:"global" as const}};
      const get=async()=>{const value=await call({kind:"get",identity});if(value.kind!=="get"||!value.descriptor)throw Error("style_header_missing");return value.descriptor;};
      let header=await get();
      const validated=await call({kind:"lifecycle",resource_kind:"style",action:"validate",id,expected_revision:header.ref.revision,expected_state_revision:header.state_revision});
      if(validated.kind!=="mutation")throw Error("style_validation_missing");
      header=await get();
      const projected=await call({kind:"lifecycle",resource_kind:"style",action:"rebuild_projection",id,expected_revision:header.ref.revision,expected_state_revision:header.state_revision});
      if(projected.kind!=="mutation")throw Error("style_projection_missing");
      header=await get();
      return {ref:header.ref,status:header.status,settlement:projected.outcome.settlement};
    },representativeStyle().body);
    expect(result.status.projection.state).toBe("ready");
    expect(result.status.effective_ref).toEqual(result.ref);
    const nav=page.getByRole("navigation",{name:"配置",exact:true});
    await nav.getByRole("button",{name:"资产",exact:true}).click();
    await page.getByRole("tab",{name:"样式",exact:true}).click();
    await page.getByRole("searchbox",{name:"搜索样式"}).fill("Preview Smoke");
    const card=page.locator(".render-style-table tbody tr").filter({hasText:"Preview Smoke"});
    await expect(card).toBeVisible({timeout:30000});
    await card.locator(".render-style-name").click();
    if(await page.getByRole("button",{name:"打开资产",exact:true}).isVisible().catch(()=>false))await page.getByRole("button",{name:"打开资产",exact:true}).click();
    if(await page.getByRole("button",{name:"展开上下文面板"}).isVisible().catch(()=>false))await page.getByRole("button",{name:"展开上下文面板"}).click();
    const video=page.getByTestId("style-preview-media").locator("video");
    await expect(video).toBeVisible({timeout:30000});
    await expect.poll(()=>video.evaluate(element=>(element as HTMLVideoElement).readyState),{timeout:30000}).toBeGreaterThanOrEqual(1);
    const media=await video.evaluate(element=>{const video=element as HTMLVideoElement;return {ready:video.readyState,duration:video.duration,width:video.videoWidth,height:video.videoHeight,src:video.currentSrc};});
    expect(media.ready).toBeGreaterThanOrEqual(1);
    expect(media.duration).toBeGreaterThan(0);
    expect(media.width).toBeGreaterThan(0);
    expect(media.src).toContain("onepix-media://");
    await video.evaluate(async element=>{await (element as HTMLVideoElement).play();});
    await expect.poll(()=>video.evaluate(element=>(element as HTMLVideoElement).currentTime),{timeout:10000}).toBeGreaterThan(0.05);
    const playedSeconds=await video.evaluate(element=>(element as HTMLVideoElement).currentTime);
    await writeFile(info.outputPath("media.json"),JSON.stringify({ref:result.ref,media,playedSeconds},null,2));
    await video.scrollIntoViewIfNeeded();
    await video.screenshot({path:info.outputPath("video-controls.png")});
    const footer=page.locator(".typed-resource-editor .typed-resource-actions");
    await footer.scrollIntoViewIfNeeded();
    const footerLayout=await footer.evaluate(element=>{
      const outer=element.getBoundingClientRect();
      return {left:outer.left,right:outer.right,buttons:[...element.querySelectorAll("button")].map(button=>{const box=button.getBoundingClientRect();return {left:box.left,right:box.right,height:box.height,whiteSpace:getComputedStyle(button).whiteSpace};})};
    });
    expect(footerLayout.buttons.length).toBeGreaterThanOrEqual(6);
    expect(footerLayout.buttons.every(button=>button.left>=footerLayout.left-1&&button.right<=footerLayout.right+1&&button.height<=40&&button.whiteSpace==="nowrap")).toBe(true);
    await footer.screenshot({path:info.outputPath("footer-actions.png")});
    await page.screenshot({path:info.outputPath("loaded-preview.png"),fullPage:true});
  } finally {await app.close();await observe();}
});

test("prepares protected Style from the existing preview action and plays its fresh actual media",async({},info)=>{
 test.setTimeout(240000);
 const profile = await isolatedProfile(info);
 const launchOptions={args:onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]),executablePath:createRequire(import.meta.url)("electron") as string,cwd:resolve("."),chromiumSandbox:true,env:{...process.env,ONEPIX_E2E_TEST_MODE:"1"},timeout:30000};
 await writeFile(info.outputPath("original-launch.json"),JSON.stringify({executable:launchOptions.executablePath,argv:launchOptions.args,cwd:launchOptions.cwd,timeout_ms:launchOptions.timeout,chromiumSandbox:true},null,2));
 const app=await _electron.launch(launchOptions),child=app.process();const observe=observeElectronProcess(app,profile);await writeFile(info.outputPath("original-child.json"),JSON.stringify({pid:child.pid,executable:child.spawnfile,argv:child.spawnargs},null,2));
 try{
  const page=await app.firstWindow();await page.waitForLoadState("domcontentloaded");
  await expect.poll(()=>page.evaluate(async()=>{try{await window.onePix.health.get();return true;}catch{return false;}}),{timeout:30000}).toBe(true);
  const readSource=async(id:string,expected?:ResourceRevisionRef)=>{
   const source=await page.evaluate(async id=>{
    const result=await window.onePix.taskResources.settings({target:{kind:"workspace"},action:{kind:"get",identity:{kind:"style",id,scope:{kind:"global"}}}});
    if(result.kind!=="settings"||result.value.kind!=="get"||!result.value.descriptor)throw Error(JSON.stringify(result));
    const descriptor=result.value.descriptor;let text="",offset=0;
    for(let count=0;count<64;count++){
     const response=await window.onePix.taskResources.settings({target:{kind:"workspace"},action:{kind:"read",page:{ref:descriptor.ref,offset,limit:65536}}});
     if(response.kind!=="settings"||response.value.kind!=="read")throw Error(JSON.stringify(response));
     const value=response.value.page;
     if(!value.current_state||value.offset!==offset||JSON.stringify(value.ref)!==JSON.stringify(descriptor.ref)||value.current_state.state_revision!==descriptor.state_revision||JSON.stringify(value.current_state.status)!==JSON.stringify(descriptor.status))throw Error("Exact Style source changed while reading");
     text+=value.text;
     if(value.next_offset===undefined)return {descriptor,body_summary:result.value.body_summary,text};
     if(value.next_offset<=offset)throw Error("Style source cursor did not advance");
     offset=value.next_offset;
    }
    throw Error("Style source exceeded its read bound");
   },id);
   if(expected)expect(source.descriptor.ref).toEqual(expected);
   return {descriptor:source.descriptor,body_summary:source.body_summary,body:styleSourceBodySchema.parse(JSON.parse(source.text))};
  };
  const read=async()=>{
   const source=await readSource("onepix-neutral");
   if(source.body.schema_version!==2||source.body.style_type!=="preset")throw Error("Protected preview requires the current preset source");
   const components=await Promise.all([source.body.spec.layout,source.body.spec.brand].map(ref=>{
    if(!ref)throw Error("Protected preset requires exact layout and brand components");
    return readSource(ref.id,ref);
   }));
   return {...source,components};
  };
  const original=await read();expect(original.descriptor!.system_protected).toBe(true);expect(original.descriptor!.status.projection.state).toBe("not_required");
  const nav=page.getByRole("navigation",{name:"配置",exact:true});await nav.getByRole("button",{name:"资产",exact:true}).click();
      await page.getByRole("tab",{name:"样式",exact:true}).click();await page.getByRole("searchbox",{name:"搜索样式"}).fill(original.descriptor!.name);
  // Layout and brand components share the preset's name prefix.
  const preset = page.locator(".render-style-table").getByRole("button", {
    name: `选择${original.descriptor!.name}`, exact: true,
  });
  await expect(preset).toBeVisible({ timeout: 30000 });
  await preset.click();
  await expect(preset).toHaveAttribute("aria-pressed", "true");
  if(await page.getByRole("button",{name:"打开资产",exact:true}).isVisible().catch(()=>false))await page.getByRole("button",{name:"打开资产",exact:true}).click();
    if(await page.getByRole("button",{name:"展开上下文面板"}).isVisible().catch(()=>false))await page.getByRole("button",{name:"展开上下文面板"}).click();
  const action=page.getByTestId("style-preview-media").getByRole("button",{name:"本地渲染预览",exact:true});await expect(action).toBeEnabled();await action.click();
  const video=page.getByTestId("style-preview-media").locator("video");await expect(video).toBeVisible({timeout:200000});await expect.poll(()=>video.evaluate(element=>(element as HTMLVideoElement).readyState),{timeout:30000}).toBeGreaterThanOrEqual(2);
  const current=await read();expect(current.descriptor!.ref).toEqual(original.descriptor!.ref);expect(current).toEqual(original);expect(current.descriptor!.status.projection.state).toBe("not_required");
  await video.evaluate(async element=>{const video=element as HTMLVideoElement;await video.play();await new Promise<void>(resolve=>video.requestVideoFrameCallback(()=>resolve()));video.pause();});
  const media=await video.evaluate(async element=>{const video=element as HTMLVideoElement;if(video.currentTime>0){await new Promise<void>(resolve=>{video.requestVideoFrameCallback(()=>resolve());video.currentTime=0;});}return {src:video.currentSrc,width:video.videoWidth,height:video.videoHeight,timepoint:video.currentTime,duration:video.duration};});
  const picture=PNG.sync.read(await video.screenshot({path:info.outputPath("protected-preview.png")}));let nonempty=0,sampled=0;
  for(let y=Math.floor(picture.height*.08);y<Math.floor(picture.height*.73);y++)for(let x=Math.floor(picture.width*.1);x<Math.floor(picture.width*.9);x++){const at=(y*picture.width+x)*4;sampled++;if(picture.data[at]!>0||picture.data[at+1]!>0||picture.data[at+2]!>0)nonempty++;}
  const visiblePicture={sampled_pixels:sampled,nonempty_rgb_pixels:nonempty,region:{left_fraction:.1,right_fraction:.9,top_fraction:.08,bottom_fraction:.73},boundary:"Actual presented video screenshot; lower native controls and edge overlays excluded. No renderer canvas/CORS relaxation."};
  await writeFile(info.outputPath("protected-preview-evidence.json"),JSON.stringify({original,current,media,visiblePicture},null,2));
  expect(media.src).toContain("onepix-media://");expect(visiblePicture.nonempty_rgb_pixels).toBeGreaterThan(0);expect(media.width).toBe(1080);expect(media.height).toBe(1920);expect(media.timepoint).toBe(0);await video.screenshot({path:info.outputPath("protected-preview.png")});await page.screenshot({path:info.outputPath("protected-existing-surface.png"),fullPage:true});await writeFile(info.outputPath("protected-preview-evidence.json"),JSON.stringify({original,current,media,visiblePicture},null,2));
 }finally{await app.close();await observe();await writeFile(info.outputPath("original-child-terminal.json"),JSON.stringify({pid:child.pid,exit_code:child.exitCode,signal:child.signalCode,app_close_completed:true},null,2));expect(child.exitCode!==null||child.signalCode!==null).toBe(true);}
});
