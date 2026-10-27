import { canonicalCreationValue } from "@onepix/application";
import { nativeWorkspaceHistoryProofSchema,nativeWorkspaceHistoryWitnessSchema,nativeWorkspaceSetupWitnessSchema,nativeWorkspaceSetupGuardSchema,nativeWorkspaceSetupProofSchema } from "../main/workspace-host.js";
import type { NativeWorkspaceCompletion,NativeWorkspaceHistoryInput,NativeWorkspaceHistoryProof,NativeWorkspaceSetupInput,NativeWorkspaceSetupProof } from "../main/workspace-host.js";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { workspaceMutationReceiptSchema } from "@onepix/agent-contracts";
import type { NativeWorkspaceBinding, NativeWorkspaceMutation, NativeWorkspacePort, NativeWorkspaceObservation } from "../main/workspace-host.js";
import type { NativeFsGuardResolver, ResolvedNativeFsGuardChild } from "./resolver.js";

const envelope = { schema_version: z.literal(2), operation_id: z.string().regex(/^[a-f0-9]{64}$/u), binding_sha256: z.string().regex(/^[a-f0-9]{64}$/u) };
const acknowledgment = z.object({ ...envelope, type: z.enum(["prepared", "content_ready", "chunk_received", "reconcile_ready"]), offset: z.number().int().nonnegative().optional() }).strict();
const resultSchema = workspaceMutationReceiptSchema.extend({ schema_version: z.literal(2), type: z.literal("result"),status:z.enum(["committed","retained","conflict","denied","missing","exact-effect-proof"]),history_witness:nativeWorkspaceHistoryWitnessSchema.optional(),setup_witness:nativeWorkspaceSetupWitnessSchema.optional() }).strict();
const digestSchema = z.object({ schema_version: z.literal(2), type: z.literal("digest"), sha256: z.string().regex(/^[a-f0-9]{64}$/u), byte_count: z.number().int().min(0).max(1073741824) }).strict();
const errorSchema = z.object({ schema_version: z.literal(2), type: z.literal("error"), code: z.string().min(1).max(64) }).strict();
const historySchema=z.object({schema_version:z.literal(1),type:z.literal("historical-transition-proof"),root_identity:z.string().min(1).max(256),lease_id:z.string().min(1).max(255),proofs:z.array(nativeWorkspaceHistoryProofSchema.extend({receipt:resultSchema.omit({history_witness:true,setup_witness:true}).extend({status:z.literal("committed")})})).min(1).max(32)}).strict();
const setupSchema=z.object({schema_version:z.literal(1),type:z.literal("historical-directory-setup-proof"),root_identity:z.string().min(1).max(256),lease_id:z.string().min(1).max(255),proof:nativeWorkspaceSetupProofSchema.extend({receipt:resultSchema.omit({history_witness:true,setup_witness:true}).extend({status:z.literal("committed"),sha256:z.null(),byte_count:z.literal(0)})})}).strict();
const removedFilesSchema=z.object({schema_version:z.literal(2),type:z.literal("owned_files_removed"),operation_id:z.string().regex(/^[a-f0-9]{64}$/u),count:z.number().int().min(1).max(128)}).strict();
const frameSchema = z.union([removedFilesSchema,acknowledgment, resultSchema, digestSchema, errorSchema,historySchema,setupSchema]);
type Frame = z.infer<typeof frameSchema>;

export class NativeWorkspaceClient implements NativeWorkspacePort {
  readonly #identity = Object.freeze({});
  constructor(private readonly options: { readonly leaseRoot: string; readonly resolver: Pick<NativeFsGuardResolver, "resolveForClient" | "launchForClient"> }) {}
  async #session(input: Pick<NativeWorkspaceBinding,"project_root">, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!isAbsolute(this.options.leaseRoot) || !isAbsolute(input.project_root)) throw Error("workspace_native_authority_invalid");
    const authority = await this.options.resolver.resolveForClient(this.#identity);
    const child = await this.options.resolver.launchForClient(authority, this.#identity, {
      argv: ["workspace", "--lease-root", this.options.leaseRoot, "--project-root", input.project_root],
      options: { detached: false, env: { LANG: "C.UTF-8", LC_ALL: "C.UTF-8" }, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
    });
    return new WorkspaceSession(child, signal);
  }
  /** Trusted material cleanup only; this is not an Agent workspace command. */
  async removeOwnedFiles(input:{project_root:string;root_identity:string;lease_id:string;operation_id:string;files:readonly {path:string;identity:string;sha256:string;byte_count:number}[]},signal:AbortSignal):Promise<void>{
    if(input.files.length<1||input.files.length>128)throw Error("material_removal_input_invalid");
    const session=await this.#session(input,signal);try{const {project_root:_root,...wire}=input;session.committing=true;session.send({schema_version:2,type:"remove_owned_files",...wire});const frame=await session.next();if(frame.type!=="owned_files_removed"||frame.operation_id!==input.operation_id||frame.count!==input.files.length)throw Error("material_removal_outcome_unknown");}finally{await session.close();}
  }
  async mutate(input: NativeWorkspaceMutation, admit: () => Promise<void>, signal: AbortSignal): Promise<NativeWorkspaceCompletion> {
    const session = await this.#session(input, signal);
    try {
      const { project_root: _root, content, ...wire } = input;
      session.send({ schema_version: 2, type: "prepare", ...wire,
        ...(content ? { content_length: content.byte_count, content_sha256: content.sha256 } : {}) });
      let frame = await session.next();
      this.#checkBinding(frame, input);
      if (content && frame.type === "result") {
        // A racing replay/precondition may finish before stream admission. The owned
        // source lease still requires its read-only iterator to verify completion.
        let bytes = 0;
        for await (const chunk of content.chunks()) { signal.throwIfAborted(); bytes += chunk.byteLength; if (bytes > content.byte_count) throw Error("workspace_native_content_mismatch"); }
        if (bytes !== content.byte_count) throw Error("workspace_native_content_mismatch");
        return mutationResult(frame);
      }
      if (content && frame.type !== "content_ready") throw Error("workspace_native_protocol_invalid");
      if (content && frame.type === "content_ready") {
        let offset = 0;
        for await (const raw of content.chunks()) {
          signal.throwIfAborted();
          for (let start = 0; start < raw.byteLength; start += 262144) {
            const chunk = raw.subarray(start, Math.min(start + 262144, raw.byteLength));
            session.send({ schema_version: 2, type: "chunk", operation_id: input.operation_id, binding_sha256: input.binding_sha256, offset, data_base64: Buffer.from(chunk).toString("base64") });
            offset += chunk.byteLength;
            const ack = await session.next(); this.#checkBinding(ack, input);
            if (ack.type !== "chunk_received" || ack.offset !== offset || offset > content.byte_count) throw Error("workspace_native_protocol_invalid");
          }
        }
        if (offset !== content.byte_count) throw Error("workspace_native_content_mismatch");
        session.send({ schema_version: 2, type: "end_content", operation_id: input.operation_id, binding_sha256: input.binding_sha256 });
        frame = await session.next(); this.#checkBinding(frame, input);
      }
      if (frame.type === "result") return mutationResult(frame);
      if (frame.type !== "prepared") throw Error("workspace_native_protocol_invalid");
      await session.admit(input,admit); signal.throwIfAborted();
      // Cancellation after the commit frame cannot turn a real effect into a claimed rollback.
      session.committing = true;
      session.send({ schema_version: 2, type: "commit", operation_id: input.operation_id, binding_sha256: input.binding_sha256 });
      const result = await session.next(); this.#checkBinding(result, input);
      if (result.type !== "result") throw Error("workspace_native_outcome_unknown");
      return mutationResult(result);
    } finally { await session.close(); }
  }
  async history(input:NativeWorkspaceHistoryInput,signal:AbortSignal):Promise<readonly NativeWorkspaceHistoryProof[]> {
    if(input.entries.length===0||input.entries.length>32||new Set(input.entries.map(e=>e.operation_id)).size!==input.entries.length)throw Error("workspace_history_input_invalid");
    const session=await this.#session(input,signal);
    try{
      const {project_root:_root,...wire}=input;
      session.send({schema_version:1,type:"observe_workspace_history",...wire});
      const frame=await session.next();
      if(frame.type!=="historical-transition-proof"||frame.root_identity!==input.root_identity||frame.lease_id!==input.lease_id||frame.proofs.length!==input.entries.length)throw Error("workspace_history_mismatch");
      const proofs=frame.proofs.map((proof,index)=>{
        const entry=input.entries[index]!;
        if(proof.operation_id!==entry.operation_id||proof.binding_sha256!==entry.binding_sha256||canonicalCreationValue(proof.owner)!==canonicalCreationValue(entry.owner)||proof.current_trash!==entry.current_trash||canonicalCreationValue(proof.witness)!==canonicalCreationValue(entry.witness))throw Error("workspace_history_mismatch");
        return nativeWorkspaceHistoryProofSchema.parse({...proof,receipt:stripResult(proof.receipt)});
      });
      return proofs;
    }finally{await session.close();session.assertReadComplete();signal.throwIfAborted();}
  }
  async trialSetup(input:NativeWorkspaceSetupInput,signal:AbortSignal):Promise<NativeWorkspaceSetupProof>{
    const guard=nativeWorkspaceSetupGuardSchema.parse(input.guard);
    const session=await this.#session(input,signal);
    try{
      session.send({schema_version:1,type:"observe_trial_setup",root_identity:input.root_identity,lease_id:input.lease_id,guard});
      const frame=await session.next();
      if(frame.type!=="historical-directory-setup-proof"||frame.root_identity!==input.root_identity||frame.lease_id!==input.lease_id||canonicalCreationValue(frame.proof.guard)!==canonicalCreationValue(guard))throw Error("workspace_setup_mismatch");
      return nativeWorkspaceSetupProofSchema.parse({...frame.proof,receipt:stripResult(frame.proof.receipt)});
    }finally{await session.close();session.assertReadComplete();signal.throwIfAborted();}
  }
  async lookup(input: NativeWorkspaceBinding, signal: AbortSignal): Promise<NativeWorkspaceObservation> {
    const session = await this.#session(input, signal);
    try {
      const { project_root: _root, ...wire } = input;
      session.send({ schema_version: 2, type: "lookup", ...wire });
      const frame = await session.next(); this.#checkBinding(frame, input);
      if (frame.type !== "result") throw Error("workspace_native_protocol_invalid");
      return stripResult(frame);
    } finally { await session.close(); }
  }
  async reconcile(input:NativeWorkspaceBinding,admit:()=>Promise<void>,signal:AbortSignal):Promise<NativeWorkspaceCompletion>{
    const session=await this.#session(input,signal);
    try {
      const {project_root:_root,...wire}=input;
      session.send({schema_version:2,type:"reconcile",...wire});
      let frame=await session.next();this.#checkBinding(frame,input);
      if(frame.type==="result")return mutationResult(frame);
      if(frame.type!=="reconcile_ready")throw Error("workspace_native_protocol_invalid");
      await session.admit(input,admit);signal.throwIfAborted();
      session.committing=true;
      session.send({schema_version:2,type:"complete_reconcile",operation_id:input.operation_id,binding_sha256:input.binding_sha256});
      frame=await session.next();this.#checkBinding(frame,input);
      if(frame.type!=="result")throw Error("workspace_native_protocol_invalid");return mutationResult(frame);
    }finally{await session.close();}
  }

  async digest(input: NativeWorkspaceBinding & { path: string; source_kind: "directory"; max_bytes: number }, signal: AbortSignal) {
    const session = await this.#session(input, signal);
    try {
      session.send({ schema_version: 2, type: "digest", lease_id: input.lease_id, root_identity: input.root_identity, path: input.path, source_kind: input.source_kind, max_bytes: input.max_bytes });
      const frame = await session.next();
      if (frame.type !== "digest") throw Error("workspace_native_protocol_invalid");
      return { sha256: frame.sha256, byte_count: frame.byte_count };
    } finally { await session.close(); }
  }
  #checkBinding(frame: Frame, input: NativeWorkspaceBinding) {
    if (!("operation_id" in frame) || frame.operation_id !== input.operation_id || !("binding_sha256" in frame) || frame.binding_sha256 !== input.binding_sha256) throw Error("workspace_native_protocol_invalid");
  }
}
function stripResult(frame:z.infer<typeof resultSchema>):NativeWorkspaceObservation{
 const {type:_type,history_witness:_witness,setup_witness:_setup,...receipt}=frame;
 return frame.status==="exact-effect-proof"?{...receipt,schema_version:1,status:"exact-effect-proof"}:workspaceMutationReceiptSchema.parse({...receipt,schema_version:1});
}
function mutationResult(frame:z.infer<typeof resultSchema>):NativeWorkspaceCompletion{
 const receipt=stripResult(frame);if(receipt.status==="exact-effect-proof")return {...receipt,status:"retained"};if((frame.history_witness||frame.setup_witness)&&receipt.status!=="committed"||frame.history_witness&&frame.setup_witness)throw Error("workspace_native_protocol_invalid");return {...receipt,...(frame.history_witness?{history_witness:frame.history_witness}:{}),...(frame.setup_witness?{setup_witness:frame.setup_witness}:{})};
}
class WorkspaceSession {
  committing = false;
  #buffer = Buffer.alloc(0);
  #queue: Frame[] = [];
  #error: Error | undefined;
  #outputEnded=false;
  #closeCompletion: Promise<void> | undefined;
  #admissionHeartbeat:ReturnType<typeof setInterval>|undefined;
  #waiter: { resolve: (frame: Frame) => void; reject: (error: Error) => void } | undefined;
  readonly #timer: ReturnType<typeof setTimeout>;
  readonly #abort: () => void;
  constructor(private readonly child: ResolvedNativeFsGuardChild, private readonly signal: AbortSignal) {
    this.#timer = setTimeout(() => this.#fail(Error("workspace_native_outcome_unknown")), 600000);
    this.#abort = () => { clearInterval(this.#admissionHeartbeat);if (!this.committing) this.#fail(Error("workspace_native_cancelled")); };
    signal.addEventListener("abort", this.#abort, { once: true });
    child.output.on("data", (data: Buffer) => {
      this.#buffer = Buffer.concat([this.#buffer, data]);
      if (this.#buffer.byteLength > 2097152) { this.#fail(Error("workspace_native_output_limit")); return; }
      let newline: number;
      while ((newline = this.#buffer.indexOf(10)) >= 0) {
        const line = this.#buffer.subarray(0, newline); this.#buffer = this.#buffer.subarray(newline + 1);
        try {
          const frame = frameSchema.parse(JSON.parse(line.toString("utf8")));
          if (frame.type === "error") { this.#fail(Error("workspace_native_denied")); return; }
          if (this.#waiter) { const waiting = this.#waiter; this.#waiter = undefined; waiting.resolve(frame); }
          else { this.#queue.push(frame); if (this.#queue.length > 2) this.#fail(Error("workspace_native_protocol_invalid")); }
        } catch { this.#fail(Error("workspace_native_protocol_invalid")); }
      }
    });
    child.output.on("error", () => this.#fail(Error("workspace_native_outcome_unknown")));
    child.input.on("error", () => this.#fail(Error("workspace_native_outcome_unknown")));
    child.output.on("end", () => { this.#outputEnded=true;clearInterval(this.#admissionHeartbeat);if (this.#waiter) this.#fail(Error("workspace_native_outcome_unknown")); });
    let stderrBytes = 0;
    child.stderr.on("data", (data: Buffer) => { stderrBytes += data.byteLength; if (stderrBytes > 65536) this.#fail(Error("workspace_native_output_limit")); });
  }
  #fail(error: Error) { clearInterval(this.#admissionHeartbeat);this.#error ??= error; this.#waiter?.reject(error); this.#waiter = undefined; this.child.kill("SIGTERM"); }
  send(frame: unknown) { if (this.#error) throw this.#error;if(this.#outputEnded)throw Error("workspace_native_outcome_unknown"); const data = JSON.stringify(frame) + "\n"; if (Buffer.byteLength(data) > 2097152) throw Error("workspace_native_input_limit"); this.child.input.write(data); }
  next(): Promise<Frame> { if (this.#error) return Promise.reject(this.#error); const frame = this.#queue.shift(); if (frame) return Promise.resolve(frame);if(this.#outputEnded)return Promise.reject(Error("workspace_native_outcome_unknown")); return new Promise((resolve, reject) => { this.#waiter = { resolve, reject }; }); }
  async admit(binding:NativeWorkspaceBinding,admit:()=>Promise<void>):Promise<void> {
    // Original prepared-ready operation only. No reply/receipt or authority is
    // introduced while Main performs fresh admission under the same total cap.
    this.#admissionHeartbeat=setInterval(()=>{
      if(this.signal.aborted||this.#error||this.#outputEnded){clearInterval(this.#admissionHeartbeat);return;}
      try{this.send({schema_version:2,type:"keepalive",operation_id:binding.operation_id,binding_sha256:binding.binding_sha256});}
      catch(error){this.#fail(error instanceof Error?error:Error("workspace_native_outcome_unknown"));}
    },500);
    this.#admissionHeartbeat.unref();
    try{await admit();}finally{clearInterval(this.#admissionHeartbeat);}
  }
  assertReadComplete():void {
    if(this.#error)throw this.#error;
    if(this.#queue.length!==0||this.#buffer.length!==0)throw Error("workspace_native_protocol_invalid");
  }
  close(): Promise<void> {
    this.#closeCompletion ??= this.#closeAndJoin();
    return this.#closeCompletion;
  }
  async #closeAndJoin(): Promise<void> {
    clearInterval(this.#admissionHeartbeat);
    clearTimeout(this.#timer); this.signal.removeEventListener("abort", this.#abort);
    this.child.input.end(); this.child.kill("SIGTERM");
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; this.child.kill("SIGKILL"); }, 5000);
    try {
      await this.child.waitForClose();
      if (timedOut) throw Error("workspace_native_exit_unknown");
    } finally { clearTimeout(timeout); }
  }
}
