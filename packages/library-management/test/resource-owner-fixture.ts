import type { ResourceOwnedCurrent } from "@onepix/application";
import type { ResourceIdentity } from "@onepix/domain";
type ResourceKind = ResourceIdentity["kind"];
import { resourceContentDigest } from "../../persistence/src/resource-owner-store.js";
export function systemResource<T>(kind: ResourceKind, id: string, body: T): ResourceOwnedCurrent<T> {
  const ref = {
    kind,
    id,
    scope: {
      kind: "global"
    } as const,
    revision: 0,
    digest: "0".repeat(64)
  };
  const content = {
    metadata: {
      schema_version: 1 as const,
      ref,
      name: "Packaged resource",
      summary: "Read-only packaged source",
      applicability: {
        stages: [],
        tags: [],
        languages: [],
        condition: "Creative guidance"
      },
      origin: "system" as const,
      dependencies: [],
      created_at: "2026-09-07T00:00:00Z",
      updated_at: "2026-09-07T00:00:00Z"
    },
    body
  };
  ref.digest = resourceContentDigest(content);
  return {
    content,
    state: {
      ref,
      state_revision: 0,
      status: {
        lifecycle: "live",
        requested_enabled: true,
        effective_ref: ref,
        validation: {
          state: "passed",
          ref,
          issues: []
        },
        projection: {
          state: "not_required",
          ref,
          issues: []
        }
      }
    }
  };
}
