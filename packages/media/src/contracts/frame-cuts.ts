import { frameCutInputSchema } from "@onepix/application";
import type { z } from "zod";
import { compositionJobFields } from "./composition.js";
import { intendedArtifactSchema } from "./media-job.js";

/** Use the shared frame clock and ranges, with task-local media bindings only. */
export const frameCutJobSchema = frameCutInputSchema.safeExtend({
  output: intendedArtifactSchema.refine(out => out.kind === "video"),
}).superRefine((job, ctx) => {
  const { width, height, fps, output } = job;
  const duration_frames = job.clips.reduce((total, item) => total + item.duration_frames, 0);
  if (!compositionJobFields.output_spec.safeParse({ width, height, fps, duration_frames }).success) {
    ctx.addIssue({ code: "custom", message: "Composition exceeds frame, duration or canvas limits" });
  }
  const refs = new Map<string, string>();
  for (const [index, item] of job.clips.entries()) {
    const uses = typeof item.audio === "object" ? [item.video, item.audio.source] : [item.video];
    for (const ref of uses) {
      const identity = ("kind" in ref ? ref.kind : "resource") + ":" + ref.digest;
      if (ref.task_id !== output.task_id || ref.id === output.id || (refs.has(ref.id) && refs.get(ref.id) !== identity)) {
        ctx.addIssue({ code: "custom", path: ["clips", index], message: "Conflicting or out-of-task source" });
      }
      refs.set(ref.id, identity);
    }
  }
});

export type FrameCutJob = z.infer<typeof frameCutJobSchema>;
