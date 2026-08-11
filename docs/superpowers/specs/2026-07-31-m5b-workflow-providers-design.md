# M5B Workflow Providers Design

**Date:** 2026-07-31
**Status:** Approved extension of the M5 provider design under the standing migration direction
**Milestone:** M5B Workflow Providers
**Parent design:** `docs/superpowers/specs/2026-07-28-m5-provider-adapters-design.md`

## 1. Purpose

M5B adds production ComfyUI and RunningHub workflow execution to the common
Provider Registry created in M5A. It preserves the deterministic pipeline as
the only execution authority and exposes workflow providers as typed,
capability-described ports that future Agent planning can select without
receiving credentials, raw workflow graphs, remote workflow IDs, signed output
URLs, or a second execution path.

M5B completes the workflow-provider slice only. Direct media providers remain
M5C work, production speech registration remains M5D work, and the complete M5
evidence gate remains M5E work.

## 2. Required Outcomes

M5B must deliver:

- an immutable, versioned workflow catalog with stable onePix identities;
- an auditable import of all 29 frozen legacy source implementation-reference workflows;
- exact Provider Registry resolution by provider, model, workflow, and adapter;
- local ComfyUI submit, HTTP collect, WebSocket progress, output download, and
  ownership-aware cancellation;
- RunningHub metadata refresh, upload, submit, output polling, verified
  download, and ambiguous-submission reconciliation;
- explicit capability metadata for cancellation and transport modes;
- task-scoped resource upload and output materialization;
- typed settings, IPC, Utility composition, and Standard workflow integration;
- a flat, compact provider-settings interaction with no modal, wizard, nested
  settings window, or decorative card stack;
- deterministic fixture coverage for protocol, security, cancellation,
  recovery, and redaction behavior.

Production execution must not invoke legacy source implementation, depend on the sibling
legacy source implementation, or silently fall back to fixtures or another
provider.

## 3. Non-Goals

M5B does not add:

- direct DashScope, OpenAI Image, Seedream, Seedance, or Kling calls;
- production Edge TTS or ComfyUI Speech registration;
- a general workflow editor or graph canvas;
- remote catalog refresh during Registry construction;
- arbitrary LAN hosts, custom DNS, environment proxies, or unrestricted URLs;
- Agent Runtime, Memory retrieval, RAG orchestration, Tool execution, Skill
  execution, or autonomous approval UI;
- GitHub Actions execution for each implementation task.

M9 may plan against the catalog created here, but it must still produce a
validated `CreativePlan` and call the deterministic pipeline.

## 4. Chosen Architecture

M5B extends the M5A provider core with capability-oriented workflow layers:

```text
Renderer settings
  -> typed preload IPC
  -> Main safe profile + encrypted credential reference
  -> Utility Provider Registry snapshot
  -> exact WorkflowDescriptor + immutable WorkflowBundle
  -> ComfyUIWorkflowAdapter | RunningHubWorkflowAdapter
  -> injected task resource resolver and result materializer
  -> WorkflowExecutionPort
  -> StandardVisualService
  -> deterministic Pipeline
```

The stable catalog and the executable bundle are deliberately separate. The
catalog is safe to expose to the Renderer and future Agent planning. The bundle
contains reviewed protocol mappings and is available only inside the Utility
process.

Rejected approaches:

- Vendor-specific registries would duplicate snapshot, credential,
  concurrency, and failure behavior.
- Sending raw workflow JSON through IPC would expose implementation details and
  create an unbounded Renderer-to-provider execution path.
- Fetching RunningHub workflow definitions during Registry construction would
  make startup nondeterministic and let remote state mutate an active snapshot.
- Pretending RunningHub supports cancellation would give the pipeline and Agent
  planner a false capability. The current public API does not document a
  target-specific cancel endpoint.

## 5. Stable Public Contracts

### 5.1 Workflow Descriptor

`@onepix/model-ports` adds a safe descriptor:

```ts
interface WorkflowDescriptor {
  readonly adapter: AdapterIdentity;
  readonly capabilities: readonly ("image" | "video" | "speech")[];
  readonly digest: string;
  readonly display_name: string;
  readonly model_id: string;
  readonly parameter_schema: StrictJsonRecord;
  readonly provider_id: string;
  readonly supports_cancel: boolean;
  readonly version: string;
  readonly workflow_id: string;
}
```

`workflow_id` is a stable onePix identifier and never equals a RunningHub
numeric ID or a filesystem path. `digest` is a lowercase SHA-256 digest of the
canonical executable bundle. Descriptor arrays are immutable and sorted by
`provider_id`, `model_id`, then `workflow_id`.

The public descriptor must not include raw graph nodes, remote IDs, endpoint
paths, uploaded filenames, output URLs, credentials, task state, or proxy
configuration.

The safe catalog wraps descriptors with an explicit availability state:

```ts
interface WorkflowCatalogEntry {
  readonly availability: "mapping-required" | "ready" | "unsupported-output";
  readonly descriptor: WorkflowDescriptor;
}
```

`capabilities` identifies the media domain used by the workflow; it does not
promise that every legacy output fits `WorkflowExecutionResult`. An entry is
resolvable only when availability is `ready`.

### 5.2 Registry Registration

`ProviderAdapterRegistration` gains:

```ts
readonly workflows?: readonly WorkflowDescriptor[];

createWorkflow?(
  model: ModelDescriptor,
  workflow: WorkflowDescriptor,
  context: ProviderAdapterContext,
): WorkflowExecutionPort;
```

`resolveWorkflow(selection, workflowId)` resolves exactly one enabled,
verified provider/model/workflow tuple. Provider, model, workflow, and adapter
identities must all agree. Missing, duplicate, disabled, unverified, or
mismatched records fail closed with a safe provider failure.

`CapabilitySelection.workflow_id` is mandatory for workflow resolution and
must equal the explicit `workflowId` argument. The duplicate value is treated
as a cross-boundary consistency assertion, not as a fallback source. The
Registry exposes ready descriptors in a separate `workflow_catalog`; non-ready
safe catalog entries remain outside the executable Registry.

### 5.3 Profile Schema Version 2

The safe profile becomes a discriminated transport union while snapshot
identity remains canonical and deterministic:

```ts
type ProviderEndpoint =
  | {
      readonly kind: "https";
      readonly origin: string;
      readonly proxy: SafeProviderProxy | null;
    }
  | {
      readonly kind: "comfyui-local";
      readonly origin: string;
      readonly progress: "http" | "websocket";
      readonly proxy: null;
    };
```

HTTPS origins retain the exact-origin rule. A ComfyUI local origin must be
exactly `http://127.0.0.1:<port>` with no credentials, path, query, fragment, or
hostname alias. It consumes a nominal `LocalServiceCapability`; the generic
HTTPS transport is not relaxed.

Enabled HTTPS profiles require an opaque `credential_ref`. Enabled local
ComfyUI profiles do not. A version-1 profile migrates losslessly to an HTTPS
endpoint and is persisted only after successful atomic validation. Existing
running tasks keep their original immutable snapshot.

### 5.4 Workflow Bundle

Executable workflow data is internal to `@onepix/provider-adapters`:

```ts
type WorkflowBundle = ComfyUiWorkflowBundle | RunningHubWorkflowBundle;

interface ComfyUiWorkflowBundle {
  readonly kind: "comfyui";
  readonly descriptor: WorkflowDescriptor;
  readonly graph: StrictJsonRecord;
  readonly inputs: readonly WorkflowInputBinding[];
  readonly outputs: readonly WorkflowOutputBinding[];
}

interface RunningHubWorkflowBundle {
  readonly kind: "runninghub";
  readonly descriptor: WorkflowDescriptor;
  readonly remote_workflow_ref: string;
  readonly inputs: readonly RunningHubInputBinding[];
  readonly outputs: readonly RunningHubOutputBinding[];
}
```

All records reject unknown keys. Graphs, mappings, counts, string lengths, and
nesting depth are bounded before canonical hashing or execution.

## 6. Workflow Source And Catalog Lifecycle

The sibling legacy source implementation is used only as an import source during
development. An auditable importer copies the 21 RunningHub wrappers and eight
ComfyUI API graphs into `resources/workflows/source/` and verifies every path,
size, and SHA-256 value against the frozen 29-entry inventory already stored in
the onePix repository. Runtime code never reads outside the packaged onePix
resource root.

The compiler performs two paths:

- ComfyUI graphs are parsed locally. The existing `$parameter`, input-field,
  required `!`, upload `~`, and `$output` title conventions are converted into
  strict bindings and a safe parameter schema.
- RunningHub wrappers provide stable source identity and remote workflow ID.
  Their executable `nodeInfoList` mapping is created only by an explicit
  credentialed metadata refresh, parsed under the same bounds, bound to the
  source workflow digest, and persisted atomically as a local compiled bundle.

The frozen inventory contains two selfhost analysis graphs whose output is
text from custom display nodes. The current `WorkflowExecutionPort` returns
only task-owned audio, image, or video artifacts, so these sources are retained
and cataloged as `unsupported-output` rather than coerced into a false media
artifact. The six selfhost graphs with supported materializable output bindings
are `ready`. All 21 RunningHub sources are `mapping-required` until explicit
metadata refresh proves their bindings and output kind.

Output readiness uses a fixed reviewed class-to-media map. In addition to the
legacy ComfyKit names `SaveImage`, `SaveVideo`, `SaveAudio`, `VHS_SaveVideo`,
and `VHS_SaveAudio`, the frozen sources require `SaveAudioMP3` as audio and
`VHS_VideoCombine` as video. No filename heuristic or arbitrary custom output
class may make a workflow executable.

A workflow whose availability is not `ready` remains visible as safe metadata
but cannot be enabled or executed. Registry construction does not perform
network I/O. Refresh creates a new candidate snapshot; it does not mutate an
active snapshot in place.

## 7. ComfyUI Adapter

### 7.1 Transport

The ComfyUI transport is a dedicated Node-only transport. It accepts only a
nominal local-service capability and exact relative routes. It never reads
system proxy variables, follows redirects, resolves arbitrary hosts, or opens
Renderer-originated URLs.

Supported protocol operations:

- `POST /prompt` with a cloned, parameter-bound graph and generated `client_id`;
- `GET /history/{prompt_id}` for deterministic polling;
- `GET /queue` for ownership-aware cancellation checks;
- `POST /queue` with `{ "delete": [prompt_id] }` for an owned pending prompt;
- `POST /interrupt` only for the sole owned running prompt under profile
  concurrency `1`;
- `GET /view` with adapter-created query parameters for validated outputs;
- `WS /ws?clientId=<client_id>` for bounded progress events.

HTTP bodies, WebSocket frames, event counts, output counts, filenames, query
values, and elapsed time are bounded. AbortSignal cancellation closes sockets
and pending reads.

### 7.2 Correlation And Completion

The adapter stores only the returned `prompt_id` as the external task reference
and binds it to `task_id`, `client_id`, snapshot, and workflow digest. It ignores
events for any other prompt. Completion is accepted from a matching
`execution_success` event or a validated matching history record. An
`execution_error` or `execution_interrupted` event maps to a safe provider
failure.

WebSocket loss does not resubmit. The adapter switches to bounded history
polling for the same prompt. It never treats socket disconnection as workflow
failure by itself.

### 7.3 Cancellation

ComfyUI documents target deletion only for pending jobs and global interruption
for running work. The adapter therefore:

1. reads `/queue`;
2. proves that the requested external reference belongs to the current task;
3. deletes the exact pending prompt when present;
4. interrupts only when concurrency is `1` and the exact owned prompt is the
   sole running item;
5. otherwise returns `CANCEL_UNSAFE` without affecting other work.

This follows the documented route behavior at
`https://docs.comfy.org/development/comfyui-server/comms_routes`.

## 8. RunningHub Adapter

### 8.1 Current Protocol

M5B uses the current documented lifecycle:

- `POST /api/openapi/getJsonApiFormat` for explicit metadata refresh;
- `POST /task/openapi/upload` for task-scoped resources;
- `POST /task/openapi/create` for submission;
- `POST /task/openapi/outputs` for both progress and final output polling.

The deprecated `/task/openapi/status` endpoint is not used. Current protocol
behavior is based on the official documentation at
`https://www.runninghub.cn/runninghub-api-doc-cn/`.

The credential resolver uses one single-use lease to inject the API key into
the reviewed JSON field and, where the documented operation requires it, the
Bearer header at the transport boundary. The adapter receives no plaintext
credential and cannot log, persist, return, or compare it.

### 8.2 Retry And Reconciliation

Upload and output polling may retry only under the M5A bounded retry policy.
Submission is non-idempotent and is never automatically retried after an
ambiguous transport failure.

Submission outcomes are:

- a valid response with `taskId`: persist the external reference and continue;
- a definite protocol rejection before acceptance: return the mapped failure;
- timeout, disconnect, or malformed response after request transmission:
  return `SUBMISSION_UNKNOWN`, do not resubmit, and preserve diagnostics that
  contain no secret or request body.

Reconciliation may continue only when a previously persisted valid `taskId`
exists. onePix does not guess a task ID, scrape account history, or match by
prompt text.

The output endpoint matrix is parsed explicitly: success data is materialized,
running and queued states continue polling, terminal failures stop, and unknown
codes fail closed.

### 8.3 Cancellation Capability

The current public RunningHub API documentation does not expose a verifiable
target-specific cancel endpoint. RunningHub descriptors therefore set
`supports_cancel: false`; `cancel()` returns `CAPABILITY_UNAVAILABLE` without a
network call. If RunningHub publishes a target-specific endpoint later, support
requires a versioned descriptor and fixture-backed protocol change.

## 9. Resource Upload And Result Materialization

Adapters never receive arbitrary filesystem paths. A task-scoped resource
resolver accepts only a `ResourceRef` owned by the request task, checks the
declared media kind, enforces size limits, and returns a bounded stream to the
provider transport.

RunningHub upload responses return an opaque provider filename. The filename is
used only in the compiled input binding and is never treated as a URL or local
path.

Remote output URLs are untrusted. A provider-specific result materializer:

- validates the URL against a reviewed HTTPS output-origin policy;
- applies DNS/IP, redirect, timeout, byte, and media-type controls;
- downloads into task-owned staging storage;
- probes the media with the existing media policy;
- commits through `ArtifactStore`;
- returns only task-owned `ArtifactRef` values.

ComfyUI outputs use exact local `/view` requests created from validated history
fields. Filenames and subfolders cannot escape the provider protocol or local
artifact staging root.

## 10. Utility And Standard Integration

The Utility process owns workflow bundles, transports, credential injection,
resource resolution, output materialization, Registry leases, and asynchronous
task bindings. Electron Main owns safe profiles and encrypted credentials.

`StandardVisualService` continues to call only `WorkflowExecutionPort`. It does
not branch on vendor identity. The existing pre-submit artifact snapshot,
task/external-reference binding, exactly-one-output-kind rule, cancellation
path, and diagnostics validation remain mandatory.

Configuration refresh and profile saves produce candidate Registry snapshots.
New tasks lease the new snapshot only after atomic activation. Running tasks
continue on their original lease.

## 11. Settings Interaction

Provider settings retain the approved Codex-style interaction:

- one Settings page and one compact provider list;
- at most one row expanded inline;
- provider kind, endpoint/progress mode, workflow availability, credential,
  timeout, concurrency, and proxy controls in the same editing flow;
- `Refresh workflows`, `Test`, and `Save` adjacent in the row action area;
- save/test/refresh results shown inline beside the active row;
- local ComfyUI hides credential and proxy controls;
- RunningHub shows credential and refresh state but no false cancel control;
- no modal, wizard, secondary route, nested settings window, or card inside a
  card;
- keyboard focus proceeds from fields to refresh, test, and save without a
  context switch;
- long workflow/provider names wrap or truncate with an accessible full label;
- plaintext secrets clear after successful handoff and never return over IPC.

M5B provides the minimum provider workflow controls. M7 may expand catalog and
history administration but must preserve this flat flow.

## 12. Failure And Security Policy

Provider errors use the existing safe taxonomy plus explicit workflow codes:

- `WORKFLOW_UNAVAILABLE`
- `WORKFLOW_MAPPING_STALE`
- `SUBMISSION_UNKNOWN`
- `CANCEL_UNSAFE`
- `OUTPUT_REJECTED`

Safe failures may include provider/model/workflow identities, task-safe
correlation IDs, normalized status classes, and bounded non-sensitive vendor
codes. They must not include API keys, Authorization values, raw graphs,
`nodeInfoList`, prompts, local paths, uploaded filenames, signed URLs, response
bodies, cookies, or request headers.

Security invariants:

- Renderer code has no Node access, credentials, workflow graphs, provider
  transports, or direct provider URLs.
- Local ComfyUI accepts loopback IPv4 only and has no redirect or proxy path.
- HTTPS providers retain exact-origin and pinned transport policy.
- Every artifact and external task reference is bound to one task.
- Registry creation is deterministic and offline.
- Cancellation fails closed when ownership or target scope is uncertain.
- Production packages contain no legacy-source runtime, legacy source implementation invocation, test
  capability grant, fixture provider, or sibling-repository dependency.

## 13. Verification Strategy

### 13.1 Focused TDD During Implementation

Each implementation task runs only its directly affected unit, contract, or
integration files. Fixture tests use deterministic local HTTP/WebSocket servers
and virtual timing where practical. No implementation task pushes a branch or
starts GitHub Actions.

Required focused coverage includes:

- strict workflow descriptors and exact Registry resolution;
- version-1 to version-2 profile migration and snapshot stability;
- all 29 source paths and SHA-256 values;
- graph binding, required/nested/upload/output conventions, and parser bounds;
- ComfyUI submit, HTTP collect, WebSocket fallback, unrelated-event rejection,
  download, pending delete, guarded interrupt, and unsafe cancellation;
- RunningHub refresh, upload, submit, queued/running/success/failure polling,
  malformed responses, ambiguous submission, no resubmit, unsupported cancel,
  and output-origin rejection;
- task ownership, concurrency, deadline, abort, and secret redaction;
- Utility Registry activation and Standard image/video workflow paths;
- typed IPC and flat inline settings behavior at desktop and mobile widths.

### 13.2 M5B Local Milestone Gate

After all focused tasks pass, one consolidated local gate runs:

- format, lint, TypeScript, dependency and boundary checks;
- all M2-M5B unit, contract, integration, Electron E2E, and smoke suites;
- provider-adapter coverage thresholds inherited from the M5 design;
- production package scans for legacy source implementation, fixtures, test grants, secrets, raw
  workflow source leakage to Renderer, and sibling-repository paths;
- repeated workflow protocol and cancellation scenarios;
- renderer screenshots at 1280px and 390px to verify no overlap, nested
  windows, clipped labels, or broken focus flow.

Only after M5B passes locally is its candidate committed and merged into the
local migration branch. Cross-platform GitHub CI remains deferred until the
complete M5B-M8 implementation is ready for one consolidated candidate run.

## 14. Acceptance Criteria

M5B is accepted when:

1. All 29 frozen workflows are present in onePix through a hash-verified import
   and no runtime dependency on the legacy source implementation exists.
2. A configured ComfyUI profile can submit, observe, collect, materialize, and
   safely cancel an owned workflow through `WorkflowExecutionPort`.
3. A configured RunningHub profile can explicitly refresh mappings, upload,
   submit once, poll current outputs, and materialize verified results.
4. Ambiguous RunningHub submission never causes an automatic duplicate task.
5. RunningHub cancellation is reported as unsupported until an official
   target-specific API exists.
6. The Registry resolves workflow identities exactly and active task snapshots
   remain immutable across settings changes.
7. Renderer and future Agent catalogs contain only safe descriptors.
8. Provider settings remain a single compact inline flow with no nested window
   or modal.
9. Focused tests and the consolidated M5B local gate pass.
10. No GitHub Actions run is required or triggered during M5B task iteration.
