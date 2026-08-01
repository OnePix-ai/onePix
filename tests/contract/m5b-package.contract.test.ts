import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

// @ts-expect-error Executable package policy intentionally has no declaration file.
import { assertNoM5BProductionMaterial, assertNoM5BSourceMaterial } from "../../scripts/m5b/package-policy.mjs";
// @ts-expect-error Executable package verifier intentionally has no declaration file.
import { assertNoProviderTestMaterial, runtimeImportsFromSource } from "../../scripts/verify-package.runtime.mjs";

describe("M5B production package policy", () => {
  it.each([
    ["out/main/reference.py", "print('reference')", /Python/iu],
    ["out/main/index.js", "spawn('python3')", /Python/iu],
    ["out/main/index.js", "../Pixelle-Video/data/workflow.json", /sibling/iu],
    ["out/main/index.js", "createTestOnlyProviderHttpGrant()", /test material/iu],
    ["out/main/index.js", "const token = 'sk-proj-abcdefghijklmnopqrstuvwxyz';", /provider key/iu],
    ["out/renderer/assets/index.js", "const value = profile.credential_ref", /Renderer workflow material/iu],
    ["out/renderer/assets/index.js", "const value = bundle.remote_workflow_ref", /Renderer workflow material/iu],
    ["out/renderer/assets/index.js", "const value = graph.nodeInfoList", /Renderer workflow material/iu],
  ])("rejects %s production material", (path, source, message) => {
    expect(() => assertNoM5BProductionMaterial(path, Buffer.from(source))).toThrow(message);
  });

  it("accepts safe Renderer workflow descriptors", () => {
    expect(() => assertNoM5BProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const descriptor={workflow_id:'image-flux',supports_cancel:true}"),
    )).not.toThrow();
  });

  it("allows user-visible API key settings text without allowing credential material", () => {
    expect(() => assertNoM5BProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const field={label:'API key',name:'api_key',type:'password'}"),
    )).not.toThrow();
    expect(() => assertNoM5BProductionMaterial(
      "out/renderer/index.html",
      Buffer.from("<label>API key<input name='api_key' type='password'></label>"),
    )).not.toThrow();
  });

  it("allows credential redaction dictionaries but rejects sensitive Renderer properties", () => {
    expect(() => assertNoM5BProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const redacted=['authorization','credential','password']"),
    )).not.toThrow();
    expect(() => assertNoM5BProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const value=profile['credential_ref']"),
    )).toThrow(/Renderer workflow material/iu);
  });

  it("does not treat domain methods named require as runtime loader adapters", () => {
    expect(runtimeImportsFromSource(
      "class Store { require(input) { return input; } } const store=new Store(); store.require('owned-task')",
    )).toEqual([]);
    expect(() => runtimeImportsFromSource("const load=require; load(specifier)"))
      .toThrow(/string literals/iu);
  });

  it("integrates M5B sibling and Renderer rejection into the package verifier", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/index.js",
      Buffer.from("const source='../Pixelle-Video/workflows/image.json'"),
    )).toThrow(/sibling/iu);
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const value=bundle.remote_workflow_ref"),
    )).toThrow(/Renderer workflow material/iu);
  });

  it("allows controlled test seams only in source while rejecting them from output", () => {
    const source = Buffer.from("import { createTestOnlyProviderHttpGrant } from './internal/test-seam.js'");
    expect(() => assertNoM5BSourceMaterial(
      "packages/provider-adapters/src/http/endpoint-policy.ts",
      source,
    )).not.toThrow();
    expect(() => assertNoM5BProductionMaterial(
      "out/main/index.js",
      source,
    )).toThrow(/test material/iu);
  });

  it("makes package:current verify and launch-smoke the current package", async () => {
    const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts["package:current"]).toContain("scripts/verify-package.mjs release");
    expect(manifest.scripts["package:current"]).toContain("scripts/verify-package.mjs --smoke release");
    expect(manifest.scripts).toMatchObject({
      "m5b:audit": "node scripts/m5b-audit.mjs",
      "test:m5b": "node scripts/run-m5b-tests.mjs",
      "test:m5b:coverage": "node scripts/run-m5b-coverage.mjs",
      "test:m5b:repeat": "node scripts/run-m5b-repeat.mjs",
    });
  });
});
