import {copyHistoricalProfile} from "../support/historical-profile.js";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { _electron, expect, test } from "@playwright/test";
import { onePixElectronArgs } from "../e2e/support/onepix-electron-launch.js";
import { listenCreationModelFixture } from "./fixtures/live-stage-model-server.js";

test("preserves resource navigation and narrow existing-task editing surfaces", async ({}, info) => {
  // Two viewport sizes each visit five libraries with 15s heading and 60s load waits.
  test.setTimeout(1080000);
  test.skip(process.env.ONEPIX_ORIGINAL_PROVENANCE_DIAGNOSTIC!=="1","Explicit historical-profile navigation diagnostic");
  const root = resolve(".");
  const reused = process.env.ONEPIX_LIVE_STAGE_REUSE;
  if (!reused) throw Error("Retained isolated profile required");
  const isolated = await copyHistoricalProfile(reused,info.outputPath("replayed-work"));
  const profile = join(isolated, "app-profile");
  const records = join(profile, "home/.onepix/data/agent/composition-executions-v1");
  const snapshot = async () => Object.fromEntries(await Promise.all((await readdir(records)).filter(name => name.endsWith(".json")).sort().map(async name => [name, createHash("sha256").update(await readFile(join(records,name))).digest("hex")])));
  const before = await snapshot();
  const model = await listenCreationModelFixture();
  const app = await _electron.launch({
    args: onePixElectronArgs(profile,["--force-color-profile=srgb","--lang=en-US"]).map(arg=>arg.endsWith("onepix-home-electron-main.cjs")?join(root,"tests/visual/fixtures/live-stage-electron-main.cjs"):arg),
    executablePath:createRequire(import.meta.url)("electron") as string, cwd:root, chromiumSandbox:true,
    env:{...process.env,ONEPIX_E2E_TEST_MODE:"1",ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES:"1"},timeout:30000,
  });
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    const results = [];
    for(const size of [{width:1280,height:900},{width:860,height:760}]) {
      await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0]!.setContentSize(size.width,size.height),size);
      const nav = page.getByRole("navigation",{name:"配置",exact:true});
      await expect(nav).toBeVisible();
      const baseline = await nav.boundingBox();
      for(const [name,heading] of [["资产","资产"],["记忆","记忆"],["知识","知识"],["技能","技能库"],["设置","服务商"]] as const) {
        const button = nav.getByRole("button",{name,exact:true});
        await button.click();
        await expect(button).toHaveAttribute("aria-current","page");
        await expect(page.getByRole("heading",{name:heading,exact:true}).first()).toBeVisible({timeout:15000});
        await expect(page.locator("main").getByText("加载中",{exact:true})).toHaveCount(0,{timeout:60000});
        await expect(page.locator("main .render-style-state[role=alert], main .library-error")).toHaveCount(0);
        if(name==="资产"){await page.getByRole("tab",{name:"样式",exact:true}).click();await expect(page.locator(".render-style-toolbar")).toBeVisible();}
        if(["记忆","知识","技能"].includes(name))await expect(page.locator(".library-list-region")).not.toBeEmpty();
        expect(await nav.boundingBox()).toEqual(baseline);
        await page.screenshot({path:info.outputPath(`${size.width}-${name}.png`),fullPage:true});
        results.push({size,name,navigation:await nav.boundingBox(),headings:await page.locator("main h1, main h2").allTextContents()});
      }
    }
    await page.getByRole("button",{name:"direct",exact:true}).click();
    await page.getByText("交互继续修改 · 新一轮授权",{exact:true}).click();
    const cost = page.getByLabel("费用上限（记账单位）",{exact:true});
    await cost.scrollIntoViewIfNeeded();
    await cost.focus();
    await expect(cost).toBeFocused();
    await page.screenshot({path:info.outputPath("narrow-intent-cost.png"),fullPage:true});
    expect(await snapshot()).toEqual(before);
    expect(model.calls).toHaveLength(0);
    await writeFile(info.outputPath("navigation.json"),JSON.stringify({results,executionRecords:before,modelCalls:model.calls},null,2));
  } finally { await app.close(); await model.close(); }
});
