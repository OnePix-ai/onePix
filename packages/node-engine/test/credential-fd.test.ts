import {spawn} from "node:child_process";
import type {Writable} from "node:stream";
import {expect,it} from "vitest";
function run(mode: "complete" | "open") {
  return new Promise<{ code: number | null; output: string; closed: boolean }>((resolve, reject) => {
    const child = spawn(process.execPath, [
      "--experimental-transform-types", "--import", "./scripts/register-typescript-relative-loader.mjs",
      "packages/node-engine/test/fixtures/credential-fd.mjs",
    ], { stdio: ["ignore", "pipe", "pipe", "pipe", "ipc"] });
    let output = "";
    child.stdout!.on("data", data => { output += String(data); });
    child.stderr!.resume();
    const fd = child.stdio[3] as Writable;
    fd.on("error", () => {});
    const enforceDeadline = (message: string, timeout: number) => setTimeout(() => {
      child.kill("SIGTERM");
      reject(Error(message));
    }, timeout);
    let timer = enforceDeadline("FD fixture failed to start", 15_000);
    child.once("message", message => {
      if (message !== "ready") return;
      clearTimeout(timer);
      timer = enforceDeadline("FD reader exceeded process bound", 2_500);
    });
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", code => {
      clearTimeout(timer);
      resolve({ code, output, closed: true });
    });
    if (mode === "complete") fd.end(JSON.stringify({
      schema_version: 1,
      records: [{
        credential_ref: `credential_${"a".repeat(26)}`,
        purpose: {
          kind: "provider-http", authorization: "api-key",
          profile_id: `provider_profile_${"b".repeat(26)}`, provider_id: "openai",
        },
        secret: "synthetic-test-token",
      }],
    }));
  });
}
it("consumes a real inherited descriptor and closes its process without credential output",async()=>{
 const result=await run("complete");expect(result).toEqual({code:0,output:JSON.stringify({configured:true}),closed:true});
});
it("bounds a valid inherited descriptor whose producer never ends",async()=>{
 const result=await run("open");expect(result).toEqual({code:2,output:JSON.stringify({code:"CREDENTIAL_TIMEOUT"}),closed:true});
});
