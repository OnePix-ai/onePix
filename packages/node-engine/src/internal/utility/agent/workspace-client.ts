import { randomUUID } from "node:crypto";
import { boundedWorkspaceMessage, isWorkspaceRead, workspaceBridgeRequestSchema, workspaceBridgeResponseSchema, workspaceMessageData, type WorkspaceMessagePort } from "../../shared/workspace-bridge.js";
import type { WorkspaceHostRequest } from "../../main/workspace-host.js";
export class WorkspaceBridgeClient {
  #port: WorkspaceMessagePort | undefined;
  #generation: string | undefined;
  readonly #pending = new Map<string, { readonly read: boolean; resolve(value: unknown): void; reject(error: Error): void; dispose(): void }>();
  readonly #message = (event: unknown) => {
    const value = workspaceMessageData(event), parsed = boundedWorkspaceMessage(value) ? workspaceBridgeResponseSchema.safeParse(value) : undefined;
    if (!parsed?.success || parsed.data.generation_id !== this.#generation) { this.dispose(); return; }
    const response = parsed.data, pending = this.#pending.get(response.request_id);
    if (!pending) { this.dispose(); return; }
    this.#pending.delete(response.request_id); pending.dispose();
    if (response.status === "completed") pending.resolve(response.result); else pending.reject(Error(pending.read ? response.code : "workspace_operation_outcome_unknown"));
  };
  readonly #close = () => this.dispose();
  attach(generation: string, port: WorkspaceMessagePort) { this.dispose(); this.#generation = generation; this.#port = port; port.on("message", this.#message); port.on("close", this.#close); port.start(); }
  dispose() { for (const pending of this.#pending.values()) { pending.dispose(); pending.reject(Error("workspace_generation_closed")); } this.#pending.clear(); this.#port?.off("message", this.#message); this.#port?.off("close", this.#close); this.#port?.close(); this.#port = undefined; this.#generation = undefined; }
  assetDirectoryAdmission(request:{session_id:string;read_version?:import("@onepix/domain").AssetVersionRefV1|undefined},signal:AbortSignal):Promise<unknown>{return this.#request({kind:"asset-directory-admission",...request},signal);}
  assetAdmission(request:{session_id:string;action_id:string;preflight_only?:true;command:import("@onepix/agent-contracts").AssetWorkspaceCommandV1;read_version?:import("@onepix/domain").AssetVersionRefV1|undefined},signal:AbortSignal):Promise<unknown>{return this.#request({kind:"asset-admission",...request},signal);}
  sourceAdmission(request: {session_id:string;action_id:string;import_operation_id:string}, signal: AbortSignal): Promise<unknown> { return this.#request({kind:"source-admission",...request},signal); }
  fileReference(request:{session_id:string;reference:import("@onepix/domain").TaskAgentFileReference},signal:AbortSignal):Promise<unknown>{return this.#request({kind:"file-reference-materialize",...request},signal);}
  sourceRefresh(request:{session_id:string;action_id:string;adoption_id:string;expected_revision:number},signal:AbortSignal):Promise<unknown>{return this.#request({kind:"source-refresh",...request},signal);}
  describe(session_id: string, signal: AbortSignal): Promise<unknown> { return this.#request({ kind: "describe", session_id }, signal); }
  skillGrant(session_id: string, signal: AbortSignal): Promise<unknown> { return this.#request({ kind: "skill-grant", session_id }, signal); }
  execute(request: WorkspaceHostRequest, signal: AbortSignal): Promise<unknown> { return this.#request({ kind: "execute", ...request }, signal); }
  lookup(request: WorkspaceHostRequest, signal: AbortSignal): Promise<unknown> { return this.#request({ kind: "lookup", ...request }, signal); }
  #request(input: object, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted(); const port = this.#port, generation_id = this.#generation;
    if (!port || !generation_id || this.#pending.size >= 32) return Promise.reject(Error("workspace_bridge_unavailable"));
    const request_id = `workspace_${randomUUID().replaceAll("-", "")}`;
    const request = workspaceBridgeRequestSchema.parse({ schema_version: 1, generation_id, request_id, ...input });
    if (!boundedWorkspaceMessage(request)) return Promise.reject(Error("workspace_request_limit"));
    return new Promise((resolve, reject) => {
      const abort = () => port.postMessage({ schema_version: 1, generation_id, request_id, kind: "cancel" });
      const read = request.kind === "execute" && isWorkspaceRead(request.command);
      const timer = setTimeout(() => { this.#pending.delete(request_id); dispose(); reject(Error(read ? "workspace_operation_timeout" : "workspace_operation_outcome_unknown")); }, 600000);
      const dispose = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); };
      this.#pending.set(request_id, { read, resolve, reject, dispose }); signal.addEventListener("abort", abort, { once: true });
      try { port.postMessage(request); } catch { this.#pending.delete(request_id); dispose(); reject(Error("workspace_bridge_unavailable")); }
    });
  }
}
