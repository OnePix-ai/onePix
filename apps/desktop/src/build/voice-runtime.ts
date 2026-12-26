import { copyFile, mkdir, lstat, readdir, rm, writeFile } from "node:fs/promises";
import { voiceHostFiles } from "../../../../packages/dsh-integration/packaging.mjs";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { compiledRunner } from "./compiled-runner.js";

/** Keep DSH's verified model lock, worker URL and platform-specific native binding
 * outside ASAR. No microphone model, source tree or installer is bundled. */
export function voiceRuntimeAssets(repositoryRoot:string, output:string) {
  return {name:"onepix-voice-runtime",async closeBundle() {
    const stat = await lstat(output).catch((e:NodeJS.ErrnoException)=>{
      if(e.code!=="ENOENT")throw e;
      return undefined;
    });
    if (stat?.isSymbolicLink()) throw Error("voice_output_symlink");
    if (stat) await rm(output,{recursive:true,force:true});
    const root = join(repositoryRoot,"packages/dsh-integration");
    const {entry,sherpa,native,binding} = voiceHostFiles(repositoryRoot);
    await mkdir(join(output,"runtime"),{recursive:true});
    await copyFile(join(dirname(entry),"../runtime/assets.json"),join(output,"runtime/assets.json"));
    await writeFile(join(output,"package.json"),JSON.stringify({type:"module"}));
    await build({entryPoints:{host:join(root,"src/voice/host.ts")},
      outdir:join(output,"lib"),platform:"node",format:"esm",bundle:false,target:"node22"});
    await build({entryPoints:{index:join(root,"src/voice/index.ts"),worker:join(dirname(entry),"worker.js")},
      plugins:[compiledRunner],
      outdir:join(output,"lib"),platform:"node",format:"esm",bundle:true,target:"node22",keepNames:true,minify:true,
      banner:{js:'import { createRequire as voiceRequire } from "node:module"; const require=voiceRequire(import.meta.url);'}});
    for (const [name,file] of [["sherpa-onnx-node",sherpa],[native,binding]] as const) {
      const dest = join(output,"node_modules",name);
      await mkdir(dest,{recursive:true});
      for(const child of await readdir(dirname(file),{withFileTypes:true})){
        if(child.isFile() && /^(?:package\.json|LICENSE.*|[\w.-]+\.(?:js|node|dll|dylib|so(?:\.\d+)*))$/u.test(child.name)){
          await copyFile(join(dirname(file),child.name),join(dest,child.name));
        }
      }
    }
  }};
}
