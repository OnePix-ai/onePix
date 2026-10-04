import type { ArtifactRecord } from "@onepix/domain";
import type { VerifiedMediaOutput } from "../src/node/verified-output.js";
import { rm } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { PNG } from "pngjs";
import { FfmpegMediaExecutor } from "../src/node/media-executor.js";
import { context, harness, imageBytes, imagePlan, digest } from "./composition-fixture.js";
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it("captures the original checked output before publication and extracts an exact portrait frame", async () => {
 const h = await harness(); roots.push(h.root);
 const bytes = imageBytes([200, 20, 10]); const blue = imageBytes([10,20,200]); const plan = imagePlan([bytes,blue]); h.values.set(digest(bytes), bytes); h.values.set(digest(blue),blue);
 const captures: VerifiedMediaOutput[] = []; const commits: ArtifactRecord[] = [];
 const executor = new FfmpegMediaExecutor({ runtime:h.runtime, utilityRoot:h.root, inputBytes:{resolve:async ref=>h.values.get(ref.digest)},
  verifiedOutput: async capture => { expect(commits).toHaveLength(captures.length); expect(Object.isFrozen(capture)).toBe(true); captures.push(capture); },
  artifactStore:{get:async()=>undefined,list:async()=>commits,put:async req=> { const capture=captures.at(-1)!; expect(capture.output.digest).toBe(digest(req.bytes)); expect(capture.path).toBe(req.path); h.values.set(digest(req.bytes),req.bytes); const record={schema_version:1 as const,...req,sha256:digest(req.bytes),size:req.bytes.length,created_at:"2026-09-08T00:00:00Z"}; commits.push(record); return record; }} });
 const result = await executor.execute(plan.job,context); expect(result.kind).toBe("composition-artifact");
 if(result.kind!=="composition-artifact") throw Error("video");
 const job = {kind:"compositionThumbnail" as const,operation:"extract_verified_frame" as const,video:result.artifact,parent_frames:60,frame:45,width:90,height:160,fit:"contain" as const,output:{...plan.output,id:`art_${"t".repeat(26)}`,kind:"image" as const}};
 const thumbnail=await executor.execute(job,context); expect(thumbnail.kind).toBe("image-artifact");
 const first=captures[0]!,second=captures[1]!; if(first.kind!=="composition")throw Error("capture kind");
 expect(first.job).toEqual(plan.job); expect(first.evidence.video.frames).toBe(60); expect(second.job).toEqual(job);
 const png=PNG.sync.read(Buffer.from(h.values.get(second.output.digest)!)); expect([png.width,png.height]).toEqual([90,160]);
 const at=(80*90+45)*4; expect(png.data[at+2]).toBeGreaterThan(180); expect(png.data[0]).toBe(0);
 await expect(executor.execute({...job,frame:60},context)).rejects.toThrow();
 await expect(executor.execute({...job,parent_frames:59},context)).rejects.toThrow();
},30000);
it("does not publish when original capture persistence fails",async()=>{
 const h=await harness();roots.push(h.root);const bytes=imageBytes([10,50,200]),plan=imagePlan([bytes]);let puts=0;
 const executor=new FfmpegMediaExecutor({runtime:h.runtime,utilityRoot:h.root,inputBytes:{resolve:async()=>bytes},artifactStore:{get:async()=>undefined,list:async()=>[],put:async()=>{puts++;throw Error("unexpected");}},verifiedOutput:async()=>{throw Error("capture unavailable");}});
 await expect(executor.execute(plan.job,context)).rejects.toThrow();expect(puts).toBe(0);
},30000);
