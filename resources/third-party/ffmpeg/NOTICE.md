# FFmpeg Runtime Notices

onePix distributes unmodified, separately executed FFmpeg 8.0.1 and ffprobe
binaries from the reviewed providers identified in `SOURCE.md`.

The FFmpeg programs are effectively licensed under GPL-3.0-or-later because the
reviewed configurations enable GPL components including libx264. The exact GNU
GPL version 3 text is included as `GPL-3.0.txt`.

Every statically linked third-party component is identified in
`source-manifest.json`, including component version, license, immutable
corresponding-source URL, source SHA-256, and build-control reference. The
provider-specific configuration, release record, inventory partitions, and
evidence digests are preserved under `build/`. This includes the Intel oneVPL
dispatcher embedded in the static Windows executables.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.
onePix is not affiliated with or endorsed by the FFmpeg project, Martin Riedl,
or Gyan Doshi.
