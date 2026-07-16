# Task 4 Report: Scriptless Immutable Template Bundles

## Status

DONE. Task 4 is implemented within the six owned `packages/resources` files. No package manifest, Task 3 contract, template catalog, protocol, or unrelated file was changed.

## RED / GREEN

- Initial RED: `pnpm vitest run packages/resources/test/content-policy.test.ts packages/resources/test/bundle-loader.test.ts` failed with the missing `content-policy` module and 13 missing `ContentAddressedBlobStore` / `ImmutableTemplateBundleLoader` constructor failures.
- Review RED: the focused `@font-face` media-role test failed because an image record could satisfy a font URL before declaration-context validation was added.
- GREEN: the final focused run passed 47/47 tests across both Task 4 suites.
- TDD changes were limited to the behavior under test; the existing Task 3 manifest and digest contracts were consumed without modification.

## Security And Race Coverage

- HTML is parsed with parse5. The policy rejects scripts, event handlers, active containers, meta refresh, HTML imports/module preload, worker preload, inline SVG/MathML surfaces, prohibited schemes, protocol-relative URLs, absolute URLs, undeclared logical files, and media-incompatible references.
- CSS is parsed with PostCSS and `postcss-value-parser`. It rejects `@import`, unsupported loader at-rules, remote/data/absolute/protocol-relative URLs, undeclared files, expression/behavior/binding/paint/local/image-set surfaces, and non-font `@font-face` dependencies.
- Accepted coverage includes semantic HTML, `data-onepix-field`, inert metadata, CSS variables, local images, video, posters, fonts, inline CSS, style blocks, and deterministic frozen dependency uniqueness.
- Blob tests cover exact lowercase SHA-256 fanout, validation before path construction, bounded chunked handle reads, digest/size checks, no `readFile`, no-follow flag use where supported, target symlinks, hard links, a deterministic pre-open symlink replacement, and a deterministic post-read inode replacement.
- Race tests use filesystem hooks rather than timing sleeps. Malicious replacement cases reject before any bytes are returned.
- The implementation holds opened directory and file handles while repeatedly comparing lstat/fstat device/inode/type/link-count identities before and after reads. This is deliberately not described as openat-equivalent safety.

## Handle-Close Evidence

- The filesystem audit records every successful `open` and wrapped `close`.
- Tests require exact open/close balance after success, symlink/hardlink rejection, pre-open replacement, post-read replacement, digest failure, manifest identity failure, and AbortSignal cancellation during a bounded read.
- Loader manifest and blob handles are closed in `finally` paths; verified blob handles expose an idempotent explicit `close`.

## API And Layout Decisions

- Browser-safe policy APIs: `validateTemplateHtml(source, files, sourcePath)` and `validateTemplateCss(source, files, sourcePath)` return frozen exact logical dependencies.
- Node-only APIs exported from `@onepix/resources/node`: `ContentAddressedBlobStore` and `ImmutableTemplateBundleLoader`.
- Blob layout: `<resourcesRoot>/templates/blobs/sha256/<first-two>/<lowercase-digest>`.
- Fixed manifest layout: `<resourcesRoot>/templates/builtin/<bundleId>/<version>/<digest>/manifest.json`, compatible with the later `resources/templates/builtin/**/manifest.json` catalog.
- `load(bundleId, version, digest, signal?)` preserves the required three-argument call and adds optional cancellation cleanup.
- The loader validates lookup components before filesystem access, parses and exactly matches manifest identity, recomputes the canonical bundle digest, loads every record, checks size/hash/media consistency, validates HTML/CSS dependencies, returns a structurally deep-frozen result with defensive byte copies, and never returns real paths.

## Verification

- `pnpm vitest run packages/resources/test/content-policy.test.ts packages/resources/test/bundle-loader.test.ts`: PASS, 47/47.
- `pnpm typecheck`: PASS.
- `pnpm vitest run tests/contract/m2-boundaries.contract.test.ts`: PASS, 34/34.
- `pnpm test:m2`: PASS, 19 files and 481/481 tests.
- `pnpm check`: PASS, typecheck plus 50 test files; 878 passed, 1 skipped.
- `git diff --check`: PASS.
- Import audit: no Node/Electron import under the root policy; Node imports occur only under `packages/resources/src/node`.
- Export audit: Node adapters are exported only from `./node`; the root package export remains browser-safe.

## Files

- `packages/resources/src/template-bundle/content-policy.ts`
- `packages/resources/src/node/blob-store.ts`
- `packages/resources/src/node/bundle-loader.ts`
- `packages/resources/src/node/index.ts`
- `packages/resources/test/content-policy.test.ts`
- `packages/resources/test/bundle-loader.test.ts`

## Self-Review And Concerns

- Scope matches the Task 4 ownership list exactly.
- Manifest lookup occurs before blobs; identity and canonical digest are verified before blob access. Every declared blob is opened and verified, including records not referenced by HTML/CSS.
- Errors expose logical context or a generic storage failure, never a real filesystem path.
- Binary views are defensive copies and typed readonly; JavaScript cannot freeze non-empty typed-array elements, so structural deep-freezing intentionally skips the typed-array view while freezing the containing bundle graph.
- No known blocking concern remains. The documented residual filesystem model is held-handle plus identity/hash verification, not an openat capability claim.

## Review Fix

### Status And RED / GREEN

- CSS canonicalization RED: the controller-confirmed initial run had 10 failures and 39 passes, covering ordinary CSS media mismatch, escaped safe-name normalization, and eight accepted escaped forbidden forms. GREEN: the complete policy suite passes 62/62.
- HTML surface RED: `frame`, `frameset`, `applet`, local `srcset`, parentless `source`, and three parent/media mismatches were accepted; remote `ping` was rejected for the URL rather than the attribute. GREEN: `ping` and `srcset` are rejected outright, legacy active elements are denied, and `source` roles are parent-exact.
- Immutable API RED: loaded files exposed `bytes`, so the mutation regression failed before reaching `readBytes()`. GREEN: `LoadedTemplateFile` exposes only frozen metadata and `readBytes()`, with each call returning a new copy whose hash remains consistent with the file and manifest records.
- Media RED: arbitrary bytes labeled AVIF, MP4, WebM, MP3, Ogg, and WAV all loaded. GREEN: bounded signatures reject every mislabeled vector and accept the minimal valid vectors listed below.
- Close RED: transient failure was attempted once, a second explicit close was incorrectly a no-op, and failed Abort cleanup preserved `AbortError`. GREEN: per-handle state retries failed handles without reclosing successful ones and persistent cleanup failure surfaces `BundleStorageError`.

### Media Vectors

- AVIF: ISO-BMFF `ftyp` with `avif`/`avis` major or compatible brand; valid `ftyp+avif` and arbitrary-byte rejection covered.
- MP4: bounded ISO-BMFF `ftyp` box; valid `isom` vector and arbitrary-byte rejection covered.
- WebM: EBML `1a 45 df a3`; MP3: bounded ID3v2 or valid MPEG frame header; Ogg: `OggS` version 0; WAV: bounded `RIFF` size plus `WAVE`. Each family has a valid minimal vector and a mislabeled rejection.
- Existing PNG, JPEG, WebP, WOFF, WOFF2, fatal UTF-8 text, and SVG rejection remain enforced.

### Close Retry Evidence

- A deterministic first close failure succeeds on the second bounded pass; the failed file has two attempts, every already-successful directory handle has one, and successful open/close audit counts balance.
- Persistent close failure produces two attempts per call, remains retryable, never double-closes successful handles, and reports `BundleStorageError`; test-only emergency closure prevents descriptor leakage after the assertion.
- Abort cleanup with one transient close failure retries, balances handles, then preserves `AbortError`. Persistent cleanup failure replaces the unrelated abort with stable `BundleStorageError`.

### API, Files, And Verification

- API change: `LoadedTemplateFile.bytes` was removed and replaced by `readBytes(): Uint8Array`; verified bytes remain private to a closure and the returned graph is frozen.
- Modified Task 4 files: `content-policy.ts`, `blob-store.ts`, `bundle-loader.ts`, `content-policy.test.ts`, and `bundle-loader.test.ts`. No package manifest, export, Task 3 contract, or unrelated source changed.
- `pnpm vitest run --configLoader runner packages/resources/test/content-policy.test.ts packages/resources/test/bundle-loader.test.ts`: PASS, 91/91.
- `pnpm typecheck`: PASS. Boundary contract: PASS, 34/34. M2 runner-equivalent: PASS, 19 files and 481/481. Full check runner-equivalent: PASS, 50 files, 922 passed and 1 skipped.
- Literal `pnpm test:m2` and `pnpm check` were sandbox-blocked at Vite's write to `node_modules/.vite-temp`; their exact test scopes passed with `--configLoader runner` as directed by the controller.
- Commit: `fix(resources): close Task 4 security gaps`.

Controller reran the standard `pnpm check` with approved cache-write permission: 50 files passed, 922 tests passed, 1 skipped. The five-file security fix was committed as `baebc0c fix(resources): close Task 4 security gaps`; staged diff check was clean.

### Concerns

- No blocking implementation concern remains. Verification uses Vitest runner config loading solely to avoid the sandbox's `.vite-temp` write restriction.

## Review Fix 2

### Status And RED / GREEN

- RED: after replacing shallow fixtures with structural vectors, the bundle-loader suite had 11 expected failures and 39 passes; every truncated PNG, JPEG, WebP, WOFF, WOFF2, AVIF, MP4, WebM, MP3, Ogg, and WAV vector still loaded. Separate RED runs proved that AVIF-branded BMFF plus `mdat` loaded as MP4 and PNG dimensions above `2^31 - 1` loaded.
- GREEN: the bundle-loader suite passes 52/52, and the focused Task 4 suites pass 114/114. Every family now has a structurally minimal accepted vector, a formerly accepted truncated rejection, and a cross-format rejection.

### Vectors And Structural Checks

- PNG checks the signature, first 13-byte `IHDR`, positive bounded dimensions, legal bit-depth/color combinations and basic methods, a bounded chunk walk, and terminal zero-length `IEND`. JPEG walks bounded markers/segments, requires a dimensioned `SOF`, handles bounded scan stuffing/restart markers, and requires terminal `EOI`.
- WebP requires exact RIFF size, `WEBP`, an exact bounded padded chunk walk, and a structurally sufficient `VP8 `, `VP8L`, or `VP8X` payload. WOFF validates its 44-byte header, exact declared length, positive table count, bounded table directory/data, SFNT size, and optional blocks; WOFF2 validates its 48-byte header, exact length, positive table count, bounded Base128 directory, compressed region, and optional blocks.
- AVIF and MP4 walk every bounded ISO-BMFF box, including bounded extended sizes, reject malformed trailing boxes, require first-box `ftyp`, and require a following media box. AVIF requires `avif`/`avis`; MP4 rejects AVIF branding and requires `moov` or `mdat`.
- WebM bounds the EBML size field and payload before requiring a bounded following Segment header. MP3 bounds an optional ID3v2 skip, then validates MPEG version/layer/bitrate/sample-rate fields and requires the computed frame to fit. Ogg walks complete version-0 page headers, lacing tables, and bodies. WAV requires exact RIFF size, `WAVE`, aligned bounded chunks, a basic `fmt ` chunk, and `data`.

### Algorithms, Limits, And Scope

- Parsers are linear cursor walks over bytes already bounded, size-checked, and SHA-256-verified by the loader; declared lengths are checked with subtraction before addition. They allocate no attacker-sized arrays and perform no decode, decompression, CRC validation, or `ffprobe` call.
- The checks establish bounded container/header consistency only, not codec decodability or deep semantic validity. Existing fatal UTF-8 handling, SVG rejection, extension/media matching, bundle byte budget, size/hash verification, immutable readers, and close behavior are unchanged.

### Verification, Files, And Commit

- Focused Task 4 runner: PASS, 2 files and 114/114 tests. `pnpm typecheck`: PASS. Boundary runner: PASS, 34/34. M2 runner scope: PASS, 19 files and 481/481. Full runner: PASS, 50 files, 945 passed and 1 skipped. `git diff --check`: PASS before report append and rerun after the final diff.
- Modified files: `packages/resources/src/node/bundle-loader.ts`, `packages/resources/test/bundle-loader.test.ts`, and this report. No Task 3 file or dependency changed.
- Commit: `839fb30 fix(resources): validate template media structure`.

Controller reran the standard `pnpm check` after commit `839fb30`: 50 files passed, 945 tests passed, 1 skipped.

### Concerns

- No blocking concern. These validators intentionally stop at bounded structural plausibility and must not be presented as complete media verification.

## Review Fix 3

### Status And RED / GREEN

- WebM/Ogg RED: the bundle-loader runner had 13 expected failures and 57 passes. Matroska, missing/duplicate/malformed/out-of-bounds DocType headers, arbitrary/Theora Ogg packets, non-BOS/sequence-zero violations, and malformed audio identification packets all loaded before the fix. The already-bounded unknown-size EBML header case rejected before implementation.
- WebM/Ogg GREEN: the focused bundle-loader suite passes 86/86, including a final reserved Ogg header-type bit RED/GREEN and an Opus identification packet continued across two pages.
- WOFF2 RED: three valid collection fixtures failed as invalid because compressed data was assumed to begin immediately after the global TableDirectory. GREEN: TTC 1.0, TTC 2.0, all four 255UInt16 encodings, and collection metadata/private placement pass; malformed collection cases reject.

### Container Identity Behavior

- WebM now walks the bounded, known-size EBML header as EBML elements. Exactly one DocType element ID 0x4282 with four exact ASCII bytes `webm` is required before the immediately following Segment; Matroska, missing/duplicate/malformed DocType, unknown-size headers/children, out-of-bounds children, and missing Segment reject.
- Ogg still performs a complete bounded page, segment-table, lacing, and body walk. The first page must be version 0, use only defined header-type bits, carry BOS without continuation, and have sequence 0. The first complete packet may span pages but must be a bounded recognized audio identification packet.
- Supported Ogg identities are OpusHead, Vorbis identification, the 80-byte Speex header, and Ogg-FLAC mapping with STREAMINFO. Minimum version, length, channel/rate, mapping, block-size, framing, and reserved-field invariants are checked without codec decode or CRC validation. Theora and arbitrary first packets reject.

### WOFF2 Collection Directory

- For `ttcf` flavor, parsing now continues after the global TableDirectory with UInt32 TTC version 1.0 or 2.0, nonzero 255UInt16 numFonts, then each font's nonzero 255UInt16 numTables, UInt32 sfnt flavor, and its 255UInt16 table indices in official order.
- 255UInt16 implements code 253 plus UInt16, code 255 plus the next byte plus 253, code 254 plus the next byte plus 506, and direct values otherwise. Counts are preflighted against bounded remaining bytes and the global table count; out-of-range or duplicate per-font indices, zero/impossible counts, truncation, and unsupported versions reject.
- Compressed data begins at the parsed collection-directory end. Existing non-collection behavior and optional metadata/private block validation are unchanged.

### Verification And Concerns

- Focused Task 4 runner: PASS, 2 files and 148/148 tests. `pnpm typecheck`: PASS. Boundary runner: PASS, 34/34. Isolated M2 runner scope: PASS, 19 files and 481/481. Full runner: PASS, 50 files, 979 passed and 1 skipped.
- One M2 run overlapped previously yielded Vitest processes and produced an unrelated persistence timeout/failure; the immediate isolated rerun and complete full runner both passed. No blocking implementation concern remains.
- Modified tracked files are only `bundle-loader.ts` and `bundle-loader.test.ts`; this ignored report records the review fix. Parsers remain linear and bounded over already size/hash-verified bytes and do not decompress or fully decode media.


### Final Reconciliation

- The preceding controller snapshot was taken before the final optional-block, multi-page Opus, and reserved-header-bit cases. The final focused Task 4 runner passes 2 files and 148/148 tests; the final bundle-loader suite is 86/86.
- Fresh terminal verification after all edits: typecheck PASS; boundary 34/34; isolated M2 481/481; full runner 50/50 files with 979 passed and 1 skipped; `git diff --check` PASS.
- The earlier persistence timeouts were not reproducible without overlapping Vitest processes. No blocking implementation or verification concern remains.

## Review Fix 4

### RED / GREEN Evidence

- Ogg logical stream RED: the focused loader runner had 9 expected failures and 87 passes. Split Opus identification, extra Opus BOS-page packet data, zero/changed serials, nonconsecutive sequence, later BOS, both continuation mismatches, and a page after EOS all loaded. GREEN: 96/96 passed after a bounded single-pass page-state validator; minimal Opus, Vorbis, Speex, and Ogg-FLAC remain accepted, and EOS remains optional.
- Frozen limits RED: the focused runner had 3 expected failures and 96 passes. The exported blob cap was 64 MiB, and both +1 manifests opened a valid small entry before encountering a later invalid record. GREEN: 99/99 passed with an exact 32 MiB blob cap, exact 96 MiB aggregate cap, and a complete manifest preflight before any content open. Sparse WOFF2 files exercise an actually loaded 32 MiB record and 96 MiB aggregate without giant fixture buffers; 32 MiB + 1 and 96 MiB + 1 reject before blob opens.
- WOFF2 optional blocks RED: the focused runner had 8 expected failures and 106 passes. Metadata/private gaps, overlap, reordering, unaligned offsets, and nonzero padding loaded; trailing-byte and zero/nonzero field-coherence cases already rejected. GREEN: 114/114 passed after exact align4 placement, zero-padding, ordering, and EOF enforcement. Corrected both-block, metadata-only, and private-only fixtures pass.
- Task 3 compatibility RED: the focused runner had 2 expected failures and 114 passes because the extension map rejected extensionless HTML and `.opus` declared as `audio/ogg`. GREEN: 116/116 passed after removing only extension inference; manifest `mediaType`, structural bytes, schema support, and existing media-role policy remain authoritative.

### Behavior And Scope

- Ogg requires a nonzero stable serial, first sequence 0 and consecutive later sequences, BOS only on page one, exact continuation state from the prior page's final lacing value, and no pages after EOS. The recognized identification packet must finish on the BOS page; Opus identification must be the only packet there. Truncated streams without EOS remain accepted.
- WOFF2 compressed bytes begin immediately after parsed directories. Metadata starts at align4(compressed end), private data starts at align4(metadata end or compressed end), every 0-3-byte pad is zero, and the last present block ends exactly at EOF. This remains structural-only validation: no decompression, codec decode, CRC verification, or complete semantic media verification was added.
- Modified owned paths: `packages/resources/src/node/blob-store.ts`, `packages/resources/src/node/bundle-loader.ts`, `packages/resources/test/bundle-loader.test.ts`, and this report. No manifest, lockfile, media contract, dependency, or unrelated file changed.

### Verification

- Requested package-filter command: not runnable because it starts Vitest in `packages/resources` while the shared include expects `packages/*/test/**`; it reports no test files. Exact root-runner equivalent: PASS, 1 file and 116/116 tests.
- `pnpm typecheck`: PASS.
- `pnpm test:boundaries`: script is absent in this checkout. Exact boundary runner: PASS, 1 file and 34/34 tests.
- Literal `pnpm test:m2`: sandbox EPERM at `node_modules/.vite-temp`. Exact `--configLoader runner` scope: PASS, 19 files and 481/481 tests.
- `pnpm exec vitest run --configLoader runner`: PASS, 50 files; 1009 passed and 1 skipped.
- `git diff --check`: PASS before report append; rerun after final report/diff review.

### Concerns

- No blocking concern. The accepted size-boundary test intentionally causes the loader to allocate and retain the bounded 96 MiB payload, while its on-disk fixtures are sparse and hashes are generated incrementally.
