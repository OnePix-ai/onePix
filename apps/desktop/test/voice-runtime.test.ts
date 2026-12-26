import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { voiceRuntimeAssets } from "../src/build/voice-runtime.js";
import { createLocalVoice } from "@onepix/node-engine/voice";
import { voiceRequestSchema } from "@onepix/contracts/settings";

it("keeps local speech loading statically inspectable by the package verifier", async () => {
  // @ts-expect-error The package verification script is intentionally untyped.
  const {runtimeImportsFromSource} = await import("../../../scripts/verify-package.runtime.mjs");
  const source = await readFile(new URL("../../../packages/node-engine/src/local-voice.ts", import.meta.url), "utf8");
  expect(runtimeImportsFromSource(source, {parserPlugins:["typescript"]})).toContain("node:worker_threads");
});

it("keeps the local provider in one worker, correlates responses, and releases pending calls on failure", async () => {
  const tmp = await mkdtemp(join(tmpdir(),"onepix-voice-worker-"));
  const output = join(tmp,"voice-runtime");
  const session = createLocalVoice(output,join(tmp,"cache"));
  try {
    await voiceRuntimeAssets(fileURLToPath(new URL("../../../",import.meta.url)),output).closeBundle();
    expect(await readFile(join(output,"lib/host.js"),"utf8")).toContain('./index.js');
    const provider = await readFile(join(output,"lib/index.js"),"utf8");
    // SenseVoice also has its own optional TS loader. Its worker URL must still resolve to JS.
    expect(provider).toContain("./worker.js");
    expect(provider).not.toMatch(/tsconfig\.base\.json|\.\/bin\.ts|TSX_TSCONFIG_PATH/u);
    // Exercise the real worker transport using a local provider without a model.
    await writeFile(join(output,"lib/index.js"),`
      import {isMainThread} from "node:worker_threads";
      import {writeFile} from "node:fs/promises";
      import {join} from "node:path";
      export async function openDictation(root) {
        if(isMainThread || !root.endsWith("sensevoice")) throw Error("invalid host");
        let phase = "unprepared";
        return {
          status:()=>phase,
          prepare:async()=>{phase="ready"},
          cancel:async()=>{phase="unprepared"},
          transcribe:async audio=>{
            if (audio[0]===2) process.exit(1);
            if (audio[0]===1) await new Promise(()=>{});
            return String(audio.byteLength)
          },
          close:async()=>writeFile(join(root,"../../closed"),"yes")
        }
      }
    `);
    const transcribe=(n:number)=>session.request({action:"transcribe",audio:Buffer.alloc(48,n).toString("base64")});
    expect(await transcribe(0)).toEqual({status:"unprepared"});
    expect(await session.request({action:"prepare"})).toEqual({status:"ready"});
    expect(await Promise.all([transcribe(0),session.request({action:"status"})]))
      .toEqual([{status:"ready",text:"48"},{status:"ready"}]);
    expect(await session.request({action:"cancel"})).toEqual({status:"unprepared"});
    await session.request({action:"prepare"});
    const failed = await Promise.allSettled([transcribe(1),transcribe(2)]);
    expect(failed.map(item=>item.status)).toEqual(["rejected","rejected"]);
    expect(await session.request({action:"status"})).toEqual({status:"unprepared"});
    await Promise.all([session.close(), session.close()]);
    expect(await readFile(join(tmp,"closed"),"utf8")).toBe("yes");
    expect(await session.request({action:"status"})).toEqual({status:"disabled"});
  } finally {
    await session.close();
    await rm(tmp,{recursive:true,force:true});
  }
});
it("starts the shipped SenseVoice provider on demand without downloads, login or cloud", async () => {
  const tmp = await mkdtemp(join(tmpdir(),"onepix-voice-test-"));
  const output = join(tmp,"voice-runtime");
  const session = createLocalVoice(output,join(tmp,"cache"));
  try {
    await voiceRuntimeAssets(fileURLToPath(new URL("../../../",import.meta.url)),output).closeBundle();
    await expect.poll(async()=> (await session.request({action:"status"})).status,{timeout:9000}).toBe("unprepared");
    expect(await readdir(tmp)).toEqual(["voice-runtime"]);
    expect(voiceRequestSchema.safeParse({action:"transcribe",audio:"invalid"}).success).toBe(false);
    expect(voiceRequestSchema.safeParse({action:"prepare", url:"https://other.test"}).success).toBe(false);
    expect(voiceRequestSchema.safeParse({action:"transcribe",audio:"A".repeat(3000000)}).success).toBe(false);
  } finally {
    await session.close();
    await rm(tmp,{recursive:true,force:true});
  }
},30000);

it("rejects a package when the local speech worker's native modules were filtered out", async () => {
  // @ts-expect-error The package verification script is intentionally untyped.
  const { verifyPackagedVoiceRuntime } = await import("../../../scripts/verify-package.runtime.mjs");
  const { mkdir, cp, writeFile, realpath } = await import("node:fs/promises");
  const dir = await realpath(await mkdtemp(join(tmpdir(),"onepix-voice-package-")));
  const src = join(dir,"apps/desktop/out/voice-runtime");
  const dst = join(dir,"bundle/voice-runtime");
  try {
    await mkdir(src,{recursive:true});
    await writeFile(join(src,"worker.js"),"worker");
    await cp(src,dst,{recursive:true});
    await mkdir(join(src,"node_modules","sherpa"),{recursive:true});
    await writeFile(join(src,"node_modules","sherpa","transcribe.node"),"speech");
    const check=()=>verifyPackagedVoiceRuntime(join(dir,"bundle"),dir);
    await expect(check()).rejects.toThrow(/file set/);
    await cp(src,dst,{recursive:true});
    await check();
  } finally {
    await rm(dir,{recursive:true,force:true});
  }
});
