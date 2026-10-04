# External Search Connectors And Browser Handoff Design

**Status:** Approved in chat on 2026-08-31

## 1. Summary

onePix will add Exa and Tavily as user-configured search connectors that do not
depend on the selected model Provider. Each connector is represented by a
reviewed Skill Bundle V2, but its API key, network authority, provider adapter,
and runtime availability remain enforced by onePix-owned services rather than
Skill text. The planning Agent continues to call the provider-neutral
`web.search@1.0.0` command and receives the existing normalized, attributable
result contract.

The isolated research browser will gain an explicit human handoff. Automated
research remains hidden and read-only by default. When authentication is
required, the planning run pauses, the conversation presents a bounded user
action, and onePix can show the same ephemeral research page in a dedicated
window. After the user completes login and confirms continuation, onePix hides
the interactive surface, captures a sanitized snapshot, and resumes the same
persisted planning run. Passwords, form values, cookies, and browser storage are
never exposed to the Agent or Renderer.

## 2. Goals

- Let users enable Exa, Tavily, or both with their own API keys.
- Make external search usable even when the planning model does not support a
  Provider-managed `web_search` tool.
- Preserve one provider-neutral search command and normalized result schema.
- Encrypt search API keys at rest and keep them out of Renderer state, Agent
  context, logs, traces, settings JSON, and Skill bundle contents.
- Bind every search call to enabled connector Skills, exact network hosts,
  credential slots, task approval, cost budget, and a frozen provider order.
- Add a visible, task-scoped research browser for user authentication without
  granting the Agent arbitrary interaction authority.
- Pause and resume the same planning conversation around user login.
- Preserve the deterministic Pipeline boundary and JSON task-artifact authority.

## 3. Non-goals

- No Google, Bing, Serper, or general custom search endpoint in this change.
- No model-visible API keys, raw Provider responses, cookies, password values,
  authentication headers, or browser storage.
- No reuse of Chrome, Safari, system-browser, or other application sessions.
- No cross-task or cross-restart persistence of authenticated browser sessions.
- No Agent-controlled typing, clicking, selector execution, arbitrary page
  JavaScript, download, upload, purchase, or account mutation.
- No silent fallback after authentication, authorization, invalid-request,
  quota, or billing failures.
- No arbitrary network host declared by a user-authored Skill.

## 4. Current-State Audit

onePix already defines `WebSearchPort`, `web.search@1.0.0`, normalized search
results, a Provider-managed search adapter, an isolated Electron research page,
browser commands, and `web-research`/`browser-research` Skill Bundles. The
current search implementation requires a planning model whose Provider supports
the managed `web_search` tool. Exa and Tavily do not have settings, encrypted
credentials, adapters, capability projection, or command composition.

The current research `WebContentsView` is not attached to a visible window. Its
ephemeral session denies permissions, downloads, popups, and user navigation;
the browser contract has no user-action or resume state. The public Agent
session contract also has no `awaiting_user_action` status.

Skill Bundle V2 already declares `credential_slots` and `network_hosts`, but
those declarations are not yet bound to runtime credential availability and
network adapters. Connector Skills must not be treated as sufficient authority
until this binding is implemented.

The registered research command references also need to be composed into the
planning research execution loop. Merely listing `web.search` and browser
commands in the Skill catalog does not make them executable by the current
deterministic Pipeline-start worker.

## 5. Considered Approaches

### 5.1 Add Exa and Tavily as model Providers

This would reuse some Provider UI and credential storage, but it incorrectly
couples search availability to model selection and forces non-model services
into model capability catalogs. It is rejected.

### 5.2 Give each connector a separate model-facing command

Commands such as `exa.search` and `tavily.search` make provider choice explicit,
but duplicate schemas, source normalization, prompts, approvals, and Agent
reasoning. They also encourage Provider-specific planning artifacts. It is not
the default architecture.

### 5.3 Recommended: connector Skills plus one search dispatcher

Keep `web.search@1.0.0` as the only search command. Package Exa and Tavily as
connector Skill Bundles whose manifests declare exact credential slots and
network hosts. Freeze the enabled provider order into each research run and bind
the generic command to a onePix dispatcher. This preserves provider-neutral
artifacts while allowing independent credentials, enablement, fallback, and
auditing.

## 6. Search Configuration And Credential Boundary

### 6.1 Public configuration

Settings gains a separate **Search services** section containing Exa and
Tavily cards. Each card exposes:

- enabled or disabled state;
- whether an API key is configured;
- masked replacement and remove actions;
- a connection test;
- primary provider selection when both are enabled; and
- a link to the provider's official API-key page.

The public settings snapshot contains only provider ID, enabled state, priority,
configured boolean, and last bounded test result. It never contains a key,
credential reference, endpoint override, raw error body, usage payload, or
account data.

Provider order is explicit and deterministic. Enabling the first connector
makes it primary. Enabling a second connector preserves the existing primary
unless the user changes it. Disabling the primary promotes the remaining
enabled connector. At least one configured connector is required before search
capability is advertised.

### 6.2 Secret persistence

Search credentials use Electron `safeStorage` through a dedicated encrypted
credential bundle. The ordinary settings JSON stores no secret. Writes are
serialized and atomic; corrupt or undecryptable credential storage fails
closed. The Renderer can replace or remove a key but cannot read one back.

The credential record is keyed by a fixed connector ID and exact credential
slot:

| Connector | Credential slot | Authentication |
|---|---|---|
| Exa | `exa.api-key` | `x-api-key` header |
| Tavily | `tavily.api-key` | `Authorization: Bearer` header |

Search adapters execute behind a narrow Main-owned bridge so credentials do not
enter Agent context or the general Utility command payload. The bridge accepts
only the versioned `WebSearchRequestV1` shape plus a frozen admitted-provider
set and returns only `WebSearchResultPageV1` or a bounded error code.

## 7. Search Adapters And Dispatch

### 7.1 Exa

The Exa adapter calls `POST https://api.exa.ai/search` using the documented
`x-api-key` header. It requests no more than the admitted result count and
normalizes title, canonical HTTPS URL, text/highlight snippet, and published
date. The adapter ignores output fields that do not map to the onePix contract.

Reference: `https://exa.ai/docs/reference/search`.

### 7.2 Tavily

The Tavily adapter calls `POST https://api.tavily.com/search` using the
documented Bearer token. It defaults to `basic` depth, disables generated
answers, raw content, and images, and caps `max_results` to the admitted request.
The adapter maps title, canonical HTTPS URL, content snippet, and published date.

Reference: `https://docs.tavily.com/documentation/api-reference/endpoint/search`.

### 7.3 Shared normalization

Both adapters:

- parse strict bounded response schemas;
- accept only canonical public HTTPS result URLs;
- remove URL fragments and duplicates;
- truncate bounded UTF-8 fields before contract parsing;
- generate stable source IDs from canonical URLs;
- generate a page digest from normalized output;
- report the actual connector in `provider_id`;
- honor cancellation and a fixed timeout; and
- never return raw response bodies or provider error text.

### 7.4 Fallback policy

The dispatcher tries providers in the order frozen at planning-run admission.
It may try the next admitted connector only after a network timeout, connection
failure, upstream `5xx`, or rate-limit response. It must not fall back after an
invalid key, forbidden request, malformed request, quota/billing failure,
schema-invalid response, unsafe URL, cancellation, or budget exhaustion.

Each attempt consumes one external-call budget entry and is recorded with the
connector ID and bounded outcome. A successful fallback result identifies the
connector that actually produced it. The Agent does not receive rejected raw
results or secret-bearing diagnostics.

## 8. Connector Skill Bundles

Add two reviewed system bundles:

```text
resources/skills-v2/exa-search-connector/
resources/skills-v2/tavily-search-connector/
```

Each bundle contains `SKILL.md`, `skill.json`, and a short provider reference.
Both depend on `web.search@1.0.0`, produce `research-dossier`, and remain
non-scripted. Their machine permissions differ:

| Skill | Capability | Credential slot | Network host |
|---|---|---|---|
| `exa-search-connector` | `research.search.exa` | `exa.api-key` | `api.exa.ai` |
| `tavily-search-connector` | `research.search.tavily` | `tavily.api-key` | `api.tavily.com` |

The existing `web-research` Skill remains provider-neutral and owns query/source
quality guidance. Connector Skills supply availability and exact authority, not
general research instructions.

At planning admission, onePix resolves configured connectors into an immutable
capability snapshot. Only enabled connectors with configured credentials can be
selected. The selected bundle digests, provider order, credential-slot names,
network hosts, and `web.search` command reference enter the run grant. Changing
settings during a run does not broaden that grant; removing or disabling a
connector causes the next call to fail closed or use only an already-admitted
fallback whose credential remains configured.

External connector availability replaces the current assumption that research
Skills require a model-managed `web_search` tool. A run may use model-managed
search, external connectors, or both, but every admitted implementation must
produce the same normalized port result and trace.

## 9. Planning Research Execution

onePix owns the iterative research loop. The model receives Skill guidance,
strict command metadata, prior bounded observations, and artifact schemas. It
returns one structured decision at a time. A manager validates the selected
Skill set, command, task grant, network/credential binding, budget, and approval
before executing `web.search` or a browser command.

Research execution is integrated before final video planning:

```text
goal/context
  -> select Skills and freeze search capability
  -> iterative search/browser research
  -> verified research dossier and creative artifacts
  -> final deterministic generation plan
  -> existing review and Pipeline approval
```

The command loop persists after every accepted decision, observation, artifact,
and user-action transition. Final planning can cite only admitted source IDs and
artifact digests. Goals that do not require external research retain the current
single-plan path.

## 10. Interactive Browser Handoff

### 10.1 Default automated mode

The current hidden research page remains the default. It uses a task-scoped,
non-persistent partition with Node integration disabled, context isolation,
sandbox, web security, permission denial, download denial, popup denial, fixed
extraction, and public-HTTPS network policy.

The fixed extractor may add a non-secret interaction hint when a page presents
an authentication form or equivalent login affordance. It returns only the hint
kind, page title, and canonical origin; it never returns input values, field
names that contain user data, cookies, local storage, or request headers. The
Agent may request a handoff based on this hint or on inaccessible source
content, but cannot make the page interactive by itself without the user-action
transition.

### 10.2 User-action contract

Add a versioned public action:

```ts
interface AgentBrowserUserActionV1 {
  readonly action_id: string;
  readonly kind: "browser-authentication";
  readonly origin: string;
  readonly page_title: string;
  readonly schema_version: 1;
}
```

An internal action additionally binds the opaque browser page capability,
planning run, owner token, expiry, and Skill grant. The public Agent session
adds `awaiting_user_action` and exposes only the sanitized public action.

The conversation renders an Agent message explaining that login is required,
the exact visible origin, and two actions:

- **Open research browser**: show or focus the task's onePix browser window;
- **I've completed login, continue**: capture a fresh sanitized snapshot and
  resume the same planning run.

Cancel remains available. Closing the browser window does not implicitly
complete or cancel the action; the user can reopen it.

### 10.3 Visible research window

Electron Main owns a dedicated window that attaches the same isolated page and
session already bound to the action. The window shows a trusted onePix chrome
containing the current HTTPS origin, an ephemeral-session notice, and completion
guidance. Remote content never receives Node or preload authority.

During handoff, the user may interact with the remote page and complete
same-window HTTPS authentication flows. Every request and navigation remains
subject to the public-network policy. Downloads, uploads through onePix APIs,
permission prompts, external protocols, popups, and new windows remain denied.
Sites that require a popup-only OAuth flow receive a clear unsupported-login
message rather than weakened isolation.

The temporary session retains cookies only for the current browser capability.
When the page closes, the task completes/cancels, the action expires, or the app
shuts down, the window is destroyed and storage is cleared.

### 10.4 Resume and restart behavior

The complete action validates owner token, session revision, action ID, expiry,
page capability, and current `awaiting_user_action` status. It then hides the
interactive surface, extracts a bounded snapshot, records a user-action receipt,
and resumes the manager loop with that observation.

Browser processes and authenticated sessions are not recoverable after an app
restart. A persisted waiting action becomes an interrupted action with a public
explanation; the user may restart planning, but onePix never claims that a stale
login session was restored.

## 11. Error Handling

Public search error codes distinguish unavailable configuration, invalid
credential, forbidden, rate-limited, quota/billing, timeout, upstream failure,
invalid response, unsafe result URL, cancellation, and exhausted budget. UI copy
may recommend a specific settings action but must not include provider response
text.

Browser user-action errors distinguish expired action, wrong owner, missing
page, unsupported login flow, unsafe navigation, extraction failure, and
interrupted session. All fail closed. Retry creates a new bounded operation; it
does not reuse a failed command ID.

Secret-bearing field names and values are rejected by shared safe-JSON and
logging policies. Tests must scan serialized settings, public contracts,
activities, traces, and errors for fixture keys and cookies.

## 12. UI And Localization

Add localized Chinese and English copy for:

- Search services heading and explanation;
- Exa/Tavily configured, enabled, primary, test, save, replace, and remove
  states;
- search errors without raw provider data;
- browser authentication requested, origin warning, ephemeral session notice,
  open, reopen, continue, expired, unsupported, and cancelled states.

The settings cards follow the existing responsive settings surface and operation
locking patterns. Password inputs are never populated from stored credentials.
The Agent conversation action is keyboard accessible and remains associated
with the exact conversation turn and session owner.

## 13. Testing And Verification

Use test-first development and fake transports. Automated tests must not call
real Exa/Tavily APIs or require real credentials.

Required coverage:

- strict search settings and credential ingress;
- safeStorage encryption, replacement, removal, corruption, and serialization;
- Renderer/preload/Main IPC boundaries and secret redaction;
- Exa request authentication, bounded payload, normalization, cancellation,
  and error mapping;
- Tavily request authentication, basic-depth defaults, normalization,
  cancellation, and error mapping;
- deterministic provider order and permitted/non-permitted fallback cases;
- runtime binding of connector Skill, credential slot, host, command, and task
  grant;
- research availability without model-managed search;
- Skill compiler/package inventory and disabled-connector exclusion;
- hidden browser defaults and interaction-hint redaction;
- visible-window isolation, navigation policy, storage cleanup, and popup/
  download denial;
- Agent session `awaiting_user_action` transitions, owner/revision checks,
  open/reopen/complete/cancel behavior, and same-run continuation;
- restart interruption rather than false browser recovery;
- localized settings and conversation UI states;
- connected planning research that searches, requests login, resumes, produces
  cited artifacts, and reaches final plan review.

After the final code change, run `pnpm verify:task` once as required by the
repository guide. Full E2E, packaging, release hardening, performance,
stability, and supply-chain evidence gates remain omitted unless the task
verifier escalates or a changed package policy requires a focused packaging
check.

## 14. Delivery

Implementation is complete only when both connectors are configurable and
usable by a planning Agent without model-managed search, the browser can pause
for a task-scoped manual login and resume the same conversation, all required
focused tests and `pnpm verify:task` pass after the last code change, and the
completed branch is merged into `main` and pushed to `origin/main`.
