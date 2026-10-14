import { expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { context, harness, imageBytes, imagePlan } from "./composition-fixture.js";

it("measures every decoded output frame and retains a dark transition as a concern", async () => {
 const h = await harness();
 const sources = [imageBytes([0,0,0]), imageBytes([40,120,210],160,90,true)];
 const plan = imagePlan(sources);
 plan.job.sources.forEach((source,index)=>h.values.set(source.artifact.digest,sources[index]!));
 const result = await h.executor.execute(plan.job,context);
 if(result.kind!=="composition-artifact")throw Error("Expected actual composition");
 const directory=process.env.ONEPIX_QUALITY_EXECUTION ?? h.root;
 await writeFile(join(directory,"render-result.json"),JSON.stringify({root:h.root,result},null,2));
 await writeFile(join(directory,"decoded-output.mp4"),h.published.get(result.artifact.digest)!);
 expect(result.evidence.decoded_visual).toMatchObject({output_digest:result.artifact.digest,coverage:{kind:"full-decoded-clock",examined_frames:60,total_frames:60}});
 expect(result.evidence.decoded_visual?.frames).toHaveLength(60);
 expect(result.evidence.decoded_visual?.intervals).toContainEqual(expect.objectContaining({start_frame:0,end_frame:30,classification:"dark",status:"concern"}));
 expect(result.evidence.audio).toBeNull();
},60_000);
