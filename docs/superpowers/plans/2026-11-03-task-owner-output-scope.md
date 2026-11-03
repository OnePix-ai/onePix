# Task ownership and output destination repair

The reproduced request has a project ID and global output. Both are valid and
independent: project membership governs resource authority; output policy governs
the destination of generated files. Preserve existing task records and media.

## Implementation

1. Add `taskOwnershipScope({project_id?}): ResourceScope` in the domain workspace
   module and export it by name. Use it only for task/run ownership, never to
   replace the deliberately source-scoped owner scratch workspace.
2. Test Agent/manual create, reopen, sidebar projection and idempotent retry across
   global, project/project and project/global inputs. Keep foreign owner/project
   rejection. The original code fails the two project/global create cases.
3. Add project/global approval, provider accounting and composition regressions.
   Derive resource scope from project membership. Keep metadata/run destination
   agreement and exact admission, operation, provider, cancellation and digest
   validation. Composition must accept a project owner with global output and
   reject a foreign project or global resource scope for that same owner.
4. Test original publication with a project source owner and global run output.
   Authenticate source scratch ownership independently from the output record.
   Preserve the output owner ID; use source-root fences only when source and
   destination scope coincide. The publisher retains its destination root,
   intent and native lease checks. Refuse changed trusted destinations.
5. Correct equivalent retry/recovery/retirement checks, keeping output equality
   separate from owner equality and retaining existing tamper matrices.
6. Run focused failing tests before each change, then affected regressions,
   TypeScript, desktop build and independent review. Build with CI Node24 when
   local Node25 crashes in V8 GC. No paid generation, full E2E, packaging or
   protected release evidence is required for this repair.

## Review focus

- Task ownership cannot change merely because output is global.
- Foreign project/operation/admission identities must still fail closed.
- Source scratch workspaces intentionally retain source scope and root fences.
- Publication cannot redirect away from the trusted selected destination.
- Existing failed drafts remain readable and retryable without a data reset.

## Completed verification

- Reproduced the project/global mismatch before the fix in both Agent and manual
  creation. Confirmed the original saved draft has the same mismatch.
- Final focused integration: 149 tests passed; creation/sidebar/retry projection:
  13 passed; cancelled/provider/local recovery: 37 passed.
- Workspace authority/publication/source preflight: 92 passed; retained source
  adoption/refresh: 4 passed; batch/series direct regressions: 39 passed. These
  sets overlap; their counts are not a combined suite total.
- The exact saved draft passed a read-only projection through the repaired
  service. Original JSON bytes were unchanged and no model call was made.
- Strict TypeScript, desktop JavaScript checks, desktop build, whitespace checks
  and independent scope/publication review passed. Desktop build used the
  official CI Node 24.22.1 runtime after local Node 25 crashed inside V8 GC.
- Full suites, E2E, paid generation and packaging/release gates were omitted
  because verification is limited to the affected ownership/destination paths.
  These are development checks, not Candidate or trusted release evidence.
