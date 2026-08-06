# Signing And Notarization

Signing is allowed only in the protected `onepix-release-approval` GitHub
Environment. Ordinary local packages are deliberately unsigned.

## Protected Variable Names

Configure values in the protected environment, never in source, command-line
arguments, artifacts, logs, issue text, or chat.

macOS uses these names:

- `MAC_CODE_SIGN_IDENTITY`
- `APPLE_TEAM_ID`
- `APPLE_API_KEY`
- `APPLE_API_KEY_ID`
- `APPLE_API_ISSUER`
- `CSC_LINK`
- `CSC_KEY_PASSWORD`

Windows uses these names:

- `CSC_LINK`
- `CSC_KEY_PASSWORD`
- `WINDOWS_CERTIFICATE_SUBJECT`
- `WINDOWS_CERTIFICATE_SHA1`

`RELEASE_CANDIDATE_MANIFEST` and `RELEASE_PROTECTED` are protected workflow
inputs, not Renderer or Preload configuration. Evidence may record only the
public certificate identity, Team ID, subject, thumbprint, timestamps, digests,
and pass/fail observations.

## macOS Checks

For both x64 and arm64, verify the app and all nested executable material before
attestation:

1. Confirm the architecture matches the target.
2. Run `codesign --verify --deep --strict --verbose=4` on the app.
3. Confirm hardened runtime and the reviewed entitlements.
4. Confirm the expected public Team ID on the app, helpers, FFmpeg, and ffprobe.
5. Run `spctl --assess --type execute`.
6. Submit for notarization and require success.
7. Staple the ticket and run `stapler validate` after downloading the artifact
   again.
8. Confirm the DMG and ZIP contain the same app identity and app.asar digest.

Do not upload a temporary keychain, API key file, certificate bytes, profile
path, or raw notarization response. Delete temporary credentials and keychains
even when a prior step fails.

## Windows Checks

For the x64 NSIS candidate:

1. Confirm the PE architecture is x64.
2. Require `Get-AuthenticodeSignature` to report `Valid`.
3. Match the configured public subject and SHA-1 thumbprint.
4. Verify the installer, installed onePix executable, FFmpeg, and ffprobe.
5. Confirm per-user silent install and uninstall behavior.
6. Compare installed package and source manifest digests.

SmartScreen reputation is not deterministic CI evidence. A reputation warning
does not replace Authenticode validation and is not recorded as a gate result.

## Evidence Rules

Run the repository verifier only after packaging has produced the final bytes:

```bash
node scripts/release/verify-target.mjs verify <canonical-request.json>
```

The request contains repository-relative release paths and public expected
certificate identities, never credential values. The verifier reruns native
platform checks, hashes every distributable artifact, and writes canonical
mode-0600 `target-verification.json`. Replacing a DMG, ZIP, or NSIS artifact
after this point invalidates both collection and publication.

Target evidence is valid only when it binds the release identity, artifact
manifest digest, public signing observations, notarization result where
applicable, lifecycle/update/startup/performance/stability report digests,
GitHub run identity, and exact attestation subjects. Missing, extra, stale, or
cross-candidate evidence fails closed. Target collection derives signature and
notarization fields from `target-verification.json`; workflow-authored JSON may
not declare those fields directly.

The validated target record is the only source for its shasum-compatible
attestation list. `trusted-evidence.mjs write-checksums` writes one sorted
`sha256 *logical-name` entry per distributable artifact, artifact manifest, and
target verification record. The protected job supplies this file through
`actions/attest` `subject-checksums` and attests the canonical target record in
a separate action. Aggregate evidence follows the same pattern for all three
target records. This preserves the logical subject names while preventing a
workflow-authored digest claim.

For candidate preparation and publication boundaries, use the [release
candidate runbook](release-candidate.md).
