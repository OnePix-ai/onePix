# Update Channels

onePix has exactly two update channels: `rc` and `stable`.

## Channel Rules

- `rc` accepts only SemVer prereleases shaped like `x.y.z-rc.n`.
- `stable` accepts only versions without a prerelease suffix.
- An RC installation offers the highest compatible version available across both
  channels. For example, `0.2.0` follows `0.2.0-rc.9`, and `0.3.0-rc.1` ranks
  above both. The release publication date does not determine this ordering.
- A stable installation follows newer stable versions, including after an RC
  installation has upgraded to stable.
- The update feed owner and repository are fixed in Electron Main. Renderer and
  Preload cannot supply a URL, repository, token, or installer command.

Preload exposes `check`, `dismissReminder`, `download`, `get`,
`restartAndInstall`, and `subscribe`. Update status stays inline in the existing Settings project-information panel,
including optional release date and bounded plain-text notes. Packaged builds
check for updates after startup. **Automatically download updates** is on by
default. Turning it off leaves the **Download update** action available in
Settings. The Settings entry shows **Update available** when an update is found
and **Update ready** after the download is verified.

onePix shows an in-app reminder once the main window is in the foreground and no
tasks are running. **Later** dismisses it until the app fully exits and reopens.
Each launch shows at most one reminder, and each update version can be offered
twice. Installation requires a user action, and active tasks defer installation
until the user retries.
The activity gate includes native execution lifetimes (including accepted background
work), current task-session/Agent planning and pending Main/direct/batch requests.
Settled native ownership releases stale planning projections after failures.
The managed installer refuses new Utility work once installation starts and
until the install fails or onePix quits. This includes macOS native verification
before the delayed quit. GitHub HTML notes are converted to
bounded inert text before display.

The native application menu and dialogs follow persisted `ui_language` (Chinese,
English, or system), including About onePix and Check for Updates. Manual checks
report no update, progress, deferral, and failures. Background check failures
remain quiet. Development builds keep the updater disabled. Protected macOS
packages include both DMG and ZIP with signing and notarization. A managed update
requires the selected release's platform-specific update metadata and signed
package. A release with only unsigned installers is available to clients using
public installer updates.

## Public Installer Updates

Packaged builds without Developer ID or Authenticode use the fixed public onePix
GitHub Releases feed. The app selects the highest eligible version with an
installer for the current operating system and architecture. It downloads the
installer to the local cache, checks the byte length and GitHub asset SHA-256,
and preserves the system's Internet-download marking. A verified cached
installer stays ready after relaunch even with automatic downloads turned off.
**Install update** verifies the file again and opens the local DMG or EXE.
Quit onePix before completing the installation.

Use **Settings → About onePix → Updates → Check for updates** to look for a
newer version. The release page provides installer checksums and the accompanying
FFmpeg source materials. [GitHub Releases](https://github.com/OnePix-ai/onePix/releases)

Test RC-to-RC, RC-to-stable and stable-to-stable upgrades. Install the earlier
version and verify that it discovers, downloads, verifies and opens the later
installer. A stable installation should ignore a newer RC.

## Publish A Candidate

1. Complete the [release candidate runbook](release-candidate.md).
2. Require the exact `v<version>` tag to resolve to the candidate SHA.
3. Build each target once in the protected matrix.
4. Verify signatures, lifecycle, update metadata, report digests, and
   attestations against the same artifact manifest.
5. Aggregate all three exact target records.
6. Publish only the already verified bytes. Do not rebuild, rename, recompress,
   or edit metadata after verification.

Managed update downloads use a bounded temporary file, verify the expected length and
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
