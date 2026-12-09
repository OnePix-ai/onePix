# Lifecycle And Rollback

The release lifecycle proves install, retained state, same-channel upgrade,
explicit rollback, uninstall retention, and cleanup against isolated roots.

## Local Current-Host Drill

Build the current-host unsigned package before running the drill:

```bash
pnpm package:current
pnpm release-hardening:lifecycle:current
```

The report is written to
`test-results/release-hardening/<candidate-sha>/local/lifecycle-current.json`. It must contain
the ordered phases `isolated-roots`, `bootstrap`, `install`, `retention`,
`upgrade`, `launch`, `rollback`, `uninstall-retains-data`, and `cleanup`.

Local packages report `current_unsigned_simulation`. A protected target job
must set both `ONEPIX_RELEASE_HARDENING_PACKAGE_ROOT` under `release/protected/` and
`RELEASE_PROTECTED=1`; only then may the report use
`protected_candidate_simulation`. Both modes remain `TRUSTED_DEFERRED` until
the target record and aggregate attestation pass. A trusted target collector
rejects an unsigned lifecycle report.

The bootstrap package is simulation-only. It must never be uploaded, attested,
published, or reused after a prior signed release exists for that channel.

## Install And Upgrade

- macOS lifecycle checks mount or expand the package into an isolated install
  root and detach every mounted image.
- Windows uses a silent per-user NSIS install into an isolated root.
- Launch only the manifest-bound package for the current target.
- Exercise same-channel upgrades in the lifecycle drill. An installed RC may
  also upgrade to a newer stable release.
- Before and after upgrade, verify settings, provider metadata, credential
  references, tasks, history, templates, and imported resource digests.
- A failed or interrupted install must leave no partial install root or running
  process.

## Rollback

Rollback is an explicit installer operation. The in-app updater offers only
newer eligible versions. Use the previously verified same-channel
artifact, verify its manifest and signature again, then install it through the
normal platform path. Confirm the retained profile remains readable and no
task, history, template, resource, or credential reference is duplicated.

If rollback fails, withdraw the broken update metadata, preserve the user
profile, collect only redacted evidence, and publish a new patch candidate.
Never mutate the old tag or replace an existing asset with different bytes.

## Uninstall Retention

`deleteAppDataOnUninstall` remains `false`. Uninstall removes application bytes
but retains the profile root and its settings, provider metadata, credential
references, tasks, history, templates, and imported resources. Product UI must
provide a separate explicit data-deletion operation before this policy changes.

## Cleanup

Every success and failure path must remove isolated install/session roots,
temporary bootstrap bytes, mounted DMGs, installer children, and helper
processes. The retained profile fixture is inspected before the isolated test
session is removed. Any surviving onePix, Electron, Utility, Render, FFmpeg,
Playwright, Vite, fixture-server, DMG, or installer process invalidates the
gate.

Channel movement and withdrawal procedures are in [update
channels](update-channels.md).
