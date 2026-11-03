import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import desktopConfig from "../../electron.vite.config.js";

function transform(source:string,fileName:string,format:"es"|"cjs"="es") {
  const plugins=desktopConfig.main?.build?.rollupOptions?.plugins;
  if(!Array.isArray(plugins))throw Error("Main build plugins unavailable");
  const plugin=plugins.find(candidate=>candidate&&typeof candidate==="object"&&"name" in candidate&&String(candidate.name).endsWith("-esm-shim"));
  if(!plugin||typeof plugin!=="object"||!("renderChunk" in plugin)||typeof plugin.renderChunk!=="function")throw Error("Main ESM hook unavailable");
  const hook=plugin.renderChunk as (code:string,chunk:{fileName:string},output:{format:string})=>{code:string;map:null}|null;
  return hook(source,{fileName},{format});
}

it.each(["utility.js","index.js","chunks/shared-runtime.js"])("keeps CommonJS ready in %s when import-like text confuses electron-vite's scanner", async fileName => {
  const source = `import 'node:fs';
const early = require('node:path').basename('/tmp/ready');
class ImportError extends Error { constructor() { super("Choose a live user-owned collection for this import"); } }
const fields = { name: "Imported files" };
export const result = [early, fields.name, new ImportError().message];
export const load = () => import('node:crypto');`;
  const transformed = transform(source, fileName);
  expect(transformed).not.toBeNull();
  expect(transformed!.code.indexOf("const require =")).toBeLessThan(transformed!.code.indexOf("const early ="));
  const root = await mkdtemp(join(tmpdir(), "onepix-utility-shim-"));
  try {
    const file = join(root, "utility.mjs");
    await writeFile(file, transformed!.code);
    const loaded = await import(pathToFileURL(file).href) as {result:string[];load():Promise<typeof import("node:crypto")>};
    expect(loaded.result).toEqual(["ready", "Imported files", "Choose a live user-owned collection for this import"]);
    expect((await loaded.load()).createHash).toBeTypeOf("function");
  } finally {
    await rm(root, {recursive:true,force:true});
  }
});

it("leaves CommonJS output to its existing Node runtime bindings",()=>{
  expect(transform("module.exports = require('node:path').basename('/tmp/ready');","utility.js","cjs")).toBeNull();
});
