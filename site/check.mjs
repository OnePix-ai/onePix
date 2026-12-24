import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { chromium } from "@playwright/test";

const root = new URL("../dist/pages/", import.meta.url);
const index = new URL("index.html", root);
const repo = "https://github.com/OnePix-ai/onePix";
const html = await readFile(index, "utf8");
assert.match(html, /<html lang="zh-CN"/);
assert.doesNotMatch(html, /\{\{/);
const version = html.match(/<meta name="onepix-release" content="(v\d+\.\d+\.\d+)"/)?.[1];
assert.ok(version);
const checksums = "SHA256SUMS-" + version + ".txt";
const files = [".nojekyll", "assets", "index.html", "site.css", "site.js"];
if (html.includes('href="' + checksums + '"')) files.push(checksums);
assert.deepEqual((await readdir(root)).sort(), files.sort());
const browser = await chromium.launch(process.env.BROWSER_BIN ? {executablePath: process.env.BROWSER_BIN} : {});
try {
  for (const width of [1440, 1024, 768, 390, 320]) {
    const page = await browser.newPage({viewport: {width, height: 900}, reducedMotion: "reduce"});
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {value: {
        writeText: async text => { window.copied = text; }
      }});
    });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("requestfailed", request => errors.push(request.url()));
    page.setDefaultTimeout(5000);
    await page.goto(index.href);
    for (const lang of ["zh-CN", "en"]) {
      await page.locator('html[lang="' + lang + '"]').waitFor();
      assert.equal(await page.locator('a[href="' + repo + '"]').count() > 0, true);
      assert.equal(await page.locator('a[href="' + repo + '/releases"]').count() > 0, true);
      const links = await page.locator(".installers a").evaluateAll(nodes => nodes.map(el => el.href));
      assert.ok((await page.locator("#download .overline").textContent()).endsWith(version));
      const release = repo + "/releases/download/" + version + "/";
      assert.equal(links.length, 3);
      ["mac-arm64", "mac-x64", "win-x64"].forEach((target, i) => {
        const stem = release + "onePix-" + version.slice(1) + "-" + target;
        const extension = i === 2 ? ".exe" : ".dmg";
        assert.ok([stem + extension, stem + "-unsigned" + extension].includes(links[i]));
      });
      const manifest = files.includes(checksums) ? checksums : release + "SHA256SUMS.txt";
      assert.equal(await page.locator('a[href="' + manifest + '"]').count(), 1);
      assert.equal(await page.locator('a[href="' + repo + '/releases/tag/' + version + '"]').count(), 1);
      assert.equal(await page.evaluate(() => Array.from(document.links).every(link =>
        !link.hash || link.origin !== location.origin || document.getElementById(link.hash.slice(1)))), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (process.env.PREVIEW_DIR) await page.screenshot({path: process.env.PREVIEW_DIR + '/' + lang + '-' + width + '.png',fullPage:true});
      for (const group of [".stills", ".tour"]) {
        const options = page.locator(group + " button");
        assert.equal(await options.count(), group === ".tour" ? 6 : 3);
        for (const option of await options.all()) {
          await option.click();
          assert.equal(await option.getAttribute("aria-pressed"), "true");
          assert.equal(await options.evaluateAll(nodes => nodes.filter(node => node.getAttribute("aria-pressed") === "true").length), 1);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
          if (group === ".tour") {
            await page.locator(".screen").click();
            const image = page.locator("dialog[open] img");
            await image.evaluate(el => el.decode());
            const current = await option.getAttribute("data-screen");
            assert.ok((await image.getAttribute("src")).endsWith("/assets/" + lang.slice(0, 2) + "/" + current + ".png"));
            await page.keyboard.press("Escape");
            await page.locator("#preview").waitFor({state:"hidden"});
          } else {
            await page.locator(".backdrop img").evaluate(el => el.decode());
            assert.equal(await page.locator(".backdrop img").getAttribute("src"), await option.locator("img").evaluate(el => el.src));
            await page.locator(".prompt").click();
            await page.locator("#prompt .copy").click();
            assert.equal(await page.evaluate(() => window.copied), await page.locator("#prompt p").textContent());
            await page.keyboard.press("Escape");
          }
        }
      }
      await page.locator(".example .copy").click();
      assert.equal(await page.evaluate(() => window.copied), await page.locator("blockquote").textContent());
      assert.deepEqual(errors, []);
      if (lang === "zh-CN") await page.locator(".language").click();
    }
    await page.close();
    console.log("Passed", width, "zh-CN + en");
  }
} finally {
  await browser.close();
}
