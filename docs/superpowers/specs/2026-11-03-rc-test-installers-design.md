# RC test installers

The user requested remote synchronization and a new set of RC installers. Prepare `0.1.0-rc.3`, preserving the existing `rc.2` release and all user data.

The complete native package/runtime support currently covers macOS Intel, macOS Apple Silicon, and Windows x64. Linux has an AppImage configuration but lacks the media manifest and document/package verifier support. A scope question is pending; prepare the supported targets without claiming Linux functionality.

Use matching GitHub-hosted native runners and one immutable main commit. Each job installs pinned dependencies, builds and verifies the native helper and FFmpeg, builds the desktop/document runtime, packages unsigned installers, verifies the actual unpacked app and startup, and collects installer bytes with checksums and exact source/version metadata. Retain downloadable workflow artifacts. Do not publish a public release, enable automatic updates, use signing credentials, or invoke paid providers.

Approaches considered: local cross-compilation would not validate host-specific document bindings or native startup; the protected publication workflow requires signing/trusted-release inputs unrelated to this test build. An independent manual unsigned-test workflow reuses ordinary package policy and existing verifiers. This is an engineering choice within the authorized packaging task, not a change to protected release requirements.

Fail a target on native architecture, source/version, package content, startup, or checksum mismatch. Keep successful sibling artifacts and failed logs. Fix demonstrated build defects and rerun from a new committed main SHA; never relabel stale bytes as a new candidate. Test artifacts do not constitute trusted release evidence.
