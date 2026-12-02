import {it,expect} from "vitest";
import {createRequire} from "node:module";
import {mkdtempSync,mkdirSync,readFileSync,existsSync} from "node:fs";
import {join,resolve} from "node:path";
const {observerConfigFor}=createRequire(import.meta.url)("./e2e/fixtures/product-entry-observer.cjs") as {observerConfigFor(log:string):{module:string;config:string}};
it("pins installation identities only for the exact fresh original product-entry output",()=>{
 const previous={module:process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER,config:process.env.ONEPIX_QUALITY_OBSERVER_CONFIG};
 try{
  delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;
  const base=resolve("test-results/playwright");mkdirSync(base,{recursive:true});
  const invocation=mkdtempSync(join(base,"invocation-")),parent=join(invocation,"e2e-product-entry-quick.el-abc-real-pipeline-output","original-12345678-1234-1234-1234-123456789abc");
  mkdirSync(parent,{recursive:true});const selected=observerConfigFor(join(parent,"model.jsonl")),config=JSON.parse(readFileSync(selected.config,"utf8"));
  expect(config.install_executable_snapshot).toEqual({scope:"original-product-entry",paths:["ffmpeg","ffprobe"].map(name=>join(process.cwd(),".cache/ffmpeg",`${process.platform}-${process.arch}`,name+(process.platform==="win32"?".exe":"")))});
  delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;
  const unrelated=join(invocation,"e2e-other.el-abc-real-output","original-12345678-1234-1234-1234-123456789abc");mkdirSync(unrelated,{recursive:true});
  expect(JSON.parse(readFileSync(observerConfigFor(join(unrelated,"model.jsonl")).config,"utf8")).install_executable_snapshot).toBeUndefined();
  const outputName = "e2e-agent-planning.electro-bd4e3-nto-durable-output-controls";
  const scriptOutput = "e2e-product-entry-resource-974cf--script-across-cold-restart";
  const original = "original-12345678-1234-1234-1234-123456789abc";
  for (const [directory, expected] of [
    [outputName, true], [outputName + "-similar", false], [join(outputName, "nested"), false],
    [join(scriptOutput, original), true],
    [join(scriptOutput + "-similar", original), false],
    [join(scriptOutput, original, "nested"), false],
    [join(scriptOutput, "original-invalid"), false],
  ] as const) {
    delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;
    delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;
    const output = join(invocation,directory);
    mkdirSync(output,{recursive:true});
    const config = JSON.parse(readFileSync(observerConfigFor(join(output,"model.jsonl")).config,"utf8"));
    expect(config.install_executable_snapshot?.scope === "original-product-entry").toBe(expected);
  }
 }finally{for(const [key,value]of [["ONEPIX_PRODUCT_ENTRY_OBSERVER",previous.module],["ONEPIX_QUALITY_OBSERVER_CONFIG",previous.config]]as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
it("provides repository observer defaults within fresh Playwright output and preserves explicit scopes",()=>{
 const previous={module:process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER,config:process.env.ONEPIX_QUALITY_OBSERVER_CONFIG};
 try{delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;const base=resolve("test-results/playwright");mkdirSync(base,{recursive:true});const owned=mkdtempSync(join(base,"observer-default-"));const value=observerConfigFor(join(owned,"model.jsonl"));expect(value.module).toBe(resolve("tests/e2e/fixtures/product-entry-process-observer.cjs"));expect(existsSync(value.module)).toBe(true);const config=JSON.parse(readFileSync(value.config,"utf8"));expect(config.root.startsWith(owned+"/")).toBe(true);expect(config.limits.controlled).toBeGreaterThan(0);expect(observerConfigFor(join(owned,"other.jsonl"))).toEqual(value);delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;expect(()=>observerConfigFor(resolve(".superpowers/historical/model.jsonl"))).toThrow(/owned_playwright/);
 }finally{for(const [key,value]of [["ONEPIX_PRODUCT_ENTRY_OBSERVER",previous.module],["ONEPIX_QUALITY_OBSERVER_CONFIG",previous.config]]as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
