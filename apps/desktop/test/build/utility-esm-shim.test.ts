import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { utilityEsmShimCode } from "../../electron.vite.config.js";

it("keeps an early CommonJS reference ready when a later import word confuses electron-vite's scanner", async () => {
  const source = `import 'node:fs';
const early = require('node:path').basename('/tmp/ready');
class ImportError extends Error { constructor() { super("Choose a live user-owned collection for this import"); } }
const fields = { name: "Imported files" };
export const result = [early, fields.name, new ImportError().message];`;
  const transformed = utilityEsmShimCode(source, "utility.js");
  expect(transformed).not.toBeNull();
  expect(utilityEsmShimCode(source, "index.js")).toBeNull();
  expect(transformed!.code.indexOf("const require =")).toBeLessThan(transformed!.code.indexOf("const early ="));
  const root = await mkdtemp(join(tmpdir(), "onepix-utility-shim-"));
  try {
    const file = join(root, "utility.mjs");
    await writeFile(file, transformed!.code);
    const loaded = await import(pathToFileURL(file).href) as {result:string[]};
    expect(loaded.result).toEqual(["ready", "Imported files", "Choose a live user-owned collection for this import"]);
  } finally {
    await rm(root, {recursive:true,force:true});
  }
});
