# onePix M3 Media and Template Rendering Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the M3 deterministic media, Template Bundle, RenderWindow, speech, Tool, visual-regression, and three-target package gates defined in the approved M3 design without weakening M1 or M2.

**Architecture:** Keep typed contracts and pure planning in workspace packages, keep Electron-only rendering and protocols in Main, and keep filesystem, download, speech, FFmpeg, verification, and artifact ownership in Utility. Renderer and future Agents receive opaque refs and typed use cases only. Production templates are scriptless, content-addressed bundles; frozen Python templates remain a compatibility referee.

**Tech Stack:** Node.js 24, pnpm 11, TypeScript 7 strict mode, Zod 4, Vitest 4, Electron 43, Electron Vite 5, React 19, Playwright 1.61, FFmpeg/ffprobe 8.0.1, parse5 8, PostCSS 8, pngjs 7, ssim.js 3, and pure JavaScript provisioning utilities.

## Global Constraints

- Work only in `/Users/wangyl/Code/onePix`; treat `/Users/wangyl/Code/Pixelle-Video` and `reference/python` as read-only compatibility evidence.
- Do not add Python to the product, build, package, or runtime. The frozen Python suite remains an external regression gate only.
- Keep `pnpm-workspace.yaml` `allowBuilds` exactly `electron`, `electron-winstaller`, and `esbuild`.
- No production template JavaScript, inline event handler, remote URL, `eval`, worker, popup, form, or undeclared asset.
- No raw path, raw URL, shell string, or FFmpeg argv may cross Renderer, Agent, Tool, or Application boundaries.
- Do not add a RAG index or modify Memory/Retrieval in M3. Template `agentMetadata` is the only RAG-ready output; typed Tools are the only Agent execution surface.
- Main owns BrowserWindow, Session, custom protocols, capture, and Main-to-Utility render handoff. Utility owns validation, files, downloads, speech, FFmpeg, probes, checkpoints, and ArtifactStore commits.
- Electron 43 transfers `MessagePortMain` ownership but structured-clones `ArrayBuffer` payloads. Use a dedicated short-lived port and bounded `ArrayBuffer`; do not claim zero-copy semantics.
- Required CI is offline except for the explicit FFmpeg provisioning step. Edge TTS and ComfyUI live smoke remain opt-in.
- Public package publication stays disabled until the approved GPL/H.264/AAC legal gate is recorded. CI may upload text logs and test evidence, never the candidate package or bundled FFmpeg before that approval.
- Every task starts with a failing test, proves the intended failure, adds the smallest implementation, proves focused green, and commits only its scoped files.
- Before each commit run `git diff --check`; before M3 completion run every command in Task 20 from one candidate worktree.

---

## File Structure and Responsibilities

```text
packages/application/src/media-ports.ts
  Opaque ResourceRef, ArtifactRef, PreviewRef and Application use-case ports.

packages/resources/src/template-bundle/
  Manifest schemas, canonical digest, parameter validation, scriptless HTML/CSS policy.
packages/resources/src/legacy-template-import/
  Frozen comment-DSL projection and 31-record legacy mapping.
packages/resources/src/resource-policy/
  Logical path, digest, grant, and generic download policy values.
packages/resources/src/node/
  Explicit Node-only immutable bundle loader and content-addressed blob adapter.

packages/media/src/contracts/
  MediaJob, probe, diagnostic, policy, render handoff, and image-summary schemas.
packages/media/src/planning/
  Pure probe normalization, segment, concat, BGM, and download plans.
packages/media/src/node/
  Runtime resolver, process supervisor, download adapter, PNG validation, FFmpeg executor.

packages/model-ports/src/speech/
  SpeechSynthesisPort, adapter capability, deterministic fixture, Edge and ComfyUI contracts.

apps/desktop/src/main/render-window/
  Ephemeral sessions, grants, pool, host loading, readiness, capture, and cleanup.
apps/desktop/src/main/protocols/
  Render/template/resource/media protocol handlers and short-lived grant registry.
apps/desktop/src/render-window/
  Packaged trusted host only; applies validated data to scriptless bundle DOM.
apps/desktop/src/utility/media/
  Preview orchestration, workspace ownership, verified artifact promotion, media execution.
apps/desktop/src/utility/speech/
  Adapter wiring and capability configuration.

resources/template-sources/
  Reviewed production catalog, shared scriptless HTML/CSS source, generated image sources.
resources/templates/builtin/
  Committed immutable manifests for 31 bundles.
resources/templates/blobs/sha256/
  Deduplicated bytes addressed by SHA-256 and served as logical bundle files.
resources/fonts/
  Vendored WOFF2 files and OFL records.
resources/visual-baselines/{macos,windows}/
  Reviewed PNGs plus image summaries.
resources/runtime/ffmpeg/manifest.json
  Reviewed three-target runtime and provenance records.
resources/third-party/ffmpeg/
  GPL text, provider notices, source/build evidence, and source-access metadata.

scripts/provision-ffmpeg.mjs
  HTTPS download, digest verification, safe ZIP extraction, atomic cache install.
scripts/adopt-ffmpeg-runtime.mjs
  Audited one-time executable hashing and manifest generation from fixed sources.
scripts/verify-ffmpeg-runtime.mjs
  Version, digest, architecture, codec/filter, and packaged-location verification.
scripts/compile-templates.mjs
  Deterministic catalog-to-manifest/blob compilation and check-only mode.
scripts/update-visual-baselines.mjs
  Explicit OS-bound reviewed baseline update command.
scripts/m3-audit.mjs
  Definition-of-done evidence mapping and legal-release blocker report.
```

## Fixed Dependency and Supply Inputs

Use exact dependency versions; update the lockfile once in Task 1:

```json
{
  "parse5": "8.0.0",
  "pngjs": "7.0.0",
  "postcss": "8.5.6",
  "postcss-value-parser": "4.2.0",
  "ssim.js": "3.5.0",
  "@types/pngjs": "6.0.5",
  "extract-zip": "2.0.1",
  "@fontsource-variable/noto-sans": "5.2.8",
  "@fontsource-variable/noto-sans-sc": "5.2.8"
}
```

Pin these immutable FFmpeg inputs in `scripts/ffmpeg-sources.mjs`:

```js
export const ffmpegSources = Object.freeze({
  "darwin-x64": Object.freeze({
    archives: Object.freeze([
      Object.freeze({
        name: "ffmpeg.zip",
        sha256: "a6c41c69e829697e408308f1ecd6acdfd0d0a84973ff3a6bf782beba83885ed6",
        url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffmpeg.zip",
      }),
      Object.freeze({
        name: "ffprobe.zip",
        sha256: "a09b01e8f54ccdbeb661d48952f412edb858860b38ec7fd1c3901a645e3a3b04",
        url: "https://ffmpeg.martin-riedl.de/download/macos/amd64/1766437297_8.0.1/ffprobe.zip",
      }),
    ]),
    executables: Object.freeze({
      ffmpeg: "0d9a45766a11804a598731e95b9bf1bc4306850150073e394bb63be8bed50add",
      ffprobe: "a947a809f107721a61c643b24e5253e246f946057f4cde51fdbe48af232311d3",
    }),
  }),
  "darwin-arm64": Object.freeze({
    archives: Object.freeze([
      Object.freeze({
        name: "ffmpeg.zip",
        sha256: "c56f4e2b2ce26a61becf890d8da3415347a1d7d4418cb514915f21612358b790",
        url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffmpeg.zip",
      }),
      Object.freeze({
        name: "ffprobe.zip",
        sha256: "ad74fb26500f9a67864611856a655636d910b47a21c9ee2f2f7bc7cbaa45bbb2",
        url: "https://ffmpeg.martin-riedl.de/download/macos/arm64/1766430132_8.0.1/ffprobe.zip",
      }),
    ]),
    executables: Object.freeze({
      ffmpeg: "3b586ff896c0339e8fd574c143aaccac23c80789341e22d4202f8013a133d3a4",
      ffprobe: "67f9128cf2a8c1731a75f63fef1011aeb0222f2562b1402654bcbc6147d58063",
    }),
  }),
  "win32-x64": Object.freeze({
    archives: Object.freeze([
      Object.freeze({
        name: "ffmpeg-8.0.1-essentials_build.zip",
        sha256: "e2aaeaa0fdbc397d4794828086424d4aaa2102cef1fb6874f6ffd29c0b88b673",
        redirectOrigins: ["https://release-assets.githubusercontent.com"],
        url: "https://github.com/GyanD/codexffmpeg/releases/download/8.0.1/ffmpeg-8.0.1-essentials_build.zip",
      }),
    ]),
  }),
  source: Object.freeze({
    signatureSha256: "54ab4020bb4eb280444da74d7aabc282acf6e8500cf6feaefd9821373fa9e72c",
    sha256: "05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41",
    signatureUrl: "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz.asc",
    url: "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz",
  }),
  macBuild: Object.freeze({
    commit: "405af6cf55738b46e02139883d04830f8dd3132b",
    canonicalArchiveSha256: "cef98ded7e58f7d5edbbe4aebdd7f2ba9a03cca6faad0cb41004884ce46a2aee",
    tree: "65bb3efddd96d289dfb2f0870cd511e2522eee95",
    url: "https://git.martin-riedl.de/ffmpeg/build-script",
  }),
});
```

The Windows executable hashes and provider README/configuration digest are generated by the audited adoption command from the fixed archive, reviewed in the diff, and committed in Task 6. The adoption command must fail if the archive hash, version, GPL status, expected top-level directory, or exact `bin/ffmpeg.exe` and `bin/ffprobe.exe` inventory differs.

---

## Task 1: Scaffold M3 Packages, Dependencies, and Boundary Gates

**Files:**
- Modify: `package.json`
- Modify: `apps/desktop/package.json`
- Modify: `tests/contract/m2-boundaries.contract.test.ts`
- Create: `packages/media/package.json`
- Create: `packages/media/src/index.ts`
- Create: `packages/resources/package.json`
- Create: `packages/resources/src/index.ts`
- Create: `packages/model-ports/package.json`
- Create: `packages/model-ports/src/index.ts`
- Modify: `pnpm-lock.yaml`

**Interfaces:** `@onepix/media`, `@onepix/resources`, and `@onepix/model-ports` expose browser-safe root entries. Node adapters are exported only through `./node` subpaths added by their owning tasks.

- [ ] Extend the scanner with `sourcePath` and `excludedSourceDirectories` so browser-safe roots and explicit Node subpaths are checked separately. Add failing boundary cases and manifest expectations:

```ts
const boundaries: readonly PackageBoundary[] = [
  {
    allowedImports: new Set(["zod"]),
    forbidden: noForbiddenImports,
    path: "packages/domain",
  },
  {
    allowedImports: new Set(["@onepix/domain"]),
    forbidden: noForbiddenImports,
    path: "packages/application",
  },
  {
    excludedSourceDirectories: new Set(["node"]),
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/resources",
    sourcePath: "packages/resources/src",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework],
    path: "packages/resources",
    sourcePath: "packages/resources/src/node",
  },
  {
    excludedSourceDirectories: new Set(["node"]),
    forbidden: [electron, react, providerOrAgentFramework, fileSystemOrProcess],
    path: "packages/media",
    sourcePath: "packages/media/src",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework],
    path: "packages/media",
    sourcePath: "packages/media/src/node",
  },
  {
    forbidden: [electron, react, providerOrAgentFramework, persistence, fileSystemOrProcess],
    path: "packages/model-ports",
    sourcePath: "packages/model-ports/src",
  },
];
```

Pass `sourcePath ?? `${path}/src`` and `excludedSourceDirectories` into `sourceFiles`; apply manifest forbidden-dependency checks once per package while still proving every discovered third-party import is declared.

- [ ] Run `pnpm vitest run tests/contract/m2-boundaries.contract.test.ts`; expect failures for the three missing package manifests/directories.
- [ ] Add exact package manifests. `packages/resources/package.json` must be:

```json
{
  "name": "@onepix/resources",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts",
    "./node": "./src/node/index.ts"
  },
  "dependencies": {
    "@onepix/application": "workspace:*",
    "parse5": "8.0.0",
    "postcss": "8.5.6",
    "postcss-value-parser": "4.2.0",
    "zod": "4.4.3"
  }
}
```

`packages/media/package.json` must export `.` from `src/index.ts` and `./node` from `src/node/index.ts`, and declare `@onepix/application`, `@onepix/domain`, `pngjs`, and `zod`. `packages/model-ports/package.json` must declare `@onepix/application` and `zod`. Add all three workspace packages to root devDependencies and desktop dependencies.
- [ ] Add frozen empty root exports and Node entry directories so imports resolve:

```ts
export const mediaPackageVersion = 1 as const;
```

```ts
export const resourcesPackageVersion = 1 as const;
```

```ts
export const modelPortsPackageVersion = 1 as const;
```

- [ ] Run `pnpm add -Dw extract-zip@2.0.1 @types/pngjs@6.0.5 ssim.js@3.5.0 @fontsource-variable/noto-sans@5.2.8 @fontsource-variable/noto-sans-sc@5.2.8` and `pnpm install`; verify no new `allowBuilds` entry and no lifecycle script approval.
- [ ] Run `pnpm vitest run tests/contract/m2-boundaries.contract.test.ts && pnpm typecheck`; expect green.
- [ ] Commit: `git add package.json pnpm-lock.yaml apps/desktop/package.json packages/media packages/resources packages/model-ports tests/contract/m2-boundaries.contract.test.ts pnpm-workspace.yaml && git commit -m "build: scaffold M3 media boundaries"`.

## Task 2: Add Opaque Refs, Diagnostics, Render Contracts, and Hard Limits

**Files:**
- Create: `packages/application/src/media-ports.ts`
- Modify: `packages/application/src/index.ts`
- Create: `packages/application/test/media-ports.test.ts`
- Create: `packages/domain/src/media-ref.ts`
- Modify: `packages/domain/src/index.ts`
- Modify: `packages/domain/test/domain-schemas.test.ts`
- Create: `packages/media/src/contracts/diagnostic.ts`
- Create: `packages/media/src/contracts/image.ts`
- Create: `packages/media/src/contracts/render.ts`
- Create: `packages/media/src/contracts/policy.ts`
- Modify: `packages/media/src/index.ts`
- Create: `packages/media/test/contracts.test.ts`

**Interfaces:** `ResourceRef`, `ArtifactRef`, and `PreviewRef` are opaque IDs plus digest/ownership metadata; they never expose a path. `M3Diagnostic` carries stable internal detail. `RenderRequest` and `RenderResult` are versioned cross-process contracts.

- [ ] Write failing ref tests proving strict schemas reject paths, URLs, extra keys, cross-task ownership, and malformed SHA-256 values. Use this representative assertion:

```ts
expect(() => resourceRefSchema.parse({
  digest: "0".repeat(64),
  id: "res_01j00000000000000000000000",
  path: "/private/input.png",
  schema_version: 1,
  task_id: "task_01j00000000000000000000000",
})).toThrow();
```

- [ ] Run `pnpm vitest run packages/application/test/media-ports.test.ts packages/media/test/contracts.test.ts`; expect import failures.
- [ ] Implement strict ref schemas in `packages/domain/src/media-ref.ts` and re-export their inferred types. Keep `packages/application/src/media-ports.ts` Zod-free: it imports the ref types from Domain and defines only framework-neutral use-case interfaces.

```ts
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
export const resourceRefSchema = z.object({
  digest: sha256Schema,
  id: z.string().regex(/^res_[a-z0-9]{26}$/u),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();
export const artifactRefSchema = z.object({
  digest: sha256Schema,
  id: z.string().regex(/^art_[a-z0-9]{26}$/u),
  kind: z.enum(["audio", "image", "video"]),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();
export const previewRefSchema = z.object({
  digest: sha256Schema,
  expires_at: isoDateTimeSchema,
  id: z.string().regex(/^preview_[a-z0-9]{26}$/u),
  schema_version: z.literal(1),
  task_id: taskIdSchema,
}).strict();
```

Add `RenderUseCasePort`, `MediaUseCasePort`, and `SpeechUseCasePort` interfaces that accept typed values plus `AbortSignal` and return opaque refs. Do not add Zod or any third-party dependency to `@onepix/application`.
- [ ] Implement the stable diagnostic enum and policy constants:

```ts
export const m3DiagnosticCodeSchema = z.enum([
  "MEDIA_BINARY_MISSING", "MEDIA_BINARY_UNTRUSTED", "MEDIA_CODEC_UNAVAILABLE",
  "MEDIA_INPUT_INVALID", "MEDIA_PROCESS_FAILED", "MEDIA_TIMEOUT",
  "MEDIA_CANCELLED", "MEDIA_OUTPUT_INVALID", "RENDER_BUNDLE_INVALID",
  "RENDER_RESOURCE_DENIED", "RENDER_NAVIGATION_BLOCKED", "RENDER_TIMEOUT",
  "SPEECH_UNAVAILABLE", "DOWNLOAD_POLICY_DENIED", "DOWNLOAD_INTEGRITY_FAILED",
]);
export const m3Limits = Object.freeze({
  downloadBytes: 512 * 1024 * 1024,
  downloadRedirects: 4,
  ffmpegLogBytes: 256 * 1024,
  maxCanvasPixels: 1920 * 1920,
  maxPngBytes: 24 * 1024 * 1024,
  maxRenderConcurrency: 2,
  renderTimeoutMs: 15_000,
  speechCharacters: 20_000,
  templateAssetBytes: 32 * 1024 * 1024,
  templateBundleBytes: 96 * 1024 * 1024,
});
```

- [ ] Define `RenderRequest` with bundle identity, validated parameter JSON, resource grants, purpose, expected canvas, timeout, and byte budget; define `RenderResult` with `ArrayBuffer`, dimensions, alpha, SHA-256 summary, timing, and diagnostics. Reject caller budgets above `m3Limits`.
- [ ] Run the focused tests, then `pnpm typecheck`; expect green and no Node/Electron import from the new root exports.
- [ ] Commit: `git add packages/domain packages/application packages/media && git commit -m "feat: define M3 opaque media contracts"`.

## Task 3: Implement Template Bundle Schema and Canonical Digest

**Files:**
- Create: `packages/resources/src/resource-policy/path.ts`
- Create: `packages/resources/src/template-bundle/schema.ts`
- Create: `packages/resources/src/template-bundle/digest.ts`
- Create: `packages/resources/src/template-bundle/parameters.ts`
- Create: `packages/resources/src/template-bundle/index.ts`
- Modify: `packages/resources/src/index.ts`
- Create: `packages/resources/test/template-bundle.test.ts`
- Create: `packages/resources/test/fixtures/minimal-bundle.ts`

**Interfaces:** `TemplateBundleManifestV1`, `TemplateFileRecord`, `TemplateParameterSchema`, `parseTemplateManifest`, `computeTemplateBundleDigest`, and `validateTemplateParameters`.

- [ ] Add failing tests for strict manifest fields, semantic version, normalized paths, duplicate case-folded paths, exhaustive records, asset/font references, canvas/DPR, supported JSON Schema subset, defaults, and domain-separated digest framing.
- [ ] Include this fixed digest vector in the test so implementations cannot switch canonicalization silently:

```ts
const manifest = minimalBundleManifest({ digest: "0".repeat(64) });
const digest = await computeTemplateBundleDigest({
  ...manifest,
  digest: undefined,
});
expect(digest).toMatch(/^[a-f0-9]{64}$/u);
await expect(computeTemplateBundleDigest({ ...manifest, files: [...manifest.files].reverse(), digest: undefined })).resolves.toBe(digest);
```

- [ ] Run `pnpm vitest run packages/resources/test/template-bundle.test.ts`; expect missing-module failures.
- [ ] Implement a branded logical path parser that rejects absolute paths, backslashes, dot segments, percent-encoded separators, NUL, empty segments, non-NFC text, and case-fold duplicates.
- [ ] Implement the strict Zod schema with exact fields from design section 8.1. Use `schemaVersion: z.literal(1)`, `canvas.dpr: z.literal(1)`, categories `static|image|video`, and only `string|number|integer|boolean` parameter schemas with enum/min/max/default where type-compatible.
- [ ] Implement canonical JSON with sorted object keys, preserved array order, finite numbers only, and UTF-8 output. Implement framing exactly:

```ts
const chunks = [
  utf8("onepix-template-bundle-v1"),
  Uint8Array.of(0),
  utf8(canonicalJson(withoutDigest(manifest))),
];
for (const file of [...manifest.files].sort(compareUtf8Path)) {
  chunks.push(Uint8Array.of(0), utf8(file.path), Uint8Array.of(0), utf8(file.sha256.toLowerCase()));
}
const bytes = concatBytes(chunks);
const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
return bytesToHex(new Uint8Array(digest));
```

Keep this function async and browser-safe; Node hashing of actual blob bytes stays under the explicit `./node` entry.

- [ ] Validate defaults when the manifest is parsed and validate runtime values without coercion, unknown keys, getters, prototypes, or mutation.
- [ ] Run focused tests, `pnpm typecheck`, and boundary tests; expect green.
- [ ] Commit: `git add packages/resources && git commit -m "feat: validate Template Bundle manifests"`.

## Task 4: Enforce Scriptless HTML/CSS and Load Immutable Bundles

**Files:**
- Create: `packages/resources/src/template-bundle/content-policy.ts`
- Create: `packages/resources/src/node/blob-store.ts`
- Create: `packages/resources/src/node/bundle-loader.ts`
- Create: `packages/resources/src/node/index.ts`
- Create: `packages/resources/test/content-policy.test.ts`
- Create: `packages/resources/test/bundle-loader.test.ts`

**Interfaces:** `validateTemplateHtml`, `validateTemplateCss`, `ContentAddressedBlobStore`, and `ImmutableTemplateBundleLoader.load(bundleId, version, digest)`.

- [ ] Add failing table tests rejecting `<script>`, event attributes, `javascript:`, `http:`, `https:`, `file:`, iframe/object/embed/form/base/meta-refresh, workers/imports, CSS `url()` not mapped to a logical file, `@import`, and undeclared files. Add accepted fixtures for semantic HTML, CSS variables, local fonts, local image/video assets, and `data-onepix-field` bindings.
- [ ] Run `pnpm vitest run packages/resources/test/content-policy.test.ts packages/resources/test/bundle-loader.test.ts`; expect failures.
- [ ] Parse HTML with parse5, walk every node/attribute, and return a frozen list of logical dependencies. Parse CSS with PostCSS and `postcss-value-parser`; allow only relative logical URLs present in `files`. Do not use regular expressions as the primary parser.
- [ ] Implement `ContentAddressedBlobStore` with `openVerified(sha256, expectedSize)`, no-follow file opens, regular-file checks before and after read, bounded bytes, and digest verification. Resolve only `resources/templates/blobs/sha256/<first-two>/<digest>`.
- [ ] Implement loader order: parse manifest, recompute digest, verify exhaustive logical file records, open each referenced blob, validate sizes/digests/media types, validate HTML/CSS policy, freeze returned bundle, close every handle on success/failure/cancellation.
- [ ] Add race/symlink tests following `packages/persistence/test/resource-resolver.test.ts` and `apps/desktop/test/protocols.test.ts` patterns.
- [ ] Run focused tests, `pnpm typecheck`, and `pnpm test:m2`; expect green.
- [ ] Commit: `git add packages/resources && git commit -m "feat: load immutable scriptless template bundles"`.

## Task 5: Port the Frozen Legacy Template Importer

**Files:**
- Create: `packages/resources/src/legacy-template-import/comment-dsl.ts`
- Create: `packages/resources/src/legacy-template-import/importer.ts`
- Create: `packages/resources/src/legacy-template-import/inventory.ts`
- Create: `packages/resources/src/legacy-template-import/index.ts`
- Modify: `packages/resources/src/index.ts`
- Create: `packages/resources/test/legacy-template-import.test.ts`
- Create: `tests/contract/m3-legacy-template.contract.test.ts`

**Interfaces:** `importLegacyTemplate`, `legacyTemplateInventory`, `legacyTemplateMapping`, and `projectLegacyManifest`.

- [ ] Add failing tests by reading only `reference/python/tests/fixtures/templates/expected-inventory.json` and the 31 frozen HTML files. Assert exact inventory, SHA-256, three canvases, category rules, hidden `asset_default`, `default.html -> image_default`, parameter types/defaults/preset exclusion, media meta, and characterized square fallback.
- [ ] Add the exact stable ID rule to the test:

```ts
expect(legacyTemplateMapping("templates/1080x1920/image_default.html")).toEqual({
  bundleId: "onepix.1080x1920.image-default",
  category: "image",
  hidden: false,
});
```

- [ ] Run `pnpm vitest run packages/resources/test/legacy-template-import.test.ts tests/contract/m3-legacy-template.contract.test.ts`; expect missing exports.
- [ ] Parse the frozen comment DSL with a line tokenizer that recognizes only the characterized text, number, color, and boolean declarations. Unknown directives are diagnostics, not executable content.
- [ ] Implement all 31 mappings from the expected inventory and derive category only inside the compatibility importer. Unknown legacy prefixes map to `image`; production runtime never guesses from filenames.
- [ ] Project an in-memory manifest with `legacySource` metadata, logical file records, media dimensions, and parameters. Do not copy frozen HTML into `resources/` or package output.
- [ ] Run focused tests, all 182 Python tests, and Ruff:

```bash
uv run --project ../Pixelle-Video pytest -c reference/python/pytest.ini reference/python/tests/characterization -q
uv run --project ../Pixelle-Video ruff check reference/python/tests reference/python/scripts/characterization
```

Expect `182 passed` and Ruff success.
- [ ] Commit: `git add packages/resources tests/contract/m3-legacy-template.contract.test.ts && git commit -m "feat: preserve frozen template compatibility"`.

## Task 6: Adopt and Provision the Audited FFmpeg 8.0.1 Runtime

**Files:**
- Create: `scripts/ffmpeg-sources.mjs`
- Create: `scripts/adopt-ffmpeg-runtime.mjs`
- Create: `scripts/provision-ffmpeg.mjs`
- Create: `resources/runtime/ffmpeg/manifest.json`
- Create: `resources/third-party/ffmpeg/GPL-3.0.txt`
- Create: `resources/third-party/ffmpeg/NOTICE.md`
- Create: `resources/third-party/ffmpeg/SOURCE.md`
- Create: `resources/third-party/ffmpeg/source-manifest.json`
- Create: `resources/third-party/ffmpeg/build/macos-405af6c.json`
- Create: `resources/third-party/ffmpeg/build/windows-gyan-8.0.1.json`
- Create: `tests/contract/ffmpeg-supply-chain.test.ts`
- Modify: `.gitignore`
- Modify: `package.json`

**Interfaces:** `ffmpegRuntimeManifestSchema`, `adoptRuntime`, and `provisionRuntime(target)`; cache layout `.cache/ffmpeg/<target>/{ffmpeg,ffprobe,manifest.json}`.

- [ ] Write failing tests that validate the three fixed targets, source/signature/build evidence, archive and executable SHA-256, exact 8.0.1, GPL status, required capabilities, no mutable URL, no nonfree configuration, no extra installed executable, and unchanged `allowBuilds`. Require every statically linked third-party component named by provider version/configuration evidence to have version, license, immutable source URL, source SHA-256, and build-script reference in `source-manifest.json`.
- [ ] Add malicious ZIP fixtures for absolute entries, traversal, backslashes, symlinks, duplicate normalized names, oversized entries, and unexpected executable candidates.
- [ ] Run `pnpm vitest run tests/contract/ffmpeg-supply-chain.test.ts`; expect missing manifest/scripts.
- [ ] Add the exact `ffmpegSources` object from this plan. Implement adoption as an explicit command requiring `ONEPIX_ADOPT_FFMPEG=1`; it downloads to a temporary directory, verifies fixed archive hashes, safely extracts only regular files, runs `-version`, collects configuration/README, hashes executables, and atomically writes a sorted proposed manifest.
- [ ] Run `ONEPIX_ADOPT_FFMPEG=1 node scripts/adopt-ffmpeg-runtime.mjs --target win32-x64`; review the generated Windows executable hashes, README/configuration digest, GPL status, and source/build references. Then run adoption for both macOS targets and verify generated hashes equal the fixed values in this plan.
- [ ] Implement normal provisioning as read-only with respect to reviewed source: verify the committed manifest first, stream with a 512 MiB bound, verify before extraction, install exact files to a temporary cache directory, chmod `0o755` on macOS, rehash, then atomically rename. It must never modify the manifest.
- [ ] Copy the official GPLv3 text and write `SOURCE.md` with the FFmpeg 8.0.1 source URL/SHA/signature, mac build commit/tree/archive SHA, Gyan source/build evidence, and the blocked public-distribution legal decision. Generate and review `source-manifest.json` from Martin's pinned build tree plus provider `versions.txt` and from Gyan's archive README/configuration; adoption must fail closed when a linked component lacks corresponding-source metadata.
- [ ] Add scripts:

```json
{
  "ffmpeg:adopt": "node scripts/adopt-ffmpeg-runtime.mjs",
  "ffmpeg:provision": "node scripts/provision-ffmpeg.mjs",
  "ffmpeg:verify": "node scripts/verify-ffmpeg-runtime.mjs"
}
```

- [ ] Run supply-chain tests, `pnpm ffmpeg:provision -- --target darwin-x64`, and hash the cache against the manifest; expect green.
- [ ] Commit: `git add scripts resources/runtime resources/third-party tests/contract/ffmpeg-supply-chain.test.ts package.json .gitignore && git commit -m "build: pin audited FFmpeg 8.0.1 runtimes"`.

## Task 7: Resolve and Verify Runtime Capabilities

**Files:**
- Create: `packages/media/src/node/runtime-manifest.ts`
- Create: `packages/media/src/node/runtime-resolver.ts`
- Create: `packages/media/src/node/runtime-verifier.ts`
- Create: `packages/media/src/node/index.ts`
- Modify: `packages/media/package.json`
- Modify: `packages/media/src/index.ts`
- Create: `packages/media/test/runtime-resolver.test.ts`
- Create: `scripts/verify-ffmpeg-runtime.mjs`

**Interfaces:** `FfmpegRuntimeResolver.resolve(context)`, `verifyFfmpegRuntime`, and `VerifiedFfmpegRuntime`.

- [ ] Add failing tests for packaged `process.resourcesPath`, development cache, explicit dual override paths, missing/mismatched/non-executable/quarantined files, wrong architecture/version/digest, missing libx264/AAC/filter/probe capability, and forbidden packaged PATH fallback.
- [ ] Run `pnpm vitest run packages/media/test/runtime-resolver.test.ts`; expect missing module failures.
- [ ] Implement target mapping only for `darwin-x64`, `darwin-arm64`, and `win32-x64`. Packaged resolution must be `<resourcesPath>/ffmpeg/{ffmpeg,ffprobe}`. Development resolution must be `.cache/ffmpeg/<target>` unless both `ONEPIX_DEV_FFMPEG` and `ONEPIX_DEV_FFPROBE` are absolute explicit overrides.
- [ ] Probe with argv arrays and `shell: false`: `-version`, `-encoders`, `-decoders`, `-filters`, `-formats`, and ffprobe JSON on a generated one-frame fixture. Require `libx264`, H.264 decode, AAC encode/decode, `scale`, `pad`, `overlay`, `amix`, `aloop`, `atrim`, `apad`, MP4, image2, and JSON probe output.
- [ ] Return a frozen verified runtime containing only executable paths internal to Utility plus redacted provider/version/capability metadata. Never export executable paths from the root browser-safe package entry.
- [ ] Implement CLI verification by delegating to the Node subpath and support `--packaged-root` for package tests.
- [ ] Run focused tests and `pnpm ffmpeg:verify -- --target darwin-x64`; expect version `8.0.1`, matching digests, and required capabilities.
- [ ] Commit: `git add packages/media scripts/verify-ffmpeg-runtime.mjs && git commit -m "feat: verify the pinned media runtime"`.

## Task 8: Supervise FFmpeg/ffprobe Process Trees

**Files:**
- Create: `packages/media/src/node/process-supervisor.ts`
- Create: `packages/media/src/node/redaction.ts`
- Create: `packages/media/test/process-supervisor.test.ts`
- Create: `packages/media/test/fixtures/process-tree-child.mjs`

**Interfaces:** `MediaProcessSupervisor.run(request)` with executable enum, owned argv, cwd, timeout, log budget, and `AbortSignal`; `terminateProcessTree` with POSIX group and Windows descendant strategies.

- [ ] Add failing tests proving `shell: false`, controlled environment, task CWD, bounded stdout/stderr, timeout, redaction, graceful then forced termination, descendant cleanup, no retry on cancellation, one settlement, and candidate cleanup.
- [ ] Reuse the Windows descendant snapshot/expansion logic already proven in `scripts/verify-package.mjs`; do not call `taskkill` with an interpolated shell string.
- [ ] Run `pnpm vitest run packages/media/test/process-supervisor.test.ts`; expect missing supervisor.
- [ ] Implement spawn request validation so the executable comes only from `VerifiedFfmpegRuntime`, argv is an owned frozen array of bounded strings, CWD is an owned task workspace, descriptors are `ignore|pipe|pipe`, and environment is an allowlist containing locale/temp variables only.
- [ ] Implement a ring buffer retaining at most 256 KiB per stream. Redact absolute roots, credentials, signed query values, and user text before returning `M3Diagnostic`.
- [ ] On abort/timeout stop accepting output, send SIGTERM/process termination, wait 1.5 seconds, force the owned group/tree, await exit, clean candidates, and emit exactly one `MEDIA_CANCELLED` or `MEDIA_TIMEOUT` result.
- [ ] Run focused tests on macOS. Keep Windows runtime test guarded with `it.runIf(process.platform === "win32")` and run it in the package matrix in Task 20.
- [ ] Commit: `git add packages/media && git commit -m "feat: supervise media process trees"`.

## Task 9: Normalize Probes and Build Canonical Media Plans

**Files:**
- Create: `packages/media/src/contracts/media-job.ts`
- Create: `packages/media/src/contracts/probe.ts`
- Create: `packages/media/src/planning/probe.ts`
- Create: `packages/media/src/planning/segment.ts`
- Create: `packages/media/src/planning/concat.ts`
- Create: `packages/media/src/planning/bgm.ts`
- Create: `packages/media/src/planning/index.ts`
- Modify: `packages/media/src/index.ts`
- Create: `packages/media/test/planning.test.ts`
- Create: `tests/contract/m3-media-golden.contract.test.ts`

**Interfaces:** discriminated `MediaJob` (`probe|segment|concat|mixBgm|download`), `normalizeProbe`, `planSegment`, `planConcat`, and `planBgm`.

- [ ] Add failing tests porting stable semantics from `reference/python/tests/characterization/test_video_service_contract.py`: duration rounded to milliseconds, stable stream fields, codec/index ordering, single canonical copy, multi-segment normalization, exact BGM modes, mono speech, stereo mix, and no machine metadata.
- [ ] Assert no job schema contains keys matching `/path|url|argv|command|shell/iu`; only `ResourceRef`, `ArtifactRef`, intended output descriptors, and policy values are accepted.
- [ ] Run `pnpm vitest run packages/media/test/planning.test.ts tests/contract/m3-media-golden.contract.test.ts`; expect missing exports.
- [ ] Implement probe normalization with strict numeric parsing and sorted streams. Reject missing duration/format, non-finite values, duplicate primary streams, negative duration, and dimensions above policy.
- [ ] Implement canonical settings as frozen constants:

```ts
export const canonicalVideo = Object.freeze({
  audioCodec: "aac",
  audioRate: 48_000,
  container: "mp4",
  crf: 23,
  frameRate: 30,
  pixelFormat: "yuv420p",
  preset: "medium",
  videoCodec: "libx264",
});
```

- [ ] Implement `truncate` as BGM once plus `apad` silence and final timeline trim; implement `loop` with stream loop plus exact trim; `none` adds no BGM stream. The final video duration is the only authoritative boundary.
- [ ] Build typed command plans internally in the Node adapter from closed operation tokens; pure public plans never contain executable paths or shell strings.
- [ ] Run focused tests, M2 boundary tests, and `pnpm typecheck`; expect green.
- [ ] Commit: `git add packages/media tests/contract/m3-media-golden.contract.test.ts && git commit -m "feat: plan canonical media operations"`.

## Task 10: Execute and Verify Media Operations

**Files:**
- Create: `packages/media/src/node/probe-adapter.ts`
- Create: `packages/media/src/node/media-executor.ts`
- Create: `packages/media/src/node/workspace.ts`
- Create: `packages/media/test/media-executor.test.ts`
- Create: `tests/fixtures/media/manifest.json`
- Create: `scripts/generate-media-fixtures.mjs`
- Modify: `package.json`

**Interfaces:** `FfmpegMediaExecutor.execute(job, context)`, `TaskMediaWorkspace`, and deterministic fixture generator.

- [ ] Add failing integration tests using only the manifest-provisioned runtime: probe, one canonical byte-copy, two-segment concat, replacement of existing candidate, missing/invalid input, segment generation from PNG+audio, speech-only mono, mixed stereo, all BGM modes, timing tolerances, and cancellation cleanup.
- [ ] Port the four small media fixtures from the Python characterization generator semantically, not byte-for-byte. The JS generator must record command plans with `$OUTPUT`, file size/SHA, normalized probes, runtime target, and version.
- [ ] Run `pnpm vitest run packages/media/test/media-executor.test.ts`; expect missing executor.
- [ ] Implement task workspace creation under Utility-owned data with an ownership marker, no symlinks, `0700` directory mode, candidate/output separation, and idempotent cleanup.
- [ ] Resolve refs through injected ports, materialize only into the task workspace, execute the closed plan through `MediaProcessSupervisor`, probe every candidate, verify canonical stream/container/timing semantics, then call the injected ArtifactStore. Never let FFmpeg write directly to an ArtifactStore final path.
- [ ] Preserve byte-copy only for one verified canonical segment with no BGM. Every other flow normalizes video to CFR30/libx264/yuv420p and audio to AAC/48k with reviewed channel policy.
- [ ] Generate fixtures with `pnpm media:fixtures:update` only when `ONEPIX_ACCEPT_MEDIA_FIXTURES=1`; normal `pnpm media:fixtures:check` compares manifests and never writes.
- [ ] Run focused tests twice to detect leaked processes/temp files; expect final delta <=200 ms and per-segment A/V delta <=max(100 ms, one frame).
- [ ] Commit: `git add packages/media tests/fixtures/media scripts/generate-media-fixtures.mjs package.json && git commit -m "feat: execute verified media jobs"`.

## Task 11: Enforce Generic Download and Local-Service Policies

**Files:**
- Create: `packages/resources/src/resource-policy/download.ts`
- Create: `packages/media/src/node/download-adapter.ts`
- Create: `packages/resources/test/download-policy.test.ts`
- Create: `packages/media/test/download-adapter.test.ts`

**Interfaces:** `classifyDownloadTarget`, `GenericDownloadPolicy`, `LocalServiceCapability`, and `VerifiedDownloadAdapter.download(job)`.

- [ ] Add failing tests for non-HTTP(S), credentials, loopback, RFC1918, link-local, multicast, IPv4-mapped IPv6, DNS rebinding, redirect host/IP changes, too many redirects, MIME/decode mismatch, timeout, size overflow, integrity mismatch, and partial-file cleanup.
- [ ] Add separate accepted tests where an explicitly configured ComfyUI `LocalServiceCapability` allows one exact origin but cannot be passed to generic download.
- [ ] Run focused tests; expect missing policy/adapter.
- [ ] Implement hostname normalization and DNS resolution through an injected resolver. Classify every returned A/AAAA address before connection and again after each redirect. Pin the chosen address set for the request; reject mixed public/private answers.
- [ ] Stream to a task candidate while hashing and enforcing Content-Length plus observed-byte ceilings. Validate images by PNG/JPEG/WebP signatures and decode dimensions; validate audio/video through ffprobe. Promote only after type, digest, and policy verification.
- [ ] Keep `LocalServiceCapability` nominally branded and constructible only in Utility from validated settings. It contains exact protocol/host/port and cannot authorize arbitrary redirect targets.
- [ ] Run focused tests and boundary tests; expect green.
- [ ] Commit: `git add packages/resources packages/media && git commit -m "feat: secure media downloads"`.

## Task 12: Add Short-Lived Grants and Render/Template Protocols

**Files:**
- Create: `apps/desktop/src/main/protocols/grant-registry.ts`
- Create: `apps/desktop/src/main/protocols/render-protocol.ts`
- Create: `apps/desktop/src/main/protocols/template-protocol.ts`
- Create: `apps/desktop/src/main/protocols/resource-protocol.ts`
- Create: `apps/desktop/src/main/protocols/media-protocol.ts`
- Create: `apps/desktop/src/main/protocols/index.ts`
- Modify: `apps/desktop/src/main/protocols.ts`
- Create: `apps/desktop/test/grant-registry.test.ts`
- Modify: `apps/desktop/test/protocols.test.ts`

**Interfaces:** `RenderGrantRegistry.issue/consume/revoke`, scoped grants bound to task, bundle digest, resource digests, purpose, and expiry.

- [ ] Add failing tests for single-use/short-lived grants, expiry, wrong task/bundle/purpose/resource, encoded traversal/separator, symlink/race, digest mismatch, range requests, cleanup, and cross-protocol capability isolation.
- [ ] Run `pnpm vitest run apps/desktop/test/grant-registry.test.ts apps/desktop/test/protocols.test.ts`; expect missing grant/protocol modules.
- [ ] Implement opaque 256-bit grant IDs from `randomBytes(32)` encoded base64url. Store only hashed tokens, immutable scope, monotonic expiry, and ownership state. `consume` atomically changes `issued -> active`; completion/revoke removes all roots.
- [ ] Extend privileged scheme registration before app ready with `onepix-render` and `onepix-template`; keep all four content schemes standard, secure, read-only, and non-CORS-enabled.
- [ ] Route logical template paths through the verified bundle loader and blob store. Route resources/media through content-addressed roots already authorized by the grant. Verify digest before first byte and preserve existing no-follow/range/handle-close guarantees.
- [ ] Split the legacy `protocols.ts` facade only after tests remain green; preserve its current public API for M1 callers.
- [ ] Run focused tests, `pnpm test:m2`, and `pnpm typecheck`; expect green.
- [ ] Commit: `git add apps/desktop/src/main/protocols apps/desktop/src/main/protocols.ts apps/desktop/test && git commit -m "feat: scope render resource protocols"`.

## Task 13: Build the Isolated RenderWindow Host and Pool

**Files:**
- Create: `apps/desktop/src/render-window/index.html`
- Create: `apps/desktop/src/render-window/host.ts`
- Create: `apps/desktop/src/render-window/host.css`
- Create: `apps/desktop/src/main/render-window/security.ts`
- Create: `apps/desktop/src/main/render-window/create-render-window.ts`
- Create: `apps/desktop/src/main/render-window/pool.ts`
- Create: `apps/desktop/src/main/render-window/index.ts`
- Modify: `apps/desktop/electron.vite.config.ts`
- Create: `apps/desktop/test/render-window.test.ts`
- Create: `tests/e2e/render-window-security.electron.spec.ts`

**Interfaces:** `RenderWindowPool.render(request, grant, signal)` and trusted host readiness payload `{requestId, width, height, alpha}`.

- [ ] Add adapter-level failing tests for exact content size, DPR1, hidden window, no preload, Node off, sandbox/context isolation/web security on, ephemeral partition, denied permissions, denied navigation/popups/downloads, bounded concurrency, timeout, cancellation, and cleanup retries.
- [ ] Add real Electron security tests proving template DOM sees `process`, `require`, `electron`, preload API, arbitrary IPC, fetch HTTP(S), WebSocket, Worker, clipboard, geolocation, popup, and navigation as unavailable/denied.
- [ ] Run focused tests; expect missing RenderWindow and Vite entry.
- [ ] Add a second renderer input/output in Electron Vite for `src/render-window/index.html`. The host is the only JavaScript allowed in the RenderWindow and is loaded from `onepix-render://host/index.html`.
- [ ] Implement render preferences:

```ts
const renderPreferences = Object.freeze({
  contextIsolation: true,
  javascript: true,
  nodeIntegration: false,
  sandbox: true,
  spellcheck: false,
  webSecurity: true,
  zoomFactor: 1,
});
```

Create a fresh non-persistent Session partition per active render, install deny-all permission/download/network policy, set exact content size, and destroy window/session ownership after each render.
- [ ] In the host, fetch only the grant-bound manifest/HTML/CSS through custom schemes, clone parsed scriptless content into a closed shadow root, bind text/number/color/boolean values through `data-onepix-field`, wait for `document.fonts.ready`, image/video readiness, two animation frames, and stable layout dimensions, then signal readiness through an app-owned channel.
- [ ] Capture exact viewport with `capturePage({x:0,y:0,width,height},{stayHidden:true,stayAwake:true})`, convert with `toPNG()`, reject over-budget bytes, and return an `ArrayBuffer` plus dimensions/alpha/timing.
- [ ] Run real Electron tests on the current macOS architecture and check captured pixels are nonblank.
- [ ] Commit: `git add apps/desktop/src/render-window apps/desktop/src/main/render-window apps/desktop/electron.vite.config.ts apps/desktop/test/render-window.test.ts tests/e2e/render-window-security.electron.spec.ts && git commit -m "feat: render templates in isolated Chromium"`.

## Task 14: Bridge Utility Validation to Main Capture and Preview Storage

**Files:**
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/index.ts`
- Create: `packages/contracts/src/render-bridge.ts`
- Create: `packages/contracts/test/render-bridge.test.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`
- Modify: `apps/desktop/src/main/utility-supervisor.ts`
- Create: `apps/desktop/src/main/render-window/bridge.ts`
- Create: `apps/desktop/src/utility/media/preview-service.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `apps/desktop/src/utility/runtime.ts`
- Modify: `apps/desktop/test/utility-supervisor.test.ts`
- Create: `apps/desktop/test/preview-service.test.ts`

**Interfaces:** Utility emits `render.requested`; Main returns `render.completed|render.failed` on a dedicated MessagePort; Utility verifies PNG and stores content-addressed preview.

- [ ] Add failing contract tests for request/correlation IDs, bundle identity, policy-selected limits, one terminal result, `ArrayBuffer` payload, exact dimensions, and rejection of Buffer/path/URL fields.
- [ ] Add race tests for utility crash, Main crash signal, stale grant, duplicate completion, timeout, cancellation, oversized PNG, wrong PNG dimensions, and late messages after disposal.
- [ ] Run focused tests; expect missing bridge variants.
- [ ] Add strict Zod envelopes. Keep ordinary Utility command/event schemas JSON-safe; transfer one `MessagePortMain` when a render begins, then send the bounded `ArrayBuffer` only over that dedicated port. Close both ends on every terminal path.
- [ ] Extend `ElectronUtilityChild` with an adapter method that transfers only the bridge port. Do not expose a generic transfer API to IPC handlers or Renderer.
- [ ] Implement `PreviewService`: load immutable bundle, validate parameters/resources/budget, issue grant, request Main render, parse PNG with pngjs, verify signature/dimensions/alpha/pixel budget, hash bytes, write through ArtifactStore/cache, issue expiring `PreviewRef`, and revoke grant in `finally`.
- [ ] Propagate the existing task `AbortSignal` to grant, bridge, RenderWindow, PNG intake, and ArtifactStore. Never commit bytes after abort.
- [ ] Run focused tests, utility runtime tests, Electron adapter tests, and typecheck; expect green.
- [ ] Commit: `git add packages/contracts apps/desktop/src/main apps/desktop/src/utility apps/desktop/test && git commit -m "feat: hand verified renders to Utility"`.

## Task 15: Expose a Closed Preview Workflow to Renderer

**Files:**
- Modify: `packages/contracts/src/ipc.ts`
- Modify: `packages/contracts/test/ipc.test.ts`
- Modify: `apps/desktop/src/main/ipc-handlers.ts`
- Modify: `apps/desktop/src/preload/api.ts`
- Modify: `apps/desktop/src/preload/global.d.ts`
- Modify: `apps/desktop/src/renderer/src/features/tasks/TaskWorkspace.tsx`
- Create: `apps/desktop/src/renderer/src/features/templates/TemplatePreview.tsx`
- Modify: `apps/desktop/src/renderer/src/app.css`
- Modify: `scripts/verify-package.mjs`
- Modify: `apps/desktop/test/preload-api.test.ts`
- Modify: `apps/desktop/test/ipc-handlers.test.ts`
- Modify: `apps/desktop/test/renderer-app.test.tsx`

**Interfaces:** `template:list`, `template:preview`, and Preload `templates.list/preview`; responses contain manifest summaries and `PreviewRef` only.

- [ ] Add failing IPC/Preload tests for strict intents, trusted sender, unavailable Utility, invalid bundle/parameters, sanitized errors, duplicate requests, cancellation on navigation/destroy, and no path/bytes/digest root leakage.
- [ ] Run focused tests; expect missing channels/API.
- [ ] Add list response fields `{id, version, digest, displayName, category, hidden, canvas, parameters, agentMetadata}` and preview request `{bundle, parameters, resources}`. Main selects timeout/byte limits; Renderer cannot send them.
- [ ] Route through UtilitySupervisor and PreviewService using request/correlation IDs. Keep stable router ownership and sender lifecycle behavior already established by M1.
- [ ] Extend Preload with frozen methods that validate both request and response. Update package smoke `EXPECTED_API_KEYS` to include `templates` only after the contract test fails for the old key set.
- [ ] Build a compact workbench preview: template select, generated parameter controls, preview image via `onepix-media://<preview-id>`, loading/empty/error states, retry command, and cancellation when selection changes. Use existing restrained workbench styling and lucide icons; do not expose implementation text in the UI.
- [ ] Run focused tests, renderer layout test, and app E2E; verify no overlap at desktop and mobile fixture viewports.
- [ ] Commit: `git add packages/contracts apps/desktop scripts/verify-package.mjs && git commit -m "feat: preview validated onePix templates"`.

## Task 16: Create the 31 Production Bundles and Local Asset System

**Files:**
- Create: `resources/template-sources/catalog.ts`
- Create: `resources/template-sources/shared/frame.html`
- Create: `resources/template-sources/shared/base.css`
- Create: `resources/template-sources/variants/*.css`
- Create: `resources/template-sources/images/*.webp`
- Create: `resources/template-sources/images/LICENSE.json`
- Create: `resources/fonts/noto-sans-variable.woff2`
- Create: `resources/fonts/noto-sans-sc-variable.woff2`
- Create: `resources/fonts/OFL.txt`
- Create: `scripts/compile-templates.mjs`
- Create: `resources/templates/builtin/**/manifest.json`
- Create: `resources/templates/blobs/sha256/**`
- Create: `tests/contract/production-templates.test.ts`
- Modify: `package.json`

**Interfaces:** `productionTemplateCatalog` has exactly 31 records and compiler outputs immutable logical bundles backed by deduplicated blobs.

- [ ] Add failing tests for exact legacy mapping, 31 records, hidden count 1, three canvases, categories, localized names, distinct visual traits, complete local files/fonts/images/licenses, deterministic compilation, canonical digest, and no frozen-template byte copy.
- [ ] Define the exact catalog IDs and variant keys:

```ts
export const productionTemplateCatalog = Object.freeze([
  ["onepix.1080x1080.image-minimal-framed", "minimal-framed"],
  ["onepix.1080x1920.asset-default", "asset-default"],
  ["onepix.1080x1920.image-blur-card", "glass-editorial"],
  ["onepix.1080x1920.image-book", "book-notes"],
  ["onepix.1080x1920.image-cartoon", "graphic-story"],
  ["onepix.1080x1920.image-default", "editorial-default"],
  ["onepix.1080x1920.image-elegant", "gallery-elegant"],
  ["onepix.1080x1920.image-excerpt", "excerpt-focus"],
  ["onepix.1080x1920.image-fashion-vintage", "fashion-archive"],
  ["onepix.1080x1920.image-full", "full-bleed-caption"],
  ["onepix.1080x1920.image-healing", "wellness-light"],
  ["onepix.1080x1920.image-health-preservation", "health-column"],
  ["onepix.1080x1920.image-life-insights", "insight-dark"],
  ["onepix.1080x1920.image-life-insights-light", "insight-light"],
  ["onepix.1080x1920.image-long-text", "long-read"],
  ["onepix.1080x1920.image-modern", "modern-grid"],
  ["onepix.1080x1920.image-neon", "neon-poster"],
  ["onepix.1080x1920.image-psychology-card", "psychology-card"],
  ["onepix.1080x1920.image-purple", "violet-accent"],
  ["onepix.1080x1920.image-satirical-cartoon", "satirical-panel"],
  ["onepix.1080x1920.image-simple-black", "black-type"],
  ["onepix.1080x1920.image-simple-line-drawing", "line-drawing"],
  ["onepix.1080x1920.static-default", "static-quote"],
  ["onepix.1080x1920.static-excerpt", "static-excerpt"],
  ["onepix.1080x1920.video-default", "video-caption"],
  ["onepix.1080x1920.video-healing", "video-wellness"],
  ["onepix.1920x1080.image-book", "landscape-book"],
  ["onepix.1920x1080.image-film", "film-still"],
  ["onepix.1920x1080.image-full", "landscape-full"],
  ["onepix.1920x1080.image-ultrawide-minimal", "ultrawide-minimal"],
  ["onepix.1920x1080.image-wide-darktech", "wide-technology"],
] as const);
```

- [ ] Generate twelve inspectable editorial WebP assets with the image-generation tool using fixed prompts recorded in `LICENSE.json`: contemporary Chinese city detail, quiet home reading, healthy food preparation, daylight portrait, fashion textile detail, coastal wellness, psychology desk objects, hand-drawn social satire, monochrome line art, cinema still composition, modern technology workspace, and botanical close-up. Require 16:9 and 4:5 source variants, no text/logos, no atmospheric blur-only image, and project-owned generation provenance.
- [ ] Copy only the two reviewed variable WOFF2 files and OFL text from the exact Fontsource packages. Record package/version/source and hashes; do not ship the packages themselves.
- [ ] Implement compiler inputs as catalog + shared HTML/CSS + variant CSS + selected assets/fonts. Normalize bytes, hash each logical file, write each unique blob once, generate exhaustive sorted file records, compute digest, and write manifests atomically. `--check` builds in temp and byte-compares committed output.
- [ ] Ensure each variant has a distinct grid/composition, restrained coral/green or variant accent, legible Chinese/Latin type, and a one-pixel signature. Keep cards at <=8px radius and avoid one-note purple/beige/dark-blue palettes.
- [ ] Run `ONEPIX_ACCEPT_TEMPLATES=1 node scripts/compile-templates.mjs --write`, review all manifests/assets, then `node scripts/compile-templates.mjs --check` twice.
- [ ] Run production contract, legacy contract, and content-policy tests; expect green.
- [ ] Commit: `git add resources scripts/compile-templates.mjs tests/contract/production-templates.test.ts package.json && git commit -m "feat: add 31 onePix production templates"`.

## Task 17: Add Cross-Platform Visual Metrics and Reviewed Baselines

**Files:**
- Create: `tests/support/png-metrics.ts`
- Create: `tests/visual/templates.electron.spec.ts`
- Create: `scripts/update-visual-baselines.mjs`
- Create: `resources/visual-baselines/macos/*.png`
- Create: `resources/visual-baselines/macos/manifest.json`
- Create: `resources/visual-baselines/windows/*.png`
- Create: `resources/visual-baselines/windows/manifest.json`
- Create: `vitest.m3-coverage.config.ts`
- Modify: `playwright.config.ts`
- Modify: `vitest.config.ts`
- Modify: `package.json`

**Interfaces:** `compareTemplatePng` returns dimensions, alpha, SSIM, 64-bit pHash/Hamming distance, font/asset/network/console diagnostics.

- [ ] Add failing metric unit tests using fixed tiny PNG pairs: identical, one-pixel change, resized, alpha change, and perceptually different. Assert identical SSIM 1 and pHash distance 0.
- [ ] Implement PNG decode with pngjs, SSIM with `ssim.js`, and a deterministic 32x32 grayscale DCT pHash helper that keeps the lowest 8x8 coefficients excluding DC. Use Hamming distance on a 64-bit bigint.
- [ ] Add real Electron visual suite that renders every catalog entry with deterministic fixture data, records loaded font families/assets, rejects console/protocol/network diagnostics, and compares exact dimensions/alpha, SSIM >=0.99, and pHash distance <=4.
- [ ] Exclude `tests/visual/**` from Vitest before adding the Playwright spec so `pnpm test` does not execute a Playwright file in the wrong runner.
- [ ] Make baseline update require both `ONEPIX_ACCEPT_VISUALS=1` and `--platform` equal current `darwin -> macos` or `win32 -> windows`. Normal tests must open baselines read-only and fail when absent.
- [ ] On macOS, run `ONEPIX_ACCEPT_VISUALS=1 pnpm visual:update -- --platform macos`, inspect all 31 PNGs at full resolution, correct layout/content issues, and commit one shared macOS set for x64/arm64.
- [ ] Run the Windows visual job, download only its PNG evidence for review, run the explicit Windows update on a Windows worktree, inspect all 31 PNGs, and commit the Windows set. Do not manufacture Windows baselines on macOS.
- [ ] Add M3 coverage config with >=90% line/function/statement and >=85% branch thresholds for pure `resources`, `media/contracts`, `media/planning`, and `model-ports` modules.
- [ ] Run metric tests, current-OS visual tests, and coverage; expect green.
- [ ] Commit: `git add tests/support tests/visual scripts/update-visual-baselines.mjs resources/visual-baselines vitest.m3-coverage.config.ts playwright.config.ts vitest.config.ts package.json && git commit -m "test: gate production template visuals"`.

## Task 18: Implement Speech Ports and Offline/Optional Adapters

**Files:**
- Create: `packages/model-ports/src/speech/contracts.ts`
- Create: `packages/model-ports/src/speech/deterministic-adapter.ts`
- Create: `packages/model-ports/src/speech/edge-adapter.ts`
- Create: `packages/model-ports/src/speech/comfyui-adapter.ts`
- Create: `packages/model-ports/src/speech/index.ts`
- Modify: `packages/model-ports/src/index.ts`
- Create: `packages/model-ports/test/speech.test.ts`
- Create: `packages/model-ports/test/fixtures/edge/*.json`
- Create: `packages/model-ports/test/fixtures/comfyui/*.json`
- Create: `apps/desktop/src/utility/speech/adapters.ts`
- Modify: `apps/desktop/src/utility/index.ts`

**Interfaces:** `SpeechSynthesisPort.synthesize(request, signal)`, deterministic adapter, optional Edge transport adapter, and ComfyUI local-service adapter.

- [ ] Add failing tests for text/voice/speed/reference/format/budget validation, measured duration/rate/channels, cancellation, unavailable adapter, no silent fallback, Edge network capability, ComfyUI exact local capability, bounded retries, and redacted diagnostics.
- [ ] Run `pnpm vitest run packages/model-ports/test/speech.test.ts`; expect missing contracts.
- [ ] Implement strict request/response schemas. Normalize speed to `[0.5, 2]`; require requested `wav|mp3`; return ArtifactRef, measured duration, sample rate, channels, adapter ID/version, and diagnostics.
- [ ] Implement deterministic adapter by generating PCM WAV from a fixed sine/silence schedule derived from UTF-8 text length, then writing through an injected artifact writer. Reference audio affects only a recorded deterministic seed in tests, never filesystem access.
- [ ] Implement Edge as an injected `SpeechTransportPort` state machine tested against recorded protocol fixtures. It requires explicit network capability and returns `SPEECH_UNAVAILABLE` when capability probe fails. Live smoke is guarded by `ONEPIX_LIVE_EDGE_TTS=1`.
- [ ] Implement ComfyUI as an injected exact-origin HTTP/WebSocket transport using only `LocalServiceCapability`. Validate workflow/output refs and pass returned media through the verified download/probe path. Live smoke is guarded by `ONEPIX_LIVE_COMFYUI_SPEECH=1`.
- [ ] Wire adapter selection in Utility settings with no fallback. Required CI constructs deterministic adapter only; optional adapters are capability-probed without network.
- [ ] Run focused tests, offline mode with network transport throwing on use, and typecheck; expect green.
- [ ] Commit: `git add packages/model-ports apps/desktop/src/utility && git commit -m "feat: add typed speech synthesis adapters"`.

## Task 19: Add Agent-Safe Tools, Utility Recovery, and Checkpoints

**Files:**
- Modify: `packages/tools/src/definition.ts`
- Modify: `packages/tools/src/index.ts`
- Create: `packages/tools/src/media-tools.ts`
- Modify: `packages/tools/test/tool-executor.test.ts`
- Create: `packages/tools/test/media-tools.test.ts`
- Create: `apps/desktop/src/utility/media/recovery.ts`
- Create: `apps/desktop/test/media-recovery.test.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Modify: `packages/application/src/ports.ts`

**Interfaces:** closed `render`, `media`, and `speech` Tool capabilities plus startup `MediaRecoveryService.recover()`.

- [ ] Add failing Tool tests proving schema ownership, capability injection, task ownership, call/byte/duration/time budgets, cancellation, approval policy, trace redaction, and rejection of raw path/URL/argv/root/timeout elevation.
- [ ] Add failing recovery tests for orphaned running workspaces, uncommitted candidates, valid committed artifact checkpoints, digest/probe mismatch, interrupted task state, idempotent second startup, and no deletion outside the owned root.
- [ ] Run focused tests; expect missing capabilities/recovery.
- [ ] Extend `ToolApplicationUseCases` with closed optional ports:

```ts
export interface ToolApplicationUseCases {
  readonly artifactWriter?: ToolApplicationArtifactWriterPort;
  readonly media?: MediaUseCasePort;
  readonly render?: RenderUseCasePort;
  readonly speech?: SpeechUseCasePort;
}
```

Capture own data properties, clone/freeze refs and inputs, translate Tool cancellation to AbortSignal, and keep the existing unknown-capability rejection.
- [ ] Add three versioned Tool definitions that accept only stable IDs, typed options, and lower-or-equal requested budgets. Each executes the injected Application use case, charges budget before side effects, emits redacted trace, and returns opaque refs/summaries.
- [ ] Implement recovery ownership markers containing task ID and random nonce. On startup, open root no-follow, enumerate only direct owned workspaces, mark running tasks interrupted, delete uncommitted candidates, verify committed digest plus normalized summary, and retain only valid checkpoints.
- [ ] Call recovery before Utility reports initialized/healthy. If recovery fails closed, Utility health remains unavailable with a stable diagnostic.
- [ ] Run Tool tests, recovery tests, full M2 gate, and typecheck; expect green.
- [ ] Commit: `git add packages/tools packages/application apps/desktop/src/utility apps/desktop/test/media-recovery.test.ts && git commit -m "feat: expose budgeted media tools and recovery"`.

## Task 20: Package Resources, Run Three-Target CI, and Close M3 Evidence

**Files:**
- Modify: `electron-builder.yml`
- Modify: `scripts/verify-package.mjs`
- Modify: `tests/contract/package-config.test.ts`
- Modify: `.github/workflows/desktop-build.yml`
- Create: `.github/workflows/m3-visual-windows.yml`
- Create: `scripts/m3-audit.mjs`
- Create: `docs/migration/m3-completion-audit.md`
- Modify: `package.json`
- Modify: `vitest.config.ts`

**Interfaces:** packaged resources at `process.resourcesPath/{ffmpeg,templates,third-party}` and aggregate `pnpm test:m3`.

- [ ] Add failing package contract tests requiring target-specific `extraResources`, exact FFmpeg pair, manifest subset, templates/blobs, license/notice/source/build evidence, executable launch from packaged location, no PATH fallback, no Python, and package-upload legal gate.
- [ ] Update `electron-builder.yml` with platform-specific resources:

```yaml
mac:
  extraResources:
    - from: ../../.cache/ffmpeg/darwin-${arch}
      to: ffmpeg
    - from: ../../resources/templates
      to: templates
    - from: ../../resources/third-party/ffmpeg
      to: third-party/ffmpeg
win:
  extraResources:
    - from: ../../.cache/ffmpeg/win32-${arch}
      to: ffmpeg
    - from: ../../resources/templates
      to: templates
    - from: ../../resources/third-party/ffmpeg
      to: third-party/ffmpeg
```

- [ ] Extend package verifier allowlists outside `app.asar`. Require exactly one target pair, regular files, expected digest/version/architecture, executable launch, codec/filter probe, manifest subset, GPL/NOTICE/SOURCE/build evidence, 31 valid manifests and all referenced blobs, and no Python/runtime/path fallback.
- [ ] Treat the exact ASAR inventory and reviewed `main` build as the package authority boundary. AST import scanning detects accidental dependency externalization in trusted build output; it is not a JavaScript sandbox or a formal proof over adversarial computed programs.
- [ ] Update package matrix order: install, Electron install, FFmpeg provision for matrix target, template check, `pnpm check`, build, package, package verify, package smoke. Keep macOS x64 `macos-15-intel`, macOS arm64 `macos-15`, and Windows x64 `windows-2025`.
- [ ] Replace `release/` package artifact upload with log-only evidence:

```yaml
- name: Upload text evidence
  if: always()
  uses: actions/upload-artifact@v4
  with:
    name: onepix-evidence-${{ matrix.runner }}
    path: |
      release/*.log
      test-results/**/*.txt
    if-no-files-found: error
```

Add a separate package upload step available only through a one-time `workflow_dispatch` on `main`. Require an explicit legal-approval boolean and an exact candidate SHA equal to `github.sha`; ordinary pushes and pull requests must never publish packages. Keep the environment name as an audit boundary, not as the sole approval control.
- [ ] Add Windows visual workflow that runs the 31-baseline comparison without writing expected files. The normal package matrix also runs target runtime/media smoke.
- [ ] Add aggregate scripts:

```json
{
  "test:m3:unit": "vitest run packages/resources/test packages/media/test packages/model-ports/test packages/tools/test tests/contract/m3-legacy-template.contract.test.ts tests/contract/m3-media-golden.contract.test.ts tests/contract/production-templates.test.ts tests/contract/ffmpeg-supply-chain.test.ts",
  "test:m3:coverage": "vitest run --config vitest.m3-coverage.config.ts",
  "test:m3:visual": "playwright test tests/visual/templates.electron.spec.ts",
  "test:m3": "pnpm test:m3:unit && pnpm test:m3:coverage && pnpm media:fixtures:check && pnpm templates:check",
  "m3:audit": "node scripts/m3-audit.mjs"
}
```

- [ ] Implement `m3-audit.mjs` to read test/package logs and emit a deterministic Markdown table mapping every design definition-of-done item to command, timestamp, target, result, and evidence path. It must report the public-release legal gate as `BLOCKED_FOR_RELEASE` unless approved, while allowing technical M3 status to be accurate.
- [ ] Run the complete local gate from a clean worktree:

```bash
pnpm install --frozen-lockfile
pnpm ffmpeg:provision -- --target darwin-x64
pnpm check
pnpm build
pnpm test:m2
pnpm test:m2:coverage
pnpm test:m3
pnpm test:renderer-layout
pnpm test:e2e
pnpm package:current
node scripts/verify-package.mjs release
node scripts/verify-package.mjs --smoke release
uv run --project ../Pixelle-Video pytest -c reference/python/pytest.ini reference/python/tests/characterization -q
uv run --project ../Pixelle-Video ruff check reference/python/tests reference/python/scripts/characterization
pnpm m3:audit
```

Expect all JS/TS/Electron/package tests green, `182 passed`, Ruff green, exactly 31 production visuals on the current OS, and audit status `TECHNICAL_COMPLETE` plus `BLOCKED_FOR_RELEASE` until legal approval.
- [ ] Push the branch only after local green and treat branch CI as preflight. Inspect every package and Windows visual log, fix failures with focused tests, then merge through review. Only the fresh `main` push may provide trusted evidence; download that run's text evidence and rerun `pnpm m3:audit`.
- [ ] Update `docs/migration/m3-completion-audit.md` from the deterministic audit output and review that `allowBuilds` is unchanged and no binary package was uploaded.
- [ ] Commit: `git add electron-builder.yml scripts/verify-package.mjs scripts/m3-audit.mjs tests/contract/package-config.test.ts .github/workflows package.json vitest.config.ts docs/migration/m3-completion-audit.md && git commit -m "test: enforce the M3 media rendering gate"`.

---

## Final Plan Review Checklist

- [ ] Map every approved design section 4-19 to at least one task and focused test.
- [ ] Search the plan and implementation diff for unresolved markers: `rg -n 'T[O]DO|T[B]D|F[I]XME|X[X]X|place[h]older' docs/superpowers/plans packages apps resources scripts tests` and expect no M3 marker.
- [ ] Search public schemas for forbidden raw authority: `rg -n '\b(path|url|argv|command|shell|root)\b' packages/{application,resources,media,model-ports,tools}/src` and review every match as internal-only or remove it.
- [ ] Run `pnpm typecheck` after every contract/export change and verify exact optional properties remain consistent.
- [ ] Run `git diff --check`, inspect `git status --short`, and confirm each task commit contains only its declared scope.
- [ ] Do not mark M3 complete until the three target jobs, current-OS visual gate, Windows visual gate, 182 Python tests, Ruff, package smoke, and completion audit all have fresh evidence.
