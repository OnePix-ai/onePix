# Agent Planning

The Agent creation mode lets you describe a goal in natural language and
receive a reviewed, bounded plan before any local work starts. It is an
optional companion to Direct creation, not a replacement.

## Architecture

| Layer | Responsibility |
|-------|----------------|
| **Renderer** | Inline goal composer, local context list, plan review, one Approve-and-run action |
| **Main** | Closed IPC surface, ownership checks, diagnostics |
| **Utility** | Planning coordinator, context assembly, plan validation, execution start |
| **Agent runtime** | The only layer allowed to import the Agent SDK |
| **Skills / Tools / Memory / RAG** | Reviewed declarative manifests, metadata-only tools, file-backed memory, deterministic retrieval |

The Agent never touches FFmpeg, credentials, arbitrary files, or Provider
APIs directly. All side effects flow through the existing Pipeline Tool
boundary inside the Utility process.

## Local enablement

Agent planning is available only when a text Provider profile is configured
and enabled. Without a Provider, the Agent surface shows "planning
unavailable" and Direct creation remains fully usable.

For offline development and E2E, a deterministic fixture runtime is gated
behind three simultaneous conditions:

1. Execution mode is `development` (never `packaged`)
2. `ONEPIX_E2E_TEST_MODE=1`
3. `ONEPIX_AGENT_CREATION_FIXTURE=1`

In `packaged` builds the fixture is ignored regardless of flags.

## Provider setup

Add an OpenAI-compatible text Provider profile in Settings, enter the
credential, enable it, and the Agent radio becomes active. The Agent
reuses the same Provider registry snapshot as Direct creation.

## Context

Attach local documents via the Add-context action. Context is ingested,
chunked, and retrieved deterministically. Remove context at any time;
deletion clears the document and its retrieval index. Context is
local-only and never leaves the device during planning.

## Plan review

After planning, the review shows mode, output, skill, steps, capabilities,
budget estimates, citations, warnings, and approval points. Revise,
Reject, or Approve-and-run. No modal, no chat transcript, no nested cards.

## Restart recovery

Agent sessions are persisted to the user-data directory. If the Utility
process crashes during planning, the session is recovered on restart.
A plan in `awaiting_approval` is replayed and revalidated; if stale, it
transitions to `stale` and can be revised.

## Direct-mode fallback

Direct creation is always available. If Agent planning is unavailable,
the segmented control switches to Direct and all Direct forms work
without interruption.

## Privacy limits

- Context scopes are explicit and user-controlled
- No raw credentials, paths, or model output in contracts or traces
- Production scans reject Agent SDK imports outside the runtime adapter
- Production scans reject execution authority outside the Utility process
- Skill manifests are declarative and must not contain executable code
