# Update Channels

onePix has exactly two update channels: `rc` and `stable`.

## Channel Rules

- `rc` accepts only SemVer prereleases shaped like `x.y.z-rc.n`.
- `stable` accepts only versions without a prerelease suffix.
- An rc installation consumes only rc metadata.
- A stable installation consumes only stable metadata.
- Crossing channels requires an explicit installer operation.
- The update feed owner and repository are fixed in Electron Main. Renderer and
  Preload cannot supply a URL, repository, token, or installer command.

The Preload surface remains exactly `check`, `download`, `get`,
`restartAndInstall`, and `subscribe`. Update status stays inline in the existing Settings project-information panel,
including optional release date and bounded plain-text notes. A Main-owned native
dialog offers new releases after startup and verified installation after download.
Cancel/Later only dismisses that offer for the current session; manual menu checks
and Settings actions remain available. Downloads and installation require separate
consent. Active tasks defer installation until the user retries after they finish.
The activity gate includes native execution lifetimes (including accepted background
work), current task-session/Agent planning and pending Main/direct/batch requests.
Settled native ownership releases stale planning projections after failures. Once a verified installation starts, new Utility work
is refused until installation fails or the application exits; this also covers
macOS native verification before the delayed quit. Errors from Settings-origin
installation receive the same native feedback. GitHub HTML notes are converted to
bounded inert text before display.

The native application menu and dialogs follow persisted `ui_language` (Chinese,
English, or system), including About onePix and Check for Updates. Manual checks
report no update, progress, deferral, and failures; background check failures remain
quiet. Development and unsigned builds keep automatic updates disabled. Protected
macOS packaging already includes both DMG and ZIP with signing/notarization; only
published verified release bytes and matching channel metadata are eligible.

## Private RC Update Check

The private acceptance build can query onePix Releases from the Main process.
Provide a tester-owned GitHub credential scoped to the onePix repository with
Contents read access in the `ONEPIX_PREVIEW_GITHUB_TOKEN` process environment.
Main takes the credential out of its environment before initializing its child
processes. The check looks for a newer RC with an installer for the current
architecture. The download button opens the corresponding GitHub Release in
the system browser for manual installation.

Install rc.4 and use **Check for Updates** after rc.5 is published. Confirm
that onePix shows rc.5 and opens its release page, then install rc.5. Keep the
credential in the tester's launch session. The build only receives the preview
feature flag.

## Publish A Candidate

1. Complete the [release candidate runbook](release-candidate.md).
2. Require the exact `v<version>` tag to resolve to the candidate SHA.
3. Build each target once in the protected matrix.
4. Verify signatures, lifecycle, update metadata, report digests, and
   attestations against the same artifact manifest.
5. Aggregate all three exact target records.
6. Publish only the already verified bytes. Do not rebuild, rename, recompress,
   or edit metadata after verification.

Update downloads use a bounded temporary file, verify the expected length and
SHA-512, and rename atomically. Corrupt, truncated, redirected, oversized, or
interrupted downloads fail closed and remove partial bytes before retry.

The update fixture gate writes
`test-results/release-hardening/<candidate-sha>/local/update-fixture.json` only after both the
loopback HTTPS integration phase and inline Settings UI phase pass. The report
is canonical, mode 0600, candidate-bound, target-bound, and records zero
external requests and zero paid operations. Target collection rejects missing,
noncanonical, cross-candidate, or cross-target update reports.

## Promote rc To Stable

Promotion is a new release candidate, not a metadata edit. Set a stable
version, commit it, run the full local gate, create a new matching tag, and run
the protected three-target workflow again. Do not reuse rc evidence or bytes
under a stable identity.

## Withdraw A Release

On a bad release:

1. Stop serving its channel metadata or mark the release unavailable.
2. Do not move the tag, overwrite assets, or publish contradictory bytes.
3. Preserve manifest, signature, attestation, and failure evidence.
4. Direct affected users to an explicit verified rollback when necessary.
5. Fix the defect and issue a higher same-channel patch candidate.

Never publish a silent downgrade. Lifecycle details are in [lifecycle and
rollback](lifecycle-and-rollback.md).
