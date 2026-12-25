import { describe, expect, it, vi } from "vitest";
import { ipcChannels, ipcContract } from "@onepix/contracts";
import { createDesktopManifestService } from "../src/main/production-manifest.js";

const project_id = "project_" + "p".repeat(26);
const workspace = { output_policy: "project", project_id, display_title: "Episode" };
const task_id = "task_" + "t".repeat(26);
const video = { schema_version: 1, id: "res_" + "v".repeat(26), task_id: "task_" + "s".repeat(26), digest: "d".repeat(64) };
const cuts = {
  action: "preflight", workspace, task_id, pipeline_id: "creation.compose", input: {
    width: 854, height: 480, fps: { numerator: 24, denominator: 1 },
    clips: [{ shot_id: "14", video, source_start_frame: 0, duration_frames: 264 }],
  },
};
const episode = {
  schema_version: 1, series_id: "Mumu", requested_episode_ids: ["E01"], max_new_video_calls: 0,
  episodes: [{ episode_id: "E01", shots: [{ shot_id: "S14", take_id: "B", source: { kind: "locked", resource: video } }] }],
};
const request = (value: unknown) => ipcContract[ipcChannels.productionManifest].request.parse(value);

describe("controlled production manifest bridge", () => {
  it("keeps a separate prepared IPC identity while directing an explicit replay to its original batch",async()=>{
    const input={...episode,follow_dependencies_ms:30_000,recover_publications:true,
      replay_batch_id:"task_original",preflight_digest:"a".repeat(64)};
    const execute=vi.fn().mockResolvedValue({status:"completed",value:{shots:[]}});
    const service=createDesktopManifestService(async()=>({execute,close:async()=>{}}));
    for(const action of ["preflight","start"]) {
      const result=await service(request({...cuts,action,pipeline_id:"short-drama",input}));
      expect(result.task_id).toBe("task_original");
      expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({command:action,input:{task_id:"task_original",input:{input}}});
    }
    for(const follow_dependencies_ms of [0,-1,0.5,3_600_001]) {
      expect(()=>request({...cuts,pipeline_id:"short-drama",input:{...input,follow_dependencies_ms}})).toThrow();
    }
  });
  it("passes the original batch lookup for unsent shots without exposing the authorized request", async () => {
    const next={next_action:"replay_batch",lookup:{schema_version:1,task_id}};
    const value={...next,automatic_retry:false,shots:[{
      ...next,shot_id:"S15",task_id:video.task_id,batch_id:task_id,
      dispatch_state:"not_dispatched",reason:"original_request_required",preflight_digest:"a".repeat(64),
    }]};
    const execute=vi.fn().mockResolvedValue({status:"ready",value:{...value,request:"private"}});
    const service=createDesktopManifestService(async()=>({execute,close:async()=>{}}));
    const result=await service(request({action:"episode-status",project_id,series_id:"Mumu",episode_id:"E01"}));
    expect(result).toEqual({status:"ready",...value});
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("rejects arbitrary commands, file paths and mismatched project lookups", () => {
    for (const invalid of [
      { ...cuts, action: "export" }, { ...cuts, pipeline_id: "standard" },
      { ...cuts, input: { ...cuts.input, path: "/tmp/unknown" } },
      { ...cuts, task_session_id: "other" },
      { action: "episode-status", project_id, series_id: "Mumu", episode_id: "E01", path: "/tmp/local" },
    ]) expect(() => request(invalid)).toThrow();
  });

  it("preserves an incomplete shot for the shared per-shot preflight when independent shots may proceed", () => {
    const input = { ...episode, allow_partial: true, episodes: [{ episode_id: "E01", shots: [
      ...episode.episodes[0]!.shots, { shot_id: "S15", take_id: "A", source: { kind: "generate", video: {} } },
    ] }] };
    expect(request({ ...cuts, pipeline_id: "short-drama", input })).toMatchObject({ input });
  });

  it("uses the same preflight, start and episode-status service while projecting only production evidence", async () => {
    const execute = vi.fn().mockResolvedValue({
      status: "ready", value: { ready: true, preflight_digest: "a".repeat(64), provider_secret: "never",
        shots: [{ shot_id: "S14", take_id: "B", task_id, state: "locked", opaque_path: "/private" }],
        estimated_new_video_calls: 0, estimated_planning_calls: 0, requires_composition: true,
        review_seams: [{ episode_id: "E01", left: "S13", right: "S14" }] },
    });
    const close = vi.fn(async () => undefined);
    const service = createDesktopManifestService(async () => ({ execute, close }));
    const result = await service(request(cuts));
    expect(result).toMatchObject({ status: "ready", ready: true, estimated_new_video_calls: 0, shots: [{ task_id, shot_id: "S14" }] });
    expect(result).toMatchObject({ estimated_planning_calls: 0, requires_composition: true,
      review_seams: [{ episode_id: "E01", left: "S13", right: "S14" }] });
    expect(JSON.stringify(result)).not.toMatch(/never|private/);
    expect(execute.mock.calls[0]?.[0]).toEqual({ command: "preflight", input: {
      task_id, workspace, input: { pipeline_id: cuts.pipeline_id, schema_version: 1, pipeline_version: "1.0.0", input: cuts.input },
    } });
    for (const pipeline_id of ["short-drama", "series-production"]) {
      await service(request({ ...cuts, pipeline_id, action: "start", input: { ...episode, preflight_digest: result.preflight_digest } }));
      expect(execute.mock.calls.at(-1)?.[0]).toMatchObject({ command: "start", input: {
        workspace, task_id, input: { pipeline_id, input: { preflight_digest: result.preflight_digest } },
      } });
    }
    const lookup = { project_id, series_id: "Mumu", episode_id: "E01", shot_id: "S14", take_id: "B" };
    await service(request({ action: "episode-status", ...lookup }));
    expect(execute.mock.calls.at(-1)?.[0]).toEqual({ command: "episode-status", input: { schema_version: 1, ...lookup } });
    execute.mockRejectedValueOnce(Error("provider unavailable"));
    await expect(service(request(cuts))).rejects.toThrow();
    expect(close).toHaveBeenCalledTimes(5);
  });
});
