import {it,expect} from "vitest";
import {execFileSync} from "node:child_process";
import {mkdirSync} from "node:fs";
import {resolve} from "node:path";
import {freshOutputRoot} from "./support/invocation-output.js";
for(const mode of ["sequential","references","explicit","unsettled","failed","patches"]){
 it(`isolates actual default observer lifecycle: ${mode}`,()=>{
  const output=freshOutputRoot(`observer-lifecycle-${mode}`);mkdirSync(resolve("test-results/playwright"),{recursive:true});
  const env={...process.env};for(const key of["ONEPIX_QUALITY_OBSERVER_CONFIG","ONEPIX_PRODUCT_ENTRY_OBSERVER","NODE_OPTIONS"])delete env[key];
  const stdout=execFileSync(process.execPath,[resolve("tests/support/e2e-observer-lifecycle-control.cjs"),mode,output],{env,encoding:"utf8",timeout:15000,maxBuffer:65536});
  expect(stdout).toContain(`PASS ${mode}`);
 });
}
