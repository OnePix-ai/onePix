# Task 10 Report: Exact provider profiles in every task surface

## Outcome

Task 10 closes the Tasks 8–10 atomic Renderer debt and makes every current
creation surface submit strict V2 inputs with exact provider profile identity.
The shared selector preserves same-provider/model instances as distinct alias-
first choices, applies only an exact configured default while pristine, and
fails closed on catalog drift without first-entry or order-based reselection.

Implemented surfaces:

- Quick Create: exact Text, Speech, and template-category visual selection;
  static templates retain the explicit no-provider shape.
- Batch Create: one exact Text/Speech/visual configuration frozen into every
  child request.
- Digital Human: exact Text, Speech, presenter image, and animation video.
- Asset Create: exact analysis, Text, and Speech.
- Image-to-Video and Action Transfer: exact video profile/workflow identity.
- Agent Plan Review: safe alias/profile display, frozen reviewed selections,
  and fail-closed catalog-drift validation before execution.

The safe Renderer catalog is strict and bounded. Its public fields are only
`alias`, capability, exact profile/provider/model/workflow identity, reviewed
display labels, enabled/verified state, and exact defaults. Profile config,
credentials, endpoints, raw snapshots, task inventory, paths, SDK objects, and
unrestricted metadata are not in the contract or preload projection.

## Atomic RED baseline

The approved baseline was reproduced before implementation:

- Root TypeScript: 13 diagnostics across 10 Renderer-owned files.
- Complete Standard gate: 16 Task 10 Renderer failures.
- Selector/request callers omitted profile identity or used pre-V2/default-
  driven creation shapes.

The final root typecheck has zero diagnostics. The final complete Standard run
has zero Task 10 Renderer failures; its only failing suite is the machine media
inventory item documented below.

## TDD checkpoints

### Shared selector and strict request builders

RED tests covered duplicate same-provider/model instances, collision-free
profile-aware keys, alias-first labels, exact pristine defaults, disabled or
removed selections, dependent resets, no first-option fallback, strict legacy
and unknown-field rejection, and cross-field workflow mismatches.

GREEN implementation provides:

- `providerOptionKey(selection)` as the serialization of
  `[profile_id, provider_id, model_id, workflow_id ?? null]`.
- Enabled and verified capability filtering with exact tuple comparison.
- Pure Quick, Batch, Digital Human, Asset, Image-to-Video, and Action Transfer
  request builders that validate against the current safe catalog before IPC.
- Per-form state isolation for profiles that share a provider and model.

The final focused Task 10 command passes 9 files and 95 tests.

### Safe catalog, IPC, and preload

The catalog originates in Main from the retained provider snapshot and reviewed
workflow catalog, is parsed through a strict contract, and is exposed by one
typed preload method. Tests reject extra/leaking fields and prove that the
Renderer receives no config, credential, endpoint, snapshot, path, or task
inventory data.

The focused contract/Main/preload matrix passes 5 files and 244 tests. The
complete desktop/contracts matrix passes 107 files and 1534 tests. The two
Agent-contract files add 39 passing tests to that matrix.

### Form and adjacent concurrency regressions

The following production issues were found by the expanded gates and fixed
test-first:

- Provider Settings save completion previously let a parent profile refresh
  overwrite fields edited while the save was pending, or expose a timing gap
  before untouched committed fields synchronized. Per-field and alias revisions
  now merge the committed profile atomically: newer edits survive, untouched
  fields synchronize. Provider Settings passes 20/20 and the complete desktop
  coverage gate passes 12 files and 141 tests.
- Quick Create could lose the visual default when the safe catalog completed
  before the asynchronous image-template catalog. A parent effect cleared the
  child selector's exact layout-time default in the same render cycle. Template
  and visual-capability changes now use one synchronous transition that clears
  the dependent selection before the new capability mounts. The new ordering
  regression is RED→GREEN and no default/first fallback was added.
- Digital Human's outer exact presenter/video leases were validated correctly,
  but its inner deterministic simulator received the outer identities. Fixture-
  only calls now map to the simulator's exact deterministic registration only
  after the outer lease succeeds. Wrong-profile tests retain zero downstream
  calls.
- Image-to-Video and Action Transfer fixture leases were migrated to their
  exact profile IDs. Wrong-profile cases retain zero downstream calls.
- The Agent E2E catalog initially used a fixture identity that was not present in
  the Standard retained lease. Its reviewed safe catalog now uses the exact
  deterministic profile/model identity registered by the E2E Standard snapshot.
  The task advances through content/title/visual planning and reaches media
  production instead of failing capability resolution.
- Digital Human custom mode initially inherited the product-only presenter
  requirement. Its draft is now mode-discriminated: custom mode neither
  displays, requires, validates, nor persists an image selection, while product
  mode still requires and validates the exact presenter profile.
- The desktop Agent plan summary initially rejected every slash in a model ID,
  even though the authoritative safe catalog permits reviewed namespace IDs
  such as `org/model-name`. The summary now reuses that exact field-level
  schema. Absolute local paths, control/format characters, and secret-bearing
  content remain rejected; alias and display-label guards were not relaxed.

### Responsive and accessible review

All selectors retain native labels and keyboard behavior. Duplicate aliases are
visible before provider/model labels. The 390 px Agent review was corrected to
wrap long exact identities without clipping, overlap, nested cards, or horizontal
overflow. Wide and compact component/Electron assertions cover the affected
forms and Agent review.

## Electron E2E evidence

The final 8-file command ran 10 cases with one worker.

| Case | Exact selection evidence | Result on this machine |
| --- | --- | --- |
| Provider Settings safe inline flow | strict safe boundary | Passed |
| Provider Settings same-template restart | two aliases, distinct stable profile IDs | Passed |
| Agent unavailable | Direct mode remains available | Passed |
| Quick Create | Text/Speech profile 0; image profile 1 | Exact task start, then media inventory failure |
| Batch Create | Text/Speech/visual profile 0 copied into children | Exact task start, then media inventory failure |
| Digital Human | Text/Speech profile 0; presenter 1; video 2 | Exact task start, then media inventory failure |
| Asset Create | analysis/Text/Speech profile 0 | Exact task start, then media inventory failure |
| Image-to-Video | video profile 3 | Exact task start, then media inventory failure |
| Action Transfer | video profile 4 | Exact task start, then media inventory failure |
| Agent reviewed execution | Text/Speech/visual profile 0 | Exact reviewed start, then media inventory failure |

Thus 3/10 cases pass end-to-end, 7/10 prove exact profile identity before the
same environmental media-runtime boundary, and 0 cases have another product
failure. Completion expectations were not weakened to accept the failures.

For Agent, the retained task artifact proves `setup_environment`,
`generate_content`, `determine_title`, `plan_visuals`, and
`initialize_storyboard` completed. `produce_assets` reached progress 0.6 after
two Text calls, Speech synthesis, and image generation, all marked
`network=false`, `paid=false`, before the media step failed.

The environment diagnosis is independently reproducible:

```text
pnpm ffmpeg:verify --target darwin-x64
The media runtime inventory is invalid
```

The complete Standard gate has the same single cause: 26 files and 877 tests
pass, 22 media tests skip, and the real-media suite reports
`FFMPEG_RUNTIME_INVENTORY_INVALID` for `darwin-x64`. External I/O is 0 and 32
network-denial processes are ready.

## Final verification

```text
Task 10 focused                         9 files / 95 tests passed
Safe catalog + IPC/preload              5 files / 244 tests passed
Specialized approved matrix            11 files / 112 tests passed
Desktop workflow coverage              12 files / 141 tests passed
Desktop + contracts                    107 files / 1534 tests passed
Agent contracts                         2 files / 39 tests passed
Provider core                           35 files / 1058 tests passed
Provider-core loopback connections      372
Provider-core external connections      0
Root TypeScript diagnostics             0
Desktop production build                passed
Capability inventory                    10 groups valid
git diff --check                        passed
Electron fixture syntax                 passed
```

The broad Agent matrix's only selected failure remains the intentional
non-writing evaluator rejection of a dirty candidate. A fresh directly affected
Agent matrix passes 7 files and 63 tests, including the exact fixture identity,
slash-delimited reviewed model projection, and Renderer display regressions.

## Boundary audit

- Renderer task/provider production paths contain no direct Electron/Node or
  unrestricted IPC access.
- Strict catalog schemas and leakage assertions expose no provider config,
  credentials, endpoints, raw snapshots, task inventory, paths, or unrestricted
  metadata.
- No current Renderer creation builder uses a V1 task input or compatibility
  shim. `schema_version: 1` occurrences in those builders are only the existing
  pipeline/Agent transport envelope; every creation input is strict V2. Frozen
  artifact recovery remains isolated to its reviewed application boundary.
- Provider-option scans find no first/default/order fallback. The only first
  entry use in Quick Create chooses a template, not a provider. The Agent
  fixture accepts an entry only when the exact capability match is unique.
- No prohibited external implementation name/path/linkage/dependency was added.
- New `.py` files and interpreter source/runtime additions: 0.
- `pnpm quality:self-contained` exits 0. It reports only the five established
  Tasks 5–9 process reports; production linkage findings are 0. Enforced process-
  artifact sealing remains Task 11 scope.

## Review gate

The initial independent read-only review reported zero Critical and two
Important findings: product-only presenter enforcement leaked into Digital
Human custom mode, and the Agent plan projection rejected a legal reviewed
slash-delimited model ID. Both were reproduced RED, fixed test-first, and
independently re-reviewed. The scoped final review reports 0 Critical and
0 Important findings.
