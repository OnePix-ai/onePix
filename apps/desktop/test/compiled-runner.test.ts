import { createRequire } from "node:module";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { compiledRunner } from "../src/build/compiled-runner.js";
// @ts-expect-error The package verification script is intentionally untyped.
import { runtimeImportsFromSource } from "../../../scripts/verify-package.runtime.mjs";

it("uses only sealed subprocess dependencies in the compiled host", async () => {
  const local = createRequire(new URL("../../../packages/dsh-integration/package.json", import.meta.url));
  const bundle = await build({
    entryPoints: [local.resolve("@deepseek-ai/dsh-subprocess-local")],
    write: false, platform: "node", format: "esm", bundle: true, plugins: [compiledRunner],
  });
  const imports = runtimeImportsFromSource(bundle.outputFiles[0]!.text);
  expect(imports).toContain("node:child_process");
  expect(imports).not.toContain("node-pty");
  expect(imports).not.toContain("koffi");
});
