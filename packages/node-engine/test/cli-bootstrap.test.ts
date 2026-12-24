import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FfmpegRuntimeError } from "@onepix/media/node";
import { expect, it, vi } from "vitest";
import { runNodeCreationCli } from "../src/cli.js";

const { createHost } = vi.hoisted(() => ({ createHost: vi.fn() }));
vi.mock("../src/standalone-installation.js", () => ({ parseStandaloneInstallation: JSON.parse }));
vi.mock("../src/standalone.js", () => ({
  createStandaloneCreationHost: createHost,
  readCredentialDescriptor: vi.fn(),
}));

it("reports a redacted FFmpeg bootstrap failure through the preflight result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "onepix-cli-bootstrap-"));
  const privateDiagnostic = "/private/path/to/ffmpeg";
  const installation = join(directory, "host.json"), request = join(directory, "request.json");
  try {
    await Promise.all([writeFile(installation, "{}"), writeFile(request, JSON.stringify({
      task_id: `task_${"3".repeat(26)}`,
      input: { schema_version: 1, pipeline_id: "standard", pipeline_version: "1.0.0", input: {} },
      workspace: { display_title: "Test task", output_policy: "global" },
    }))]);
    createHost.mockRejectedValueOnce(new FfmpegRuntimeError("FFMPEG_RUNTIME_FILE_INVALID", privateDiagnostic));
    const response = await runNodeCreationCli(["--host", installation, "preflight", request], new AbortController().signal);
    expect(createHost).toHaveBeenCalledOnce();
    expect(response.exitCode).toBe(5);
    expect(JSON.parse(response.output)).toMatchObject({ status: "failed", command: "preflight", value: {
      host: { runtime: "node", credential_source: "unavailable" },
      ready: false, pipeline_id: "standard", pipeline_version: "1.0.0",
      issues: [{ code: "FFMPEG_UNAVAILABLE", path: ["host", "ffmpeg"] }],
    } });
    expect(response.output).not.toContain(privateDiagnostic);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("reports the actual CLI host without enrolling a workspace or disclosing paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cli-host-"));
  try {
    const config = join(dir, "host.json");
    await writeFile(config, JSON.stringify({executionMode: "packaged", onePixRoot: dir}));
    const { output } = await runNodeCreationCli(["--host",config,"capabilities"], new AbortController().signal);
    expect(JSON.parse(output).value.host).toMatchObject({
      runtime: "node", execution_mode:"packaged", build_version:expect.any(String),
      cli_protocol:1, engine_protocol:1, build_commit:null, build_time:null,
      credential_source: "unavailable", credentials_available:false,
    });
    expect(output).not.toContain(dir);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it("keeps the accepted identifiers when the local host fails to drain",async()=>{
  const dir = await mkdtemp(join(tmpdir(), "cli-drain-"));
  try {
    const config=join(dir,"host.json"), request=join(dir,"request.json");
    const task_id="task_"+"a".repeat(26), task_session_id="task_session_"+"b".repeat(26);
    await writeFile(config,"{}");
    await writeFile(request,JSON.stringify({schema_version:1,task_id,task_session_id}));
    createHost.mockResolvedValueOnce({
      execute:async()=>({status:"pending",value:{task_session_id,private:"hidden"}}),
      close:async()=>{throw Error("secret");},
    });
    const {output,exitCode}=await runNodeCreationCli(["--host",config,"resume",request],new AbortController().signal);
    expect(exitCode).toBe(13);
    expect(JSON.parse(output)).toMatchObject({error:"HOST_DRAIN_INCOMPLETE",task_id,task_session_id,admission:"accepted",next_action:"status"});
    expect(output).not.toMatch(/hidden|secret/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it("directs an interrupted cloud download to a read-only lookup when the host fails to drain", async () => {
  const dir = await mkdtemp(join(tmpdir(),"cli-download-drain-"));
  try {
    const config=join(dir,"host.json"), request=join(dir,"request.json");
    const task_id="task_"+"a".repeat(26), cloud_task_key="b".repeat(64);
    await writeFile(config,"{}");
    await writeFile(request,JSON.stringify({schema_version:1,task_id,cloud_task_key}));
    createHost.mockResolvedValueOnce({
      execute:async()=>({status:"ready",value:{task_id,cloud_task_key,private:"hidden"}}),
      close:async()=>{throw Error("secret");},
    });
    const {output,exitCode}=await runNodeCreationCli(["--host",config,"recover-download",request],new AbortController().signal);
    expect(exitCode).toBe(13);
    expect(JSON.parse(output)).toMatchObject({command:"recover-download",error:"HOST_DRAIN_INCOMPLETE",task_id,cloud_task_key,
      next_action:"cloud-tasks",lookup:{schema_version:1,task_id}});
    expect(output).not.toMatch(/hidden|secret/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it("retains a bounded Agent receipt when close fails after composition admission", async () => {
  const dir=await mkdtemp(join(tmpdir(),"cli-agent-close-"));
  const task_session_id="task_session_"+"b".repeat(26), task_id="task_"+"a".repeat(26), operation_id="task_session_operation_"+"c".repeat(26);
  try {
    const config=join(dir,"host.json"), req=join(dir,"request.json");
    await writeFile(config,"{}");
    await writeFile(req,JSON.stringify({schema_version:1,task_session_id,operation_id,expected_revision:29,document_revision:28}));
    createHost.mockResolvedValueOnce({
      execute:async()=>({status:"pending",value:{task_session_id,private:"hidden",creation:{document_revision:28},runs:[{task_id,selected:true,status:"running"}]}}),
      close:async()=>{throw new AggregateError([Error("secret")],"execution_lifetime_unresolved");},
    });
    const {output,exitCode}=await runNodeCreationCli(["--host",config,"continue",req],new AbortController().signal);
    expect(exitCode).toBe(13);
    expect(JSON.parse(output)).toMatchObject({task_session_id,operation_id,document_revision:28,last_status:"pending",shutdown_error:"execution_lifetime_unresolved",next_action:"status",lookup:{schema_version:1,task_session_id}});
    expect(output).not.toMatch(/hidden|secret/);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it("preserves the exact accepted task when the observer loses ownership",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"cli-lost-"));
 const task_session_id="task_session_"+"b".repeat(26),task_id="task_"+"a".repeat(26),operation_id="task_session_operation_"+"c".repeat(26);
 try {
   const config=join(dir,"host.json"),req=join(dir,"request.json");
   await writeFile(config,"{}");
   await writeFile(req,JSON.stringify({schema_version:1,task_session_id,operation_id,expected_revision:29,document_revision:28}));
   createHost.mockResolvedValueOnce({
     execute:async()=>{throw Object.assign(Error("private"),{code:"NATIVE_FS_GUARD_EXECUTION_LOST"});},
     readAgentReceipt:async()=>({task_id,operation_id,dispatch_state:"accepted",lookup:{schema_version:1,task_id}}),
     close:async()=>{},
   });
   const {output}=await runNodeCreationCli(["--host",config,"continue",req],new AbortController().signal);
   expect(JSON.parse(output)).toMatchObject({task_id,task_session_id,operation_id,error:"OBSERVATION_INTERRUPTED",
     dispatch_state:"accepted",next_action:"status",automatic_retry:false,lookup:{schema_version:1,task_id}});
   expect(output).not.toContain("private");
 } finally {await rm(dir,{recursive:true,force:true});}
});
