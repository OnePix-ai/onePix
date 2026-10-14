import { nativeFileIdentitySchema } from "@onepix/domain";
import { createHash, randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { AgentRecordLeaseGuard, AgentRecordLeasePort } from "@onepix/persistence";
import type { NativeFsGuardResolver, ResolvedNativeFsGuardChild } from "./resolver.js";

const identity = nativeFileIdentitySchema;
const frameSchema = z.discriminatedUnion("type", [
  z.object({schema_version:z.literal(2),type:z.literal("observation"),identity,sha256:z.string().regex(/^[a-f0-9]{64}$/u),data_base64:z.string().max(1398104)}).strict(),
  z.object({ schema_version: z.literal(2), type: z.enum(["acquired", "prepared", "committed"]), identity }).strict(),
  z.object({ schema_version: z.literal(2), type: z.literal("result"), changed: z.boolean() }).strict(),
  z.object({ schema_version: z.literal(2), type: z.literal("released") }).strict(),
  z.object({ schema_version: z.literal(2), type: z.literal("error"), code: z.string().max(64) }).strict(),
]);
type Frame = z.infer<typeof frameSchema>;
type RecordOperation = "acquire" | "read" | "prepare" | "commit" | "delete" | "quarantine";

/** Also usable by CLI assembly: no Electron imports or renderer authority. */
export class NativeAgentRecordLeasePort implements AgentRecordLeasePort {
  readonly #identity = Object.freeze({});
  readonly #resolver: Pick<NativeFsGuardResolver, "resolveForClient" | "launchForClient">;
  constructor(resolver: Pick<NativeFsGuardResolver, "resolveForClient" | "launchForClient">) { this.#resolver = resolver; }
  async acquire(request: Parameters<AgentRecordLeasePort["acquire"]>[0]): Promise<AgentRecordLeaseGuard> {
    const rootMetadata = await lstat(request.root);
    const canonicalRoot = await realpath(request.root);
    if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink() ||
      request.directory.realPath !== ((request.namespace==="project-index-v2" || request.namespace==="workspace-root-registrations-v2-initial") ? canonicalRoot : join(canonicalRoot,request.namespace==="project-output-intents-v2" ? request.taskId??"" : request.namespace))) throw Error("record_authority_invalid");
    const authority = await this.#resolver.resolveForClient(this.#identity);
    const deadline = Date.now() + 30000;
    while (true) {
      const child = await this.#resolver.launchForClient(authority, this.#identity, {
        originalHandle: request.originalHandle,
        argv: ["record", "--lease-root", canonicalRoot, "--project-root", request.directory.realPath],
        options: { detached: false, env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      });
      const session = new RecordSession(child);
      try {
        const frame = await session.exchange({ schema_version: 2, type: "acquire", namespace: request.namespace, ...(request.taskId===undefined?{}:{task_id:request.taskId}) });
        if (frame.type !== "acquired") throw Error("record_protocol_invalid");
        return session;
      } catch (error) {
        await session.close();
        if (!(error instanceof Error) || error.message !== "record_busy" || Date.now() >= deadline) throw error;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
  }
}
class RecordSession implements AgentRecordLeaseGuard {
  #buffer = Buffer.alloc(0);
  #error: Error | undefined;
  #waiter: { operation: RecordOperation; resolve: (frame: Frame) => void; reject: (error: Error) => void } | undefined;
  #closed = false;
  #closeCompletion: Promise<void> | undefined;
  #serial: Promise<void> = Promise.resolve();
  readonly #heartbeat: ReturnType<typeof setInterval>;
  readonly #child: ResolvedNativeFsGuardChild;
  constructor(child: ResolvedNativeFsGuardChild) {
    this.#child = child;
    child.output.on("data", (bytes: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, bytes]);
      if (this.#buffer.length > 2097152) { this.#fail(Error("record_output_limit")); return; }
      let end: number;
      while ((end = this.#buffer.indexOf(10)) >= 0) {
        const line = this.#buffer.subarray(0, end); this.#buffer = this.#buffer.subarray(end + 1);
        try {
          const frame = frameSchema.parse(JSON.parse(line.toString("utf8")));
          if (frame.type === "error") {
            this.#fail(Error(frame.code, { cause: Object.freeze({ operation: this.#waiter?.operation ?? "idle" }) }));
            return;
          }
          if (!this.#waiter) throw Error("record_protocol_invalid");
          const waiting = this.#waiter; this.#waiter = undefined; waiting.resolve(frame);
        } catch (error) { this.#fail(error instanceof Error ? error : Error("record_protocol_invalid")); }
      }
    });
    child.input.on("error", () => this.#fail(Error("record_helper_lost")));
    child.output.on("error", () => this.#fail(Error("record_helper_lost")));
    child.output.on("end", () => { if (!this.#closed) this.#fail(Error("record_helper_lost")); });
    void child.waitForExit().then(
      () => { if (!this.#closed) this.#fail(Error("record_helper_lost")); },
      () => this.#fail(Error("record_helper_start_failed")),
    );
    let stderr = 0;
    child.stderr.on("data", (bytes: Buffer) => { stderr += bytes.length; if (stderr > 65536) this.#fail(Error("record_output_limit")); });
    this.#heartbeat = setInterval(() => {
      if (!this.#closed && !this.#error) this.#child.input.write('{"schema_version":2,"type":"keepalive"}\n');
    }, 500);
    this.#heartbeat.unref();
  }
  #fail(error: Error): void {
    this.#error ??= error;
    clearInterval(this.#heartbeat);
    this.#waiter?.reject(this.#error); this.#waiter = undefined;
    this.#child.kill("SIGTERM");
  }
  async exchange(value: { schema_version: 2; type: RecordOperation } & Record<string, unknown>): Promise<Frame> {
    if (this.#error) throw this.#error;
    if (this.#closed || this.#waiter) throw Error("record_lease_expired");
    const wire = JSON.stringify(value) + "\n";
    if (Buffer.byteLength(wire) > 2097152) throw Error("record_input_limit");
    return new Promise((resolve, reject) => {
      this.#waiter = { operation: value.type, resolve, reject };
      this.#child.input.write(wire);
    });
  }
  #run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#serial.then(() => {
      if (this.#closed) throw Error("record_lease_expired");
      return operation();
    });
    this.#serial = result.then(() => undefined, () => undefined);
    return result;
  }
  read(name:string){return this.#run(async()=>{
    const frame=await this.exchange({schema_version:2,type:"read",name});if(frame.type!=="observation")throw Error("record_protocol_invalid");
    const bytes=Buffer.from(frame.data_base64,"base64");if(bytes.length>1048576||bytes.toString("base64")!==frame.data_base64||createHash("sha256").update(bytes).digest("hex")!==frame.sha256)throw Error("record_bytes_invalid");return{identity:frame.identity,sha256:frame.sha256,bytes};
  });}
  write(request: Parameters<AgentRecordLeaseGuard["write"]>[0], prepared?: (identity: string) => void) {
    return this.#run(async () => {
      const frame = await this.exchange({ schema_version: 2, type: "prepare", name: request.name,
        data_base64: Buffer.from(request.bytes).toString("base64"), create_only: request.createOnly,
        sha256: createHash("sha256").update(request.bytes).digest("hex") });
      if (frame.type !== "prepared") throw Error("record_protocol_invalid");
      prepared?.(frame.identity);
      const committed = await this.exchange({ schema_version: 2, type: "commit" });
      if (committed.type !== "committed" || committed.identity !== frame.identity) throw Error("record_commit_unknown");
      return { identity: committed.identity };
    });
  }
  delete(request: Parameters<AgentRecordLeaseGuard["delete"]>[0]) {
    return this.#run(async () => {
      const frame = await this.exchange({ schema_version: 2, type: "delete", nonce: randomUUID().replaceAll("-", ""), name: request.name,
        expected_identity: request.identity ?? null, expected_sha256: request.sha256 ?? null });
      if (frame.type !== "result") throw Error("record_protocol_invalid");
      return frame.changed;
    });
  }
  quarantine(name: string) {
    return this.#run(async () => {
      const frame = await this.exchange({ schema_version: 2, type: "quarantine", name });
      if (frame.type !== "result") throw Error("record_protocol_invalid");
      return frame.changed;
    });
  }
  close(): Promise<void> {
    this.#closeCompletion ??= this.#closeAndJoin();
    return this.#closeCompletion;
  }
  async #closeAndJoin(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#heartbeat);
    this.#waiter?.reject(Error("record_lease_expired")); this.#waiter = undefined;
    // Ending stdin releases the actual lock. Kill is a bounded fallback, not a
    // Node-side substitute for any record mutation.
    this.#child.input.end();
    const timer = setTimeout(() => this.#child.kill("SIGKILL"), 1000);
    try { await this.#child.waitForClose(); } finally { clearTimeout(timer); }
  }
}
