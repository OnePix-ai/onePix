import type { AgentCitationV1 } from "@onepix/agent-contracts";
import { canonicalJson, canonicalSha256 } from "./canonical.js";

/** The full citation keeps its evidence text once; this pointer binds all retained
 * text, source identity, attribution and metadata without duplicating that prose. */
export async function sharedResourceContextPointer(citation: Extract<AgentCitationV1, { kind: "shared_resource" }>): Promise<string> {
  return canonicalJson({
    schema_version: 1,
    kind: "shared_resource_pointer",
    display_label: citation.display_label,
    scope: citation.scope,
    proof: citation.proof,
    citation_digest: await canonicalSha256(citation),
  });
}
