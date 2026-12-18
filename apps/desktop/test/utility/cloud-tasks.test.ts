import { expect, it, vi } from "vitest";
import type { CloudTaskSummaryV1 } from "@onepix/contracts";
import { artifactRefSchema } from "@onepix/domain";
import { createTokenPlanVideoBindings, DefaultDirectMediaTaskBindingStore } from "@onepix/provider-adapters";
import { createCloudTaskService } from "../../../../packages/node-engine/src/internal/utility/provider/cloud-tasks.js";
import { cloudTaskKey } from "../../../../packages/node-engine/src/internal/utility/provider/direct-media-observations.js";
import { fixture } from "./creation-provider-recovery-fixture.js";

const signal = new AbortController().signal;
async function setup() {
  const f = fixture(true);
  f.run.provider_invocation_scope = "agent-interactive";
  const task_id = f.run.task_id;
  const profile = f.snapshot.profiles[0]!, model = profile.models[0]!;
  const call = f.state.operations[0]!.provider_calls![0]!;
  let stored: unknown;
  const bindings = new DefaultDirectMediaTaskBindingStore({
    load: async () => stored, update: async op => { stored = op(stored); },
  }, { isDurable: async () => true });
  const binding = await bindings.withOutputHandoff({
    task_id, call_id: call.id, request_digest: call.request_digest!, provider_snapshot_digest: call.provider_snapshot_digest!,
  }, () => bindings.bind({
    task_id, request_digest: call.request_digest!, external_task_ref: "test-original-job",
    profile, model, credential_ref: profile.credential_ref!, snapshot: f.snapshot,
    protocol: createTokenPlanVideoBindings(profile)[0]!.protocol,
  }));
  const polling = await bindings.transition({identity:binding.identity, expected_state:"submitted", next_state:"polling"});
  const mark = () => bindings.markDownloadFailed(polling);
  const request = {task_id, cloud_task_key:cloudTaskKey(polling)};
  const artifact = artifactRefSchema.parse({ schema_version:1, id:`art_${"a".repeat(26)}`, task_id, digest:"b".repeat(64), kind:"video" });
  const downloadAcceptedMedia = vi.fn(async () => ({
    kind:"video" as const, mime_type:"video/mp4" as const, duration_seconds:5, width:1280, height:720, task_id,
    artifact: {...artifact, kind:"video" as const},
  }));
  const journal: CloudTaskSummaryV1[] = [];
  const locks: string[] = [];
  const lock = async <T>(id:string, active:AbortSignal, fn:(s:AbortSignal)=>Promise<T>) => {
    locks.push(id);
    try { return await fn(active); } finally { locks.pop(); }
  };
  const isDurable = vi.fn(async () => true);
  const create = () => createCloudTaskService({
    bindings, entry:f.entry, providers:{downloadAcceptedMedia},
    ownership:{withSession:lock,withTask:lock,verifyTask:async () => {expect(locks).toEqual([f.admission.task_session_id,task_id]);}},
    observations:{
      listCloudTasks:async () => [...journal], isDurable,
      recordCloudTask:async (row,status,artifact) => {
        journal.push({cloud_task_key:cloudTaskKey(row),cloud_task_id:row.identity.external_task_ref,capability:"video",
          model_id:model.model_id,provider_id:profile.provider_id,status,can_recover:false,...(artifact && {artifact})});
      },
    },
  });
  return {...f, request, call, mark, artifact, bindings, create, service:create(), isDurable, downloadAcceptedMedia,
    erase:()=>{stored=undefined;}};
}

it("recovers the one failed download under both owners and leaves the run and accounting alone", async () => {
  const f = await setup();
  const {task_id} = f.request;
  expect(await f.service.list(task_id,signal)).toMatchObject([{status:"accepted",can_recover:false}]);
  await f.mark();
  expect(await f.create().list(task_id,signal)).toMatchObject([{
    cloud_task_id:"test-original-job", cloud_task_key:f.request.cloud_task_key, status:"download_failed", can_recover:true,
  }]);
  await expect(f.service.recover(f.request,signal)).resolves.toEqual({...f.request,artifact:f.artifact});
  expect(f.run.status).toBe("failed");
  expect(f.call.status).toBe("unknown");
  expect(f.save).not.toHaveBeenCalled();
  expect((await f.bindings.listForTask(task_id))[0]?.state).toEqual("completed");
  f.erase();
  expect(await f.create().list(task_id,signal)).toMatchObject([{artifact:f.artifact,status:"downloaded",can_recover:false}]);
  await expect(f.create().recover(f.request,signal)).rejects.toThrow();
  expect(f.downloadAcceptedMedia).toHaveBeenCalledOnce();
});

it.each(["cancelled", "running", "completed", "foreign-call", "missing-binding", "mismatched-key", "typed-id"] as const)(
  "does not query any remote for %s", async mode => {
    const f = await setup();
    await f.mark();
    if (mode==="foreign-call") Object.assign(f.call,{request_digest:"0".repeat(64)});
    else if (mode==="missing-binding") f.erase();
    else if (mode==="mismatched-key") f.request.cloud_task_key="1".repeat(64);
    else if (mode!=="typed-id") f.run.status=mode;
    const input=mode==="typed-id"?{task_id:f.run.task_id,cloud_task_id:"foreign-job"}:f.request;
    await expect(f.create().recover(input,signal)).rejects.toThrow();
    expect(f.downloadAcceptedMedia).not.toHaveBeenCalled();
    if (mode!=="mismatched-key"&&mode!=="typed-id") {
      expect((await f.create().list(f.run.task_id,signal)).some(item=>item.can_recover)).toBe(false);
    }
  },
);

it("keeps the original receipt on a second interruption or a failed output verification", async () => {
  const f=await setup();
  await f.mark();
  f.downloadAcceptedMedia.mockRejectedValueOnce(Error("transfer interrupted"));
  await expect(f.service.recover(f.request,signal)).rejects.toThrow();
  f.isDurable.mockResolvedValueOnce(false);
  await expect(f.service.recover(f.request,signal)).rejects.toThrow();
  expect(await f.create().list(f.run.task_id,signal)).toMatchObject([{status:"download_failed",can_recover:true}]);
  await expect(f.create().recover(f.request,signal)).resolves.toEqual({...f.request, artifact:f.artifact});
});

it("allows the same typed ID to retry after a legacy receipt was restored but the first transfer failed", async () => {
  const f = await setup();
  await f.mark();
  const input = {task_id:f.run.task_id, cloud_task_id:"test-original-job"};
  f.downloadAcceptedMedia.mockRejectedValueOnce(Error("interrupted"));
  await expect(f.service.recover(input,signal)).rejects.toThrow();
  await expect(f.service.recover(input,signal)).resolves.toEqual({...f.request,artifact:f.artifact});
  expect(f.downloadAcceptedMedia).toHaveBeenCalledTimes(2);
});
