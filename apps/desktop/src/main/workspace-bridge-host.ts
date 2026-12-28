import { boundedWorkspaceMessage, executeWorkspaceCommand, WorkspaceCommandError, workspaceBridgeRequestSchema, workspaceBridgeResponseSchema, workspaceMessageData, type WorkspaceMessagePort } from "../shared/workspace-bridge.js";
import type { WorkspaceHostRequest } from "./workspace-host.js";
interface Service {
  fileReference?(request:{session_id:string;reference:import("@onepix/domain").TaskAgentFileReference},signal:AbortSignal):Promise<unknown>;
  assetDirectoryAdmission?(request:{session_id:string;read_version?:import("@onepix/domain").AssetVersionRefV1|undefined},signal:AbortSignal):Promise<unknown>;
  assetAdmission?(request:{session_id:string;action_id:string;command:import("@onepix/agent-contracts").AssetWorkspaceCommandV1;read_version?:import("@onepix/domain").AssetVersionRefV1|undefined},signal:AbortSignal):Promise<unknown>;
  sourceRefresh?(request:{session_id:string;action_id:string;adoption_id:string;expected_revision:number},signal:AbortSignal):Promise<unknown>;
  sourceAdmission?(request:{session_id:string;action_id:string;import_operation_id:string},signal:AbortSignal):Promise<unknown>;
  execute(request: WorkspaceHostRequest, signal: AbortSignal): Promise<unknown>;
  lookup(request: WorkspaceHostRequest, signal: AbortSignal): Promise<unknown>;
  describe(session_id: string): Promise<unknown>;
  skillGrant(session_id: string): Promise<unknown>;
}
export class WorkspaceBridgeHost {
  #port: WorkspaceMessagePort | undefined;
  #disposed = false;
  readonly #issued = new Set<string>();
  readonly #pending = new Map<string, AbortController>();
  readonly #message = (event: unknown) => { void this.#receive(workspaceMessageData(event)); };
  readonly #close = () => this.dispose();
  constructor(private readonly service: Service, private readonly generation: string) {}
  attach(port: WorkspaceMessagePort) {
    if (this.#disposed || this.#port) { port.close(); throw Error("workspace_bridge_unavailable"); }
    this.#port = port; port.on("message", this.#message); port.on("close", this.#close); port.start();
  }
  dispose() {
    if (this.#disposed) return; this.#disposed = true;
    for (const pending of this.#pending.values()) pending.abort(); this.#pending.clear();
    this.#port?.off("message", this.#message); this.#port?.off("close", this.#close); this.#port?.close(); this.#port = undefined;
  }
  async #receive(value: unknown) {
    if (this.#disposed) return;
    const parsed = boundedWorkspaceMessage(value) ? workspaceBridgeRequestSchema.safeParse(value) : undefined;
    if (!parsed?.success || parsed.data.generation_id !== this.generation) { this.dispose(); return; }
    const request = parsed.data;
    if (request.kind === "cancel") { this.#pending.get(request.request_id)?.abort(); return; }
    if (this.#pending.size >= 32 || this.#issued.size >= 4096 || this.#issued.has(request.request_id)) { this.dispose(); return; }
    this.#issued.add(request.request_id); const controller = new AbortController(); this.#pending.set(request.request_id, controller);
    const base = { schema_version: 1 as const, generation_id: this.generation, request_id: request.request_id };
    try {
      const result = request.kind === "file-reference-materialize" ? await this.service.fileReference?.(request,controller.signal) : request.kind === "asset-directory-admission" ? await this.service.assetDirectoryAdmission?.(request,controller.signal) : request.kind === "asset-admission" ? await this.service.assetAdmission?.(request,controller.signal) : request.kind === "source-refresh" ? await this.service.sourceRefresh?.(request,controller.signal) : request.kind === "source-admission" ? await this.service.sourceAdmission?.(request,controller.signal) : request.kind === "describe" ? await this.service.describe(request.session_id) : request.kind === "skill-grant" ? await this.service.skillGrant(request.session_id) : request.kind === "lookup" ? await this.service.lookup(request, controller.signal) : await executeWorkspaceCommand(request.command, () => this.service.execute(request, controller.signal));
      if (!this.#disposed) { const response = workspaceBridgeResponseSchema.parse({ ...base, status: "completed", result }); if (!boundedWorkspaceMessage(response)) throw Error("workspace_result_limit"); this.#port?.postMessage(response); }
    } catch (error) {
      const code = request.kind === "execute" && error instanceof WorkspaceCommandError
        ? error.code : "workspace_operation_outcome_unknown";
      if (!this.#disposed) this.#port?.postMessage({ ...base, status: "failed", code });
    }
    finally { this.#pending.delete(request.request_id); }
  }
}
