import { sameResourceScope, type AssetReferenceEdgeV1, type AssetVersionRefV1 } from "@onepix/domain";
export interface AssetLifecycleStateV1 { readonly revision: number; readonly archived: boolean; }
export interface AssetReferenceStore {
 isDeleted?(version:AssetVersionRefV1):Promise<boolean>;
 unregisterTask?(taskId:string):Promise<void>;
 addEdges(edges: readonly AssetReferenceEdgeV1[]): Promise<void>;
 forTask(taskId: string): Promise<readonly AssetReferenceEdgeV1[]>;
 forVersion(version: AssetVersionRefV1): Promise<readonly AssetReferenceEdgeV1[]>;
 lifecycle(version: AssetVersionRefV1): Promise<AssetLifecycleStateV1>;
 setArchived(version: AssetVersionRefV1, expectedRevision: number, archived: boolean, admit: () => Promise<void>): Promise<AssetLifecycleStateV1>;
 withHistoryProtection<T>(taskId: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T>;
}
export interface AssetRetentionPort {
 prepareHistoryDeletion(taskId: string, signal: AbortSignal): Promise<void>;
 withHistoryDeletion<T>(taskId: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T>;
}
export class AssetLifecycleService {
 private readonly options: { references: AssetReferenceStore; authorize(version: AssetVersionRefV1): Promise<void>; visibleScope?: ((scope: AssetReferenceEdgeV1["from"]["scope"]) => boolean) | undefined };

 constructor(options: { references: AssetReferenceStore; authorize(version: AssetVersionRefV1): Promise<void>; visibleScope?: ((scope: AssetReferenceEdgeV1["from"]["scope"]) => boolean) | undefined }) {this.options=options;}
 async archive(version: AssetVersionRefV1): Promise<void> {
  await this.options.authorize(version); const state = await this.options.references.lifecycle(version);
  if (state.archived) return;
  await this.options.references.setArchived(version, state.revision, true, () => this.options.authorize(version));
 }
 async deletionImpact(version: AssetVersionRefV1) {
  await this.options.authorize(version);
  const references = (await this.options.references.forVersion(version)).filter(edge => edge.relation !== "publication");
  // The caller may display authorized task IDs; hidden references still prevent deletion.
  return references.map(edge => (this.options.visibleScope?.(edge.from.scope) ?? sameResourceScope(edge.from.scope, version.scope)) ? { kind: "visible" as const, edge } : { kind: "restricted" as const });
 }
}
