import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import type { ProductionMediaReaderV1 } from "@onepix/application";
import type { ArtifactRecord } from "@onepix/domain";
import { FfmpegProbeAdapter, MediaProcessSupervisor, TaskMediaWorkspace, type VerifiedFfmpegRuntime } from "@onepix/media/node";

// Packet order may differ from presentation order for B-frames. Do not infer a
// frame clock from the nominal rate, a truncated probe or a one-tick rounding difference.
export function variableFrameRate(stdout: string, decodedFrames: number): boolean | null {
  const timestamps = stdout.trim().split(/\r?\n/);
  if (timestamps.length !== decodedFrames || decodedFrames < 3 ||
    !timestamps.every(value => /^-?\d{1,19}$/.test(value))) return null;
  const ordered = timestamps.map(BigInt).sort((a,b) => a === b ? 0 : a < b ? -1 : 1);
  let shortest = ordered[1]! - ordered[0]!, longest = shortest;
  for (let i=1; i<ordered.length; i++) {
    const delta = ordered[i]! - ordered[i-1]!;
    if (delta === 0n) return null;
    if (delta < shortest) shortest = delta;
    if (delta > longest) longest = delta;
  }
  return shortest === longest ? false : longest - shortest > 1n ? true : null;
}

// Never hand the scanner a user-supplied path or the mutable published copy.
// MP4 files with a trailing moov atom need a seekable input, not a pipe.
export async function measureCliVideo(
  root: string, resolve: () => Promise<VerifiedFfmpegRuntime>,
  source: ProductionMediaReaderV1, record: ArtifactRecord, signal: AbortSignal,
) {
  const runtime = await resolve();
  const workspace = await TaskMediaWorkspace.create(root,record.task_id);
  try {
    // Both probes read the same private input. Process-owned outputs are retired
    // at the end of each probe, while inputs live through workspace cleanup.
    const path = join(workspace.inputs, "video.bin");
    async function* chunks() {
      for (let offset=0; offset<record.size;) {
        signal.throwIfAborted();
        const chunk=Buffer.alloc(Math.min(65_536,record.size-offset));
        const {bytesRead}=await source.read(chunk,0,chunk.length,offset);
        if (bytesRead<1 || bytesRead>chunk.length) throw Error("artifact_read_failed");
        yield chunk.subarray(0,bytesRead);
        offset+=bytesRead;
      }
    }
    await writeFile(path,chunks(),{flag:"wx",mode:0o600,signal});
    const runner=new MediaProcessSupervisor({runtime,workspaceRoot:workspace.root});
    const correlationId = "correlation_" + randomUUID().replaceAll("-","").slice(0,26);
    const {probe,timing}=await new FfmpegProbeAdapter(runner).inspect(path,{
      cwd:workspace.work,signal,
      correlationId,
      countFrames:true,excludeAttachedPictures:true,
    });
    const video=probe.streams.find(s=>s.codec_type==="video");
    if (!video) return null;
    const audio=probe.streams.find(s=>s.codec_type==="audio");
    const rate=video.r_frame_rate?.match(/^([1-9]\d*)\/([1-9]\d*)$/);
    const frames=Number(timing.videoExact?.decoded_frames);
    let variable: boolean | null = null;
    // Keep this optional check bounded. Very long files still get measured stream metadata.
    if (frames >= 3 && frames <= 10_000) {
      const packets = await runner.run({
        executable:"ffprobe", correlationId, cwd:workspace.work, signal,
        timeoutMs:15_000, logBudgetBytes:262_144,
        argv:["-v","error","-select_streams","V:0","-show_entries","packet=pts",
          "-of","default=nw=1:nk=1",path],
      }).catch(()=>undefined);
      signal.throwIfAborted();
      if (packets?.ok) variable = variableFrameRate(packets.stdout, frames);
    }
    return {
      video:{
        variable_frame_rate:variable,
        width:video.width,height:video.height,codec:video.codec_name,
        fps:rate ? {numerator:Number(rate[1]),denominator:Number(rate[2])} : null,
        frames:Number.isSafeInteger(frames)&&frames>0 ? frames : null,
        duration_seconds:timing.videoDuration??null,
      },
      audio:audio ? {codec:audio.codec_name,channels:audio.channels,sample_rate:audio.sample_rate,
        duration_seconds:timing.audioDuration??null} : null,
    };
  } finally {
    await workspace.cleanup();
  }
}
