import {it,expect} from "vitest";
import {createRequire} from "node:module";
import {mkdtempSync,mkdirSync,readFileSync,existsSync} from "node:fs";
import {join,resolve} from "node:path";
const {observerConfigFor}=createRequire(import.meta.url)("./e2e/fixtures/product-entry-observer.cjs") as {observerConfigFor(log:string):{module:string;config:string}};
it("provides repository observer defaults within fresh Playwright output and preserves explicit scopes",()=>{
 const previous={module:process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER,config:process.env.ONEPIX_QUALITY_OBSERVER_CONFIG};
 try{delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;const base=resolve("test-results/playwright");mkdirSync(base,{recursive:true});const owned=mkdtempSync(join(base,"observer-default-"));const value=observerConfigFor(join(owned,"model.jsonl"));expect(value.module).toBe(resolve("tests/e2e/fixtures/product-entry-process-observer.cjs"));expect(existsSync(value.module)).toBe(true);const config=JSON.parse(readFileSync(value.config,"utf8"));expect(config.root.startsWith(owned+"/")).toBe(true);expect(config.limits.controlled).toBeGreaterThan(0);expect(observerConfigFor(join(owned,"other.jsonl"))).toEqual(value);delete process.env.ONEPIX_PRODUCT_ENTRY_OBSERVER;delete process.env.ONEPIX_QUALITY_OBSERVER_CONFIG;expect(()=>observerConfigFor(resolve(".superpowers/historical/model.jsonl"))).toThrow(/owned_playwright/);
 }finally{for(const [key,value]of [["ONEPIX_PRODUCT_ENTRY_OBSERVER",previous.module],["ONEPIX_QUALITY_OBSERVER_CONFIG",previous.config]]as const){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
});
