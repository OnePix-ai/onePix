import type { FileHandle } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { withProcessRootLock } from "./task-lock.js";

/** Trusted assembly supplies this port; persistence has no native/Electron dependency. */
export interface AgentRecordLeasePort {
  acquire(request: {
    readonly root: string;
    readonly namespace: string;
    readonly taskId?: string;
    readonly originalHandle: FileHandle;
    readonly directory: { readonly dev: number; readonly ino: number; readonly realPath: string };
  }): Promise<AgentRecordLeaseGuard>;
}
export interface AgentRecordLeaseGuard {
  read?(name:string):Promise<{readonly identity:string;readonly sha256:string;readonly bytes:Uint8Array}>;
  write(request: { readonly name: string; readonly bytes: Uint8Array; readonly createOnly: boolean },
    prepared?: (identity: string) => void): Promise<{ readonly identity: string }>;
  delete(request: { readonly name: string; readonly identity?: string; readonly sha256?: string }): Promise<boolean>;
  quarantine(name: string): Promise<boolean>;
  close(): Promise<void>;
}
interface Held {
  readonly key: string;
  readonly namespace: string;
  readonly guard: AgentRecordLeaseGuard;
  active: boolean;
}
const context = new AsyncLocalStorage<readonly Held[]>();
let provider: AgentRecordLeasePort | undefined;
let active = 0;

export function configureAgentRecordLeasePort(value: AgentRecordLeasePort): void {
  if (active !== 0) throw Error("record_lease_configuration_in_use");
  provider = value;
}

// Index/aggregate/owner namespaces precede the records they can read or write.
// This includes corruption reads, which acquire a guard before quarantine.
// See the unit's record-lease-consumer-audit.md for the complete caller audit.
const ownerNamespaces = new Set([
  "series-runs-v1",
  "creation-source-adoptions-v1", "manual-materials-v1",
  "creation-file-claims-v1",
  "asset-references-v1", "asset-adoptions-v1", "asset-publications-v1",
  "creation-research-v1",
  "skill-evaluation-task-operations-v1",
  "style-preview-operations-v1",
]);
const aggregateNamespaces = new Set([
  "creation-task-admissions-v1", "creation-task-admissions-v2",
  "creation-sessions-v1", "creation-sessions-v2",
  "managed-library-document-projections",
  "producer-final-checkpoints-v1",
  "task-sessions",
]);
function order(namespace: string): string {
  return `${ownerNamespaces.has(namespace) ? "0" : aggregateNamespaces.has(namespace) ? "1" : "2"}:${namespace}`;
}
export async function withRecordLease<T>(
  request: Parameters<AgentRecordLeasePort["acquire"]>[0],
  operation: () => Promise<T>,
): Promise<T> {
  const key = `${request.root}\0${request.namespace}`;
  const parents = context.getStore() ?? [];
  if (parents.some(parent => !parent.active)) throw Error("record_lease_expired");
  const existing = parents.find(parent => parent.key === key);
  if (existing !== undefined) return operation();
  if (parents.some(parent => order(parent.namespace) >= order(request.namespace))) {
    throw Error("record_lease_order_invalid");
  }
  if (provider === undefined) throw Error("record_lease_port_required");
  const configured = provider;
  return withProcessRootLock(request.directory.realPath, "record-namespace", async () => {
    const guard = await configured.acquire(request);
    const held: Held = { key, namespace: request.namespace, guard, active: true };
    active += 1;
    try { return await context.run([...parents, held], operation); }
    finally {
      held.active = false;
      active -= 1;
      await guard.close();
    }
  });
}
export function heldRecordLease(root: string, namespace: string): AgentRecordLeaseGuard {
  const parents = context.getStore() ?? [];
  const held = parents.find(parent => parent.key === `${root}\0${namespace}`);
  if (held === undefined || parents.some(parent => !parent.active)) throw Error("record_lease_expired");
  return held.guard;
}

/** Fixed app-owned journal writes use the same original-handle lease provider. */
export async function acquireFixedRecordLease(request:Parameters<AgentRecordLeasePort["acquire"]>[0]):Promise<AgentRecordLeaseGuard>{
 if(provider===undefined)throw Error("record_lease_port_required");
 active+=1;
 try {
   const guard=await provider.acquire(request);let closed=false;
   return {...guard,...(guard.read?{read:guard.read.bind(guard)}:{}),write:guard.write.bind(guard),delete:guard.delete.bind(guard),quarantine:guard.quarantine.bind(guard),close:async()=>{if(closed)return;closed=true;try{await guard.close();}finally{active-=1;}}};
 } catch(error){active-=1;throw error;}
}
