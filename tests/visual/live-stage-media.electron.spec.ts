import {execFile} from "node:child_process";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {join,resolve} from "node:path";
import {promisify} from "node:util";
import {expect,test} from "@playwright/test";
import {build} from "vite";
import {bundleElectronFixture} from "../support/electron-fixture-launch.js";
const root=resolve("."),electron=createRequire(import.meta.url)("electron") as string,launch=promisify(execFile);
test("real 60 second authored direct and approved media",async({},info)=>{
 test.setTimeout(600000);
 const main=info.outputPath("main.cjs"),host=info.outputPath("host"),managed=info.outputPath("managed"),output=info.outputPath("output");
 await mkdir(managed,{recursive:true});await mkdir(output,{recursive:true});await buildHarness(main,host);
 const resultFile=join(output,"result.json");
 let failure:unknown;
 try{await launch(electron,["--force-color-profile=srgb",main,resultFile,host,join(root,"resources"),output],{timeout:560000,maxBuffer:256*1024,env:{...process.env,ONEPIX_FULL_PIPELINE_FIXTURE:"1",ONEPIX_VISUAL_MANAGED_ROOT:managed}});}catch(error){failure=error;}
 const result=JSON.parse(await readFile(resultFile,"utf8").catch(error=>{throw failure??error;}));
 expect(result.fatal,String(failure??"")).toBeUndefined();expect(failure).toBeUndefined();
 for(const item of result.fullPipeline.summaries){
  if(item.kind==="approved")expect(item.admission.document.continuity).toEqual({schema_version:1,requirements:[],visual_pins:[],voice_pins:[]});
  expect(item.completed).toBe("completed");expect(item.confirmations).toBe(0);expect(item.source_preserved).toBe(true);expect(item.music_preserved).toBe(true);expect(item.source_audio_preserved).toBe(true);
  expect(item.document.brief.output).toMatchObject({width:1080,height:1920,fps:{numerator:30,denominator:1},duration_frames:1800});
  expect(item.document.shots).toHaveLength(3);
  expect(item.probe.streams).toEqual(expect.arrayContaining([expect.objectContaining({codec_type:"video",width:1080,height:1920}),expect.objectContaining({codec_type:"audio"})]));
 }
 await writeFile(join(output,"acceptance.json"),JSON.stringify({summaries:result.fullPipeline.summaries,captures:result.fullPipeline.captures},null,2));
});
async function buildHarness(main: string, host: string): Promise<void> {
  await Promise.all([
    bundleElectronFixture({
      entryPath: join(root, "tests/visual/fixtures/live-stage-media-main.ts"),
      outputPath: main,
    }),
    build({
      configFile: false, logLevel: "silent", base: "./",
      root: join(root, "apps/desktop/src/render-window"),
      build: {
        outDir: host, emptyOutDir: true, assetsDir: ".", cssCodeSplit: false,
        rollupOptions: {
          input: join(root, "apps/desktop/src/render-window/index.html"),
          output: {
            entryFileNames: "host.js", chunkFileNames: "[name].js",
            assetFileNames: (asset) => asset.names.some((name) => name.endsWith(".css")) ? "host.css" : "[name][extname]",
          },
        },
      },
    }),
  ]);
}
