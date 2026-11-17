import { canonicalCreationValue, type AssetRetentionPort, type AssetReferenceStore } from "@onepix/application";
import type { FileAssetPublicationStore } from "@onepix/persistence";
import type { AssetPublicationV1 } from "@onepix/domain";
export class AssetRetentionOwner implements AssetRetentionPort {
 constructor(private readonly options: { references: AssetReferenceStore;canRetireHistoryTask?:(taskId:string)=>Promise<boolean>; publications: Pick<FileAssetPublicationStore, "load" | "loadByTask">; closure: { verifyPublication(publication: AssetPublicationV1, signal: AbortSignal): Promise<void> } }) {}
 private async verify(taskId: string, signal: AbortSignal): Promise<void> {
  // Publication owners contain the independently retained package. Only the asset lifecycle removes it.
  if (await this.options.publications.loadByTask(taskId)) throw Error("asset_retention_managed_owner");
  const edges = await this.options.references.forTask(taskId), checked = new Set<string>();
  for (const edge of edges) {
   signal.throwIfAborted();if(await this.options.references.isDeleted?.(edge.to))continue; const key = canonicalCreationValue(edge.to); if (checked.has(key)) continue;
   const origins = await this.options.references.forVersion(edge.to);
   const publicationEdge = origins.find(row => row.relation === "publication");
   const state = publicationEdge ? await this.options.publications.load(publicationEdge.from.id) : undefined;
   if (!state?.receipt || canonicalCreationValue(state.receipt.version) !== key) throw Error("asset_retention_publication_incomplete");
   await this.options.closure.verifyPublication(state.receipt, signal); checked.add(key);
  }
 }
 async prepareHistoryDeletion(taskId: string, signal: AbortSignal): Promise<void> {
  return this.options.references.withHistoryProtection(taskId, signal, () => this.verify(taskId, signal));
 }
 async withHistoryDeletion<T>(taskId: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  return this.options.references.withHistoryProtection(taskId, signal, async () => { await this.verify(taskId, signal); signal.throwIfAborted(); const result=await operation();if(!this.options.canRetireHistoryTask||await this.options.canRetireHistoryTask(taskId))await this.options.references.unregisterTask?.(taskId);return result; });
 }
}
