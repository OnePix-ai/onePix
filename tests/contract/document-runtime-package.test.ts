import {expect,it} from "vitest";
import {mkdtemp,realpath,mkdir,cp,writeFile,readFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {tmpdir} from "node:os";
import {buildDocumentRuntime} from "../../apps/desktop/src/build/document-runtime.js";
import {verifyDocumentRuntime} from "../../apps/desktop/src/utility/document-runtime.js";
// @ts-expect-error Executable package policy intentionally has no declaration file.
import * as policy from "../../scripts/verify-package.runtime.mjs";
it("verifies the complete matched document transport tree and rejects unlisted, altered and mismatched native packages",async()=>{
 expect(policy.verifyPackagedDocumentRuntime).toBeTypeOf("function");
 const root=await realpath(await mkdtemp(join(tmpdir(),"onepix-document-package-"))),source=join(root,"source"),resources=join(root,"resources"),output=join(source,"apps/desktop/out/document-runtime");
 await mkdir(output,{recursive:true});await mkdir(resources);await cp(resolve("pnpm-lock.yaml"),join(source,"pnpm-lock.yaml"));
 await buildDocumentRuntime(output);await cp(output,join(resources,"document-runtime"),{recursive:true});
 await writeFile(resolve(".superpowers/sdd/2026-09-07-creation-resource-integration/asset-understanding",`document-package-fixture-${Date.now()}.json`),JSON.stringify({root,source,resources}));
 const check=()=>policy.verifyPackagedDocumentRuntime(resources,`${process.platform}-${process.arch}`,source);
 await check();const target=join(resources,"document-runtime"),manifestPath=join(target,"manifest.json"),original=await readFile(manifestPath,"utf8");
 await writeFile(join(target,"unexpected.js"),"export {};");await expect(check()).rejects.toThrow(/file set|unlisted/);
 const {unlink}=await import("node:fs/promises");await unlink(join(target,"unexpected.js"));
 await writeFile(join(target,"worker.mjs"),"export {};");await expect(check()).rejects.toThrow(/digest|differs/);await cp(join(output,"worker.mjs"),join(target,"worker.mjs"));
 const manifest=JSON.parse(original);manifest.packages[4].version="0.0.0";await writeFile(manifestPath,JSON.stringify(manifest));await expect(check()).rejects.toThrow(/package|manifest/);await expect(verifyDocumentRuntime(target,new AbortController().signal)).rejects.toThrow("document_runtime_package_mismatch");
 await writeFile(manifestPath,original);await check();
},30000);
