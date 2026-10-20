import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { testRecordLeasePort, testRecordLeaseResolver } from "../../../tests/support/configure-record-lease.js";
import { NativeAgentRecordLeasePort } from "../../../apps/desktop/src/native-fs-guard/record-client.js";
import type { ResolvedNativeFsGuardChild } from "../../../apps/desktop/src/native-fs-guard/resolver.js";
import { configureAgentRecordLeasePort } from "../src/agent-record-lease.js";
import { readAgentRecord, recordFileName, withAgentRecordLease, writeAgentRecord } from "../src/agent-record-file.js";
const roots: string[] = [];
const namespace = "creation-journals-v2";
async function root() { const value = await mkdtemp(join(tmpdir(), "onepix-record-boundary-")); roots.push(value); return value; }
afterEach(() => {
  configureAgentRecordLeasePort(testRecordLeasePort);
  roots.splice(0); // Retain original owned TMP fixtures and identities.
});
it("does not commit through Node after the actual native holder dies", async () => {
  const path = await root();
  let child: ResolvedNativeFsGuardChild | undefined;
  configureAgentRecordLeasePort(new NativeAgentRecordLeasePort({
    resolveForClient: testRecordLeaseResolver.resolveForClient.bind(testRecordLeaseResolver),
    launchForClient: async (...args) => { child = await testRecordLeaseResolver.launchForClient(...args); return child; },
  }));
  await withAgentRecordLease(path, namespace, "owner", async () => {
    await writeAgentRecord(path, namespace, "owner", { id: "owner", value: "original" });
    const before = await readFile(join(path, namespace, recordFileName("owner")));
    expect(child!.kill("SIGKILL")).toBe(true);
    await child!.waitForExit();
    await expect(writeAgentRecord(path, namespace, "owner", { id: "owner", value: "forbidden" })).rejects.toThrow("record_helper_lost");
    expect(await readFile(join(path, namespace, recordFileName("owner")))).toEqual(before);
  });
});
it("allows same-namespace reentry and rejects a detached asynchronous tail after callback exit", async () => {
  const path = await root();
  let resume!: () => void;
  let tail!: Promise<void>;
  await withAgentRecordLease(path, namespace, "outer", async () => {
    await withAgentRecordLease(path, namespace, "inner", async () => {
      await writeAgentRecord(path, namespace, "owner", { id: "owner", value: "original" });
    });
    tail = new Promise<void>(resolve => { resume = resolve; }).then(() => writeAgentRecord(path, namespace, "owner", { id: "owner", value: "escaped" }));
  });
  const rejected = expect(tail).rejects.toThrow("record_lease_expired");
  resume();
  await rejected;
});
it.each([
  ["creation-source-adoptions-v1", "task-sessions"],
  ["creation-source-adoptions-v1", "creation-sessions-v2"],
  ["creation-source-adoptions-v1", "creation-journals-v2"],
  ["creation-task-admissions-v2", "creation-admissions-v2"],
  ["creation-sessions-v2", "creation-documents-v2"],
  ["managed-library-document-projections", "agent-documents"],
  ["task-sessions", "task-session-composition-history"],
  ["producer-final-checkpoints-v1", "producer-checkpoints-v1"],
  ["skill-evaluation-task-operations-v1", "managed-libraries"],
  ["skill-evaluation-task-operations-v1", "creation-sessions-v2"],
])("uses index/owner order %s → %s and refuses its reverse without waiting", async (outer, inner) => {
  const path = await root();
  await withAgentRecordLease(path, outer, "index", () =>
    withAgentRecordLease(path, inner, "record", async () => undefined));
  await expect(withAgentRecordLease(path, inner, "record", () =>
    withAgentRecordLease(path, outer, "index", async () => undefined))).rejects.toThrow("record_lease_order_invalid");
});
it("re-reads after acquiring the quarantine guard and preserves a repaired record", async () => {
  const path = await root();
  await writeAgentRecord(path, namespace, "owner", { id: "owner", value: "repaired" });
  const file = join(path, namespace, recordFileName("owner"));
  const valid = await readFile(file);
  await writeFile(file, "broken");
  let quarantined = 0;
  configureAgentRecordLeasePort({ acquire: async request => {
    const guard = await testRecordLeasePort.acquire(request);
    await writeFile(file, valid);
    return { write: guard.write.bind(guard), delete: guard.delete.bind(guard), close: guard.close.bind(guard),
      quarantine: async name => { quarantined++; return guard.quarantine(name); } };
  } });
  const result = await readAgentRecord(path, namespace, "owner", value => value as { id: string; value: string }, value => value.id);
  expect(result?.value).toBe("repaired");
  expect(quarantined).toBe(0);
});

it("refuses publication after actual native prepare without replacing the committed original",async()=>{
 const path=await root();await writeAgentRecord(path,namespace,"owner",{id:"owner",value:"original"});const before=await readFile(join(path,namespace,recordFileName("owner")));let checked=0,prepared=0;
 await expect(writeAgentRecord(path,namespace,"owner",{id:"owner",value:"forbidden"},{check:async()=>{checked++;},assertActive:()=>{prepared++;throw Error("original_publication_fenced");}})).rejects.toThrow("original_publication_fenced");
 expect(checked).toBe(1);expect(prepared).toBe(1);expect(await readFile(join(path,namespace,recordFileName("owner")))).toEqual(before);
 expect(await readAgentRecord(path,namespace,"owner",value=>value as {id:string;value:string},value=>value.id)).toEqual({id:"owner",value:"original"});
});
