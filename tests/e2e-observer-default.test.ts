import {it,expect} from "vitest";
import {createRequire} from "node:module";
import {mkdtempSync,mkdirSync,readFileSync,existsSync} from "node:fs";
import {join,resolve,sep} from "node:path";
const {observerConfigFor}=createRequire(import.meta.url)("./e2e/fixtures/product-entry-observer.cjs") as {observerConfigFor(log:string,clock?:{scenario_started_at:number;deadline_at:number}):{module:string;config:string}};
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
  const modelFailureOutput = "e2e-agent-planning.electro-64a4d-when-its-actual-model-fails";
  const scriptOutput = "e2e-product-entry-resource-974cf--script-across-cold-restart";
  const original = "original-12345678-1234-1234-1234-123456789abc";
  const resources = "e2e-whole-upgrade-resource-e397c-h-exact-full-default-source";
  const mixed = "e2e-whole-upgrade-mixed.el-fb761-e-minute-current-form-video";
  const sourceId = original.replace("original-", "fresh-resources-");
  const mixedId = original.replace("original-", "fresh-mixed-");
  for (const [directory, expected] of [
    [outputName, true], [outputName + "-similar", false], [join(outputName, "nested"), false],
    [modelFailureOutput, true],
    [modelFailureOutput + "-retry-1", false],
    [modelFailureOutput.replace("64a4d", "other"), false],
    [join(modelFailureOutput, original), false],
    [join(scriptOutput, original), true],
    [join(scriptOutput + "-similar", original), false],
    [join(scriptOutput, original, "nested"), false],
    [join(scriptOutput, "original-invalid"), false],
    [join(resources, sourceId), true],
    [join(resources, mixedId), false],
    [join(resources, sourceId, "nested"), false],
    [join(resources + "-retry-1", sourceId), false],
    [join(mixed, mixedId), false],
    [join(mixed, sourceId), false],
  ] as const) {
    delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;
    delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;
    const output = join(invocation,directory);
    mkdirSync(output,{recursive:true});
    const config = JSON.parse(readFileSync(observerConfigFor(join(output,"model.jsonl")).config,"utf8"));
    expect(config.install_executable_snapshot?.scope === "original-product-entry").toBe(expected);
  }
  const now = Date.now();
  const clock = { scenario_started_at: now, deadline_at: now + 1_330_000 };
  for (const [name, expected] of [[mixed, true], [mixed + "-retry-1", false]] as const) {
    delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;
    delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;
    const log = join(invocation, name, mixedId, "model.jsonl");
    const config = JSON.parse(readFileSync(observerConfigFor(log, clock).config, "utf8"));
    expect(config.install_executable_snapshot?.scope === "original-product-entry").toBe(expected);
    expect(config.original_scenario_clock).toEqual(clock);
    expect(config.deadline_at).toBe(clock.deadline_at);
  }
 }finally{for(const [key,value]of [["ONEPIX_PRODUCT_ENTRY_OBSERVER",previous.module],["ONEPIX_QUALITY_OBSERVER_CONFIG",previous.config]]as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
it("provides repository observer defaults within fresh Playwright output and preserves explicit scopes",()=>{
 const previous={module:process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER,config:process.env.ONEPIX_QUALITY_OBSERVER_CONFIG};
 try{delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;const base=resolve("test-results/playwright");mkdirSync(base,{recursive:true});const owned=mkdtempSync(join(base,"observer-default-"));const value=observerConfigFor(join(owned,"model.jsonl"));expect(value.module).toBe(resolve("tests/e2e/fixtures/product-entry-process-observer.cjs"));expect(existsSync(value.module)).toBe(true);const config=JSON.parse(readFileSync(value.config,"utf8"));expect(config.root.startsWith(owned+sep)).toBe(true);expect(config.limits.controlled).toBeGreaterThan(0);expect(observerConfigFor(join(owned,"other.jsonl"))).toEqual(value);delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;expect(()=>observerConfigFor(resolve(".superpowers/historical/model.jsonl"))).toThrow(/owned_playwright/);
 }finally{for(const [key,value]of [["ONEPIX_PRODUCT_ENTRY_OBSERVER",previous.module],["ONEPIX_QUALITY_OBSERVER_CONFIG",previous.config]]as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
