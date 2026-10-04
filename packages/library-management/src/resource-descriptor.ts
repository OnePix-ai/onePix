import { resourceDescriptorSchema, resourceOperationSchema, type ResourceDefaultBinding, type ResourceDescriptor, type ResourceRevisionMetadata, type ResourceState } from "@onepix/domain";
import { requireOwnerScope, type ResourceAccessContext } from "@onepix/application";

/** Host protection is an identity policy, distinct from the author's provenance. */
export function describeResource(
  header: { readonly metadata: ResourceRevisionMetadata; readonly state: ResourceState; readonly defaults: readonly ResourceDefaultBinding[] },
  context: ResourceAccessContext,
  protection: { readonly system_protected: boolean },
): ResourceDescriptor {
  requireOwnerScope(context, header.metadata.ref.scope);
  const { status } = header.state;
  const allowed: ResourceDescriptor["allowed_operations"] = [];
  const restrictions: ResourceDescriptor["restrictions"] = [];
  for (const operation of resourceOperationSchema.options) {
    let denial: { code: ResourceDescriptor["restrictions"][number]["code"]; message: string } | undefined;
    if (protection.system_protected && ["update", "trash", "restore", "validate", "set_enabled", "rebuild_projection"].includes(operation)) {
      denial = { code: "protected_resource", message: "Packaged source is read-only; clone it to edit a custom resource" };
    } else if (operation === "preview" && (header.metadata.ref.kind !== "style" || status.projection.state !== "ready" || !status.projection.manifest_ref)) {
      denial = { code: "unsupported_capability", message: "No verified style preview is available for this version" };
    } else if (operation === "restore" && status.lifecycle !== "trashed") {
      denial = { code: "validation_failed", message: "Only a trashed resource can be restored" };
    } else if (status.lifecycle === "trashed" && ["update", "validate", "set_enabled", "set_default", "rebuild_projection"].includes(operation)) {
      denial = { code: "validation_failed", message: "Restore this resource before changing its content or availability" };
    } else if (operation === "set_default" && !status.effective_ref) {
      denial = { code: "validation_failed", message: "An independently usable enabled revision is required for a default" };
    } else if (operation === "rebuild_projection" && (status.projection.state === "not_required" || status.validation.state !== "passed")) {
      denial = { code: "unsupported_capability", message: "This operation requires a validated source with a derived projection" };
    }
    if (denial) restrictions.push({ operation, ...denial }); else allowed.push(operation);
  }
  return resourceDescriptorSchema.parse({ ...header.metadata, state_revision: header.state.state_revision, status, default_bindings: [...header.defaults], system_protected: protection.system_protected, allowed_operations: allowed, restrictions });
}
