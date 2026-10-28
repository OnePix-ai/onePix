import { createHash } from "node:crypto";
import { TypedResourceOwner, type TypedResourceOwnerDependencies } from "@onepix/application";
import { sameResourceIdentity, sameResourceRevision, styleRequiresLocalProjection, styleSourceBodySchema, type ResourceDefaultBinding, type ResourceRevisionMetadata, type ResourceState, type StyleSourceBody } from "@onepix/domain";
import { FileResourceCommitStore } from "../../../../../persistence/src/resource-commit-store.js";
import { canonicalAgentJson } from "../../../../../persistence/src/agent-record-file.js";

/** Defaults follow a maintained built-in identity; exact pins in existing tasks do not. */
type BuiltinHeader = { metadata: ResourceRevisionMetadata; state: ResourceState };
export function refreshedBuiltinStyleDefaults(bindings: readonly ResourceDefaultBinding[], headers: readonly BuiltinHeader[]) {
  return bindings.flatMap(binding => {
    if (binding.kind !== "style" || !binding.target || binding.target.scope.kind !== "global") return [];
    const current = headers.find(header => header.metadata.origin === "system" && sameResourceIdentity(header.metadata.ref, binding.target!));
    if (!current || sameResourceRevision(current.metadata.ref, binding.target) || current.state.status.lifecycle !== "live" || !current.state.status.requested_enabled || !current.state.status.effective_ref || !sameResourceRevision(current.state.status.effective_ref, current.metadata.ref)) return [];
    return [{ binding, target: current.metadata.ref }];
  });
}

export async function refreshBuiltinStyleDefaults(options: {
  root: string;
  headers: readonly BuiltinHeader[];
  dependencies: TypedResourceOwnerDependencies<StyleSourceBody>;
  now(): string;
}) {
  const changes = refreshedBuiltinStyleDefaults([...(await new FileResourceCommitStore(options.root).readSnapshot()).defaults.values()], options.headers);
  if (changes.length === 0) return;
  const sourceWriteDenied = async (): Promise<never> => { throw Error("Builtin default refresh cannot author or validate resource contents"); };
  const owner = new TypedResourceOwner(options.dependencies, { kind: "style", body: styleSourceBodySchema,
    projectionRequired: styleRequiresLocalProjection, prepare: sourceWriteDenied, validate: sourceWriteDenied });
  for (const { binding, target } of changes) {
    const { kind, purpose, scope, revision } = binding;
    const id = createHash("sha256").update(canonicalAgentJson({ binding, target })).digest("hex");
    const result = await owner.mutate({ actor: "system", task_scope: scope, allow_global: true, allow_global_write: true,
      operation_id: `resource_operation_${id}`, timestamp: options.now() }, {
      schema_version: 1, action: "set_default", reason: "Refresh the selected built-in style to its current packaged definition",
      change: { slot: { kind, purpose, scope }, expected_revision: revision, target },
    });
    if (result.status === "error" && result.error.code !== "revision_conflict") throw Error(`builtin_style_default_refresh_${result.error.code}`);
  }
}
