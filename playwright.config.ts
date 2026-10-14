import {mkdtempSync,mkdirSync,lstatSync,realpathSync} from "node:fs";
import {join,resolve} from "node:path";
import { defineConfig } from "@playwright/test";

const outputParent=resolve("test-results/playwright");
mkdirSync(outputParent,{recursive:true});
if(lstatSync(outputParent).isSymbolicLink()||!lstatSync(outputParent).isDirectory()||realpathSync(outputParent)!==outputParent)throw Error("Playwright output must use an actual owned directory");
// Playwright may clean this new empty child, never a retained sibling.
const outputDir=mkdtempSync(join(outputParent,"invocation-"));
export default defineConfig({
  expect: {
    timeout: 10_000,
  },
  fullyParallel: false,
  outputDir,
  reporter: [["list"]],
  testDir: "./tests",
  testMatch: [
    "e2e/**/*.electron.spec.ts",
    "visual/**/*.electron.spec.ts",
  ],
  timeout: 45_000,
  use: {
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "off",
  },
  workers: 1,
});
