import {readFile} from "node:fs/promises";
import {transform} from "esbuild";
import {expect,it} from "vitest";
// @ts-expect-error Executable package material scanner intentionally has no declaration file.
import {assertNoWorkflowProviderPackageMaterial} from "../../scripts/quality/workflow-providers/package-material.mjs";
it("keeps the real provider verification UI outside HTTP authorization material",async()=>{
 const source=await readFile(new URL("../../apps/desktop/src/renderer/src/features/settings/ProviderProfileCard.tsx",import.meta.url),"utf8");
 const result=await transform(source,{loader:"tsx",format:"esm",jsx:"automatic",target:"es2022"});
 expect(()=>assertNoWorkflowProviderPackageMaterial("out/renderer/assets/provider-card.js",Buffer.from(result.code))).not.toThrow();
});
