import { assertStyleDependencyScope, findStyleComponent, sameResourceRevision, styleAssetDependencies, styleSourceRevisionSchema, styleComponentTypes, type StyleSelection, type StyleSourceBody, type StyleSourceRevision } from "@onepix/domain";
import type { ResourceAccessContext, ResourceOwnedRevision, ResourceOwnerRepository } from "./contracts.js";
import { requireOwnerScope, ResourceOwnerError, snapshotResourceAccessContext, snapshotResourceOwnerInput, unwrapResource } from "./owner-service.js";

/** Read exact leaf revisions; no current-head lookup, implicit grants, effects or recursive presets. */
export async function readStyleDependencies(context: ResourceAccessContext, rawSource: ResourceOwnedRevision<StyleSourceBody>, repository: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision">): Promise<StyleSourceRevision[]> {
  const access = snapshotResourceAccessContext(context), source = snapshotResourceOwnerInput(rawSource, styleSourceRevisionSchema);
  requireOwnerScope(access, source.metadata.ref.scope);
  const sources: StyleSourceRevision[] = [];
  for (const ref of styleAssetDependencies(source.body)) {
    assertStyleDependencyScope(source.metadata.ref, ref);
    requireOwnerScope(access, ref.scope);
    const raw = unwrapResource(await repository.readRevision(access, ref));
    if (!raw) throw new ResourceOwnerError("not_found", "Missing exact style component revision");
    const leaf = snapshotResourceOwnerInput(raw, styleSourceRevisionSchema);
    if (!sameResourceRevision(leaf.metadata.ref, ref)) throw new ResourceOwnerError("recovery_required", "Style repository returned a different exact revision");
    sources.push(leaf);
  }
  if (source.body.schema_version === 2 && source.body.style_type === "preset") {
    for (const slot of ["layout", "brand", "art", "camera"] as const) {
      const ref = source.body.spec[slot];
      if (ref) findStyleComponent(ref, slot, sources.map(value => ({ ref: value.metadata.ref, body: value.body })), source.metadata.ref);
    }
  }
  return sources;
}

export async function readStyleSceneSources(context: ResourceAccessContext, source: ResourceOwnedRevision<StyleSourceBody>, components: StyleSelection["components"], repository: Pick<ResourceOwnerRepository<StyleSourceBody>, "readRevision">): Promise<StyleSourceRevision[]> {
  const result = await readStyleDependencies(context, source, repository);
  for (const slot of styleComponentTypes) {
    const ref = components?.[slot]; if (!ref) continue;
    requireOwnerScope(context, ref.scope);
    let leaf = sameResourceRevision(ref, source.metadata.ref) ? source : result.find(value => sameResourceRevision(value.metadata.ref, ref));
    if (!leaf) {
      const raw = unwrapResource(await repository.readRevision(context, ref));
      if (!raw || !sameResourceRevision(raw.metadata.ref, ref)) throw new ResourceOwnerError("not_found", "Missing exact task style component");
      leaf = snapshotResourceOwnerInput(raw, styleSourceRevisionSchema); result.push(leaf);
    }
    findStyleComponent(ref, slot, [{ ref: leaf.metadata.ref, body: leaf.body }]);
  }
  return result;
}
