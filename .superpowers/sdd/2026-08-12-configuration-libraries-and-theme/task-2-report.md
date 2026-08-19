# Task 2 report — audited library persistence

## Scope

Added file-backed managed-library record, approval, and audit stores to
`@onepix/persistence`. The stores use the existing guarded atomic-record
primitive and its cross-process leases; no renderer, Foundation, native,
release, or ledger code was changed.

## RED / GREEN

- RED: the new record/audit test files were run before the stores existed;
  all 12 assertions failed because the public `FileLibrary*` constructors were
  absent.
- GREEN: the final managed-library contracts plus focused/adjacent persistence
  suite passes all 39 assertions.

## Behavior and boundaries

- `FileLibraryRecordRepository` snapshots local managed records, uses an exact
  revision CAS under the record lease, deletes only at the supplied revision,
  and lists by `kind`, then `id`.
- `FileLibraryApprovalStore` persists only strict approval metadata in its
  approval authority. A separately keyed, schema-validated candidate envelope
  is stored only when a command has a candidate; expired approvals are not
  returned. Reads reconstruct and revalidate the command.
- `FileLibraryAuditStore` validates strict audit events, leases the event ID,
  rejects every duplicate event ID, and lists one record's events by timestamp
  and event ID descending with a maximum of 200.
- The managed-library namespaces were registered with interrupted-write
  recovery. All records retain the existing 0600 canonical envelope, bounded
  duplicate-key parser, no-follow reads, identity guards, quarantine, and
  root-replacement protections.

## Verification

- `node .../vitest.mjs run packages/library-management/test/records.test.ts packages/persistence/test/library-record-store.test.ts packages/persistence/test/library-audit-store.test.ts packages/persistence/test/file-memory-store.test.ts packages/persistence/test/file-document-store.test.ts packages/persistence/test/agent-stores.test.ts` — 39 passed.
- `git diff --check` and the focused persistence security-import scan passed.
- Project typecheck was attempted; it is blocked by the environment's failed
  pnpm dependency reconstruction (DNS unavailable), leaving unrelated packages
  such as Electron update, Lucide, OpenAI Agents, Undici, and parser packages
  unresolved. The compiler emitted no Task 2 file diagnostics.

## Review

Independent specification and security/quality reviews both returned **READY**
after two Important findings were corrected with new RED/GREEN regressions:
candidate envelopes are bound to their approval ID and command digest, orphan
candidates are fail-closed and removable, and approval `get` holds the same
lease as create/delete.
