# FFmpeg 8.0.1 Source and Build Evidence

onePix packages separately executed FFmpeg and ffprobe programs. It does not
link FFmpeg libraries into the Apache-2.0 application.

## Upstream Release

- Source: https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz
- Source SHA-256: `05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41`
- Signature: https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz.asc
- Signature SHA-256: `54ab4020bb4eb280444da74d7aabc282acf6e8500cf6feaefd9821373fa9e72c`

The complete corresponding-source inventory for linked third-party components
is recorded in `source-manifest.json`. Each entry pins the component version,
license, immutable source archive, source SHA-256, and build-control evidence.

## macOS Build Evidence

The macOS binaries are from Martin Riedl's FFmpeg build service. The reviewed
build scripts are pinned to:

- Repository: https://git.martin-riedl.de/ffmpeg/build-script
- Commit: `405af6cf55738b46e02139883d04830f8dd3132b`
- Git tree: `65bb3efddd96d289dfb2f0870cd511e2522eee95`
- Canonical archive SHA-256: `cef98ded7e58f7d5edbbe4aebdd7f2ba9a03cca6faad0cb41004884ce46a2aee`

A fresh archive generated from that verified commit and tree during this
recovery hashed to
`fc5f36cfa580c14f5e799b1e7bb68c5a6f06896b5653c840365f481ca7eb1423`.
That observation is retained as audit evidence and does not replace the
approved canonical archive pin above.

`build/macos-405af6c.json` records the exact configuration recovered from the
fixed provider executables and the statically linked component inventory
derived from that pinned build tree.

## Windows Build Evidence

The Windows binaries are the Gyan FFmpeg 8.0.1 essentials build:

- Binary archive: https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip
- Binary archive SHA-256: `e2aaeaa0fdbc397d4794828086424d4aaa2102cef1fb6874f6ffd29c0b88b673`

`build/windows-gyan-8.0.1.json` preserves the archive-supplied README and
configuration digests, executable-derived configuration, the complete external
library inventory, and explicit operating-system/hardware-interface exclusions.
Its content-addressed `providerBuildRecord` preserves the exact Gyan release and
asset identifiers. Gyan publishes no public provider orchestration scripts, so
this record must not be read as a claim that such scripts exist.

For each Windows source component, `source-manifest.json` identifies a concrete
build-control file inside the exact hashed upstream source archive and preserves
that file's SHA-256. These upstream files establish genuine component build
controls; they do not claim to reproduce Gyan's unpublished provider
orchestration. OpenJPEG 2.5.4 is included because both the archive README and
executable configuration name `libopenjpeg`, and the verified executable also
contains the OpenJPEG name and 2.5.4 version evidence. Intel oneVPL 2.15.0 at
commit `c45b5d786bf7cdabbe49ff1bab78693ad78feb78` is included because the
provider README reports `VPL 2.15`, the build is static with no shared
libraries, the PE import table contains no VPL or MFX DLL, and `ffmpeg.exe`
contains dispatcher evidence including `MFXCreateConfig`,
`MFXEnumImplementations`, and `ONEVPL_DISPATCHER_LOG`.

## Public Distribution Block

Public distribution of the `libx264` build is blocked until a qualified legal review
confirms the Apache-2.0 application plus separately executed GPL FFmpeg
package, source-offer process, and codec patent obligations for the intended
release. This includes any package made downloadable outside the local build
host, including a CI artifact. Until that gate is approved, CI may build and
verify a candidate locally but must not publish it as a generally accessible
artifact.

These controls preserve compliance evidence but are not legal advice. If legal
review rejects this distribution, encoder or build policy requires a new design
approval; the implementation must not silently substitute a codec.
