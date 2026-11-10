# Repair public native-command text mistaken for a credential

## Evidence and intended behavior

The public identifier `resources.knowledge.read-section` is 32 UTF-8 bytes and matches the conservative three-segment compact-JWT heuristic. `preflightSafeJsonValue({query: "resources.knowledge.read-section", limit: 8}, persistenceBounds)` rejects it at `query`. Real native Knowledge owner/projection searches reproduce `validation_failed` for both affected tasks' actual queries; changing only that identifier to an ordinary description makes both searches succeed. Source bytes, resource identities, index chunks and original owner/readiness identities have independently passed verification.

Allow this exact public identifier as ordinary text, including inside normal prose. Keep conservative rejection of other token-shaped strings, actual JWTs, authorization/Bearer values, secret assignments and mixed text containing any real credential. Do not exempt arbitrary dotted identifiers, remove the secret check or alter data-size limits. The existing hostname-span exception and overlapping-token checks provide a narrow pattern for an exact, bounded identifier exception. This restores an existing native command contract; it does not add a workflow or media capability.

## Plan and verification

1. Add focused failing safety cases for the exact public identifier in prose and safe JSON. Add negative controls for extended token-like forms, real JWTs adjacent to the identifier, Bearer credentials and secret assignments.
2. Apply the narrow bounded exception and retain all existing credential checks, including overlapping matches and JWT header validation within excepted spans.
3. Add a native Knowledge owner plus real file projection regression using the public identifier in a technical query; use isolated fixtures and no user records or provider calls. Verify the model-port JSON result accepts the same command identifier while rejecting mixed credentials. That direct probe passes already because its JWT pattern requires an encoded JSON-header prefix, so no model-port runtime or shared-policy refactor is needed.
4. Run affected safety/direct regressions, TypeScript checking and desktop build on final sources, then independently review and merge/push under the user's standing authorization. Full E2E, packaging and release gates are outside this localized change.
5. Resume three-episode production through onePix. Preserve all sources, media, tasks and failed attempts. The temporary compiled location-only diagnostic has already been removed and the normal build restored byte-for-byte; it must not ship.
