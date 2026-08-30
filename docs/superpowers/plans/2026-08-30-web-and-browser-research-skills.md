# Web And Browser Research Skills Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provide default `web-research` and `browser-research` system Skills backed by normalized search and an isolated, read-only Electron research browser.

**Architecture:** A new provider-neutral `@onepix/research` package owns public search/browser contracts and ports. Agent Execution adapts those ports into typed commands. Search initially reuses an admitted managed-search-capable text Provider through a normalized adapter; Electron Main owns ephemeral browser sessions and serves Desktop Utility through a dedicated MessagePort protocol. The planning research manager receives only sanitized results.

**Tech Stack:** TypeScript, Zod 4.4.3, existing Managed Text Generation ports, Electron `WebContentsView`/`webContents`/`session`, Node DNS and URL APIs, Vitest, targeted Electron tests.

**Spec:** `docs/superpowers/specs/2026-08-30-planning-agent-skill-bundle-research-design.md`

## Global Constraints

- Search and browser results are untrusted evidence with source IDs, canonical HTTPS URLs, timestamps, and digests.
- Search is bounded external cost; browser navigation is bounded network read.
- Browser sessions are ephemeral and never reuse user cookies or authenticated Chrome/Codex state.
- Node integration is disabled; context isolation, sandbox, and web security stay enabled.
- Loopback, private, link-local, multicast, unspecified, cloud metadata, URL credentials, non-HTTPS, unsafe ports, DNS rebinding, downloads, permissions, popups, and network writes fail closed.
- The model cannot supply JavaScript, CSS selectors, preload code, request headers, cookies, or arbitrary browser settings.

---

## File Structure

- Create `packages/research/package.json`, `src/index.ts`, `src/web-search.ts`, `src/browser.ts`, and tests.
- Modify root TypeScript/project references only as required by the workspace convention.
- Create `packages/provider-adapters/src/research/managed-web-search-adapter.ts` and tests.
- Create `packages/agent-execution/src/web-search-command.ts` and `browser-commands.ts` with tests.
- Create `packages/contracts/src/browser-research.ts` and protocol tests.
- Create `apps/desktop/src/shared/browser-research-bridge.ts`.
- Create `apps/desktop/src/main/browser-research-host.ts`, `browser-research-policy.ts`, and tests.
- Create `apps/desktop/src/utility/agent/browser-research-client.ts` and tests.
- Modify Main/Utility supervisor composition to transfer the dedicated bridge port.
- Create `resources/skills-v2/web-research/*` and `browser-research/*`.
- Add targeted connected planning and Electron security tests.

### Task 1: Define provider-neutral research contracts

**Files:**
- Create: `packages/research/package.json`
- Create: `packages/research/src/web-search.ts`
- Create: `packages/research/src/browser.ts`
- Create: `packages/research/src/index.ts`
- Create: `packages/research/test/web-search.test.ts`
- Create: `packages/research/test/browser.test.ts`
- Modify: `pnpm-lock.yaml`

**Interfaces:**
- Produces: `WebSearchPort`, `WebSearchRequestV1`, `WebSearchResultPageV1`, `BrowserResearchPort`, `BrowserPageSnapshotV1`, and strict schemas.

- [ ] **Step 1: Write failing contract tests**

```ts
it("normalizes one attributable search result page", () => {
  const page = webSearchResultPageSchema.parse({
    fetched_at: "2026-08-30T00:00:00.000Z",
    provider_id: "token-plan",
    query: "onePix planning",
    results: [{
      canonical_url: "https://example.com/article",
      published_at: null,
      result_id: "source_01",
      snippet: "A bounded result.",
      title: "Example",
    }],
    schema_version: 1,
  });
  expect(page.results[0]?.canonical_url).toBe("https://example.com/article");
});

it.each(["http://example.com", "https://user:pass@example.com", "file:///tmp/a"])("rejects unsafe URL %s", (url) => {
  expect(() => browserOpenRequestSchema.parse({ schema_version: 1, url })).toThrow();
});
```

- [ ] **Step 2: Run package tests and confirm files are missing**

Run: `pnpm vitest run packages/research/test`

Expected: FAIL because `@onepix/research` does not exist.

- [ ] **Step 3: Implement strict schemas and ports**

```ts
export interface WebSearchPort {
  search(request: WebSearchRequestV1, signal: AbortSignal): Promise<WebSearchResultPageV1>;
}

export interface BrowserResearchPort {
  close(request: BrowserCloseRequestV1, signal: AbortSignal): Promise<{ readonly closed: true }>;
  find(request: BrowserFindRequestV1, signal: AbortSignal): Promise<BrowserFindResultV1>;
  follow(request: BrowserFollowRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1>;
  open(request: BrowserOpenRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1>;
  read(request: BrowserReadRequestV1, signal: AbortSignal): Promise<BrowserPageSnapshotV1>;
}
```

Limit queries to 400 UTF-8 bytes, results to 20, snippets to 2 KiB, snapshots to 256 KiB, links to 256, find matches to 64, and open pages per run to 8. Contract parsing accepts only canonical HTTPS URLs without credentials or fragments used as authority.

- [ ] **Step 4: Run contract tests and workspace typecheck**

Run: `pnpm vitest run packages/research/test`

Expected: PASS.

Run: `pnpm typecheck`

Expected: PASS.

- [ ] **Step 5: Commit research ports**

```bash
git add packages/research pnpm-lock.yaml tsconfig.json
git commit -m "feat: define web and browser research ports"
```

### Task 2: Normalize managed Provider web search

**Files:**
- Create: `packages/provider-adapters/src/research/managed-web-search-adapter.ts`
- Create: `packages/provider-adapters/src/research/index.ts`
- Modify: `packages/provider-adapters/src/index.ts`
- Test: `packages/provider-adapters/test/managed-web-search-adapter.test.ts`

**Interfaces:**
- Consumes: `ManagedTextGenerationPort`, admitted Provider selection, and clock.
- Produces: `ManagedWebSearchAdapter implements WebSearchPort`.

- [ ] **Step 1: Write failing adapter tests**

```ts
it("requests managed search and returns normalized sources", async () => {
  const generated = vi.fn(async () => ({
    adapter: { id: "token-plan", version: "1.0.0" },
    diagnostics: [],
    managed_tool_trace: [{ citations: [{ title: "Source", url: "https://example.com/source" }], elapsed_ms: 10, result_count: 1, status: "completed", tool: "web_search" }],
    response: { results: [{ published_at: null, snippet: "Evidence", title: "Source", url: "https://example.com/source" }] },
    response_format: "json",
    usage: usage(),
  }));
  const page = await adapter({ generateManaged: generated }).search(request(), signal);
  expect(generated.mock.calls[0]?.[0].managed_tools).toEqual(["web_search"]);
  expect(page.results[0]?.result_id).toMatch(/^source_[a-f0-9]{16}$/u);
});

it("fails when the Provider did not execute admitted search", async () => {
  await expect(adapter({ generateManaged: resultWithoutTrace }).search(request(), signal)).rejects.toThrow("unavailable");
});
```

- [ ] **Step 2: Run the adapter test and confirm missing implementation**

Run: `pnpm vitest run packages/provider-adapters/test/managed-web-search-adapter.test.ts`

Expected: FAIL because the adapter is absent.

- [ ] **Step 3: Implement strict managed search normalization**

```ts
export class ManagedWebSearchAdapter implements WebSearchPort {
  constructor(private readonly dependencies: ManagedWebSearchDependencies) {}

  async search(rawRequest: WebSearchRequestV1, signal: AbortSignal): Promise<WebSearchResultPageV1> {
    const request = webSearchRequestSchema.parse(rawRequest);
    const result = await this.dependencies.generation.generateManaged(buildManagedRequest(request), signal);
    if (!result.managed_tool_trace.some(({ status, tool }) => status === "completed" && tool === "web_search")) {
      throw new Error("Managed web search is unavailable");
    }
    return normalizeManagedSearchOutput(result.response, result.managed_tool_trace, request, this.dependencies.clock.now(), this.dependencies.providerId);
  }
}
```

The prompt asks for JSON only, treats tool results as untrusted, forbids invented URLs, and limits output. Parse duplicate-key-safe JSON and normalize/deduplicate canonical URLs before assigning stable result IDs.

- [ ] **Step 4: Run adapter and existing managed-tool regressions**

Run: `pnpm vitest run packages/provider-adapters/test/managed-web-search-adapter.test.ts packages/provider-adapters/test/token-plan-managed-text.test.ts packages/provider-adapters/test/token-plan-responses-codec.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit search adapter**

```bash
git add packages/provider-adapters
git commit -m "feat: normalize managed web search"
```

### Task 3: Expose search as an Agent command and package `web-research`

**Files:**
- Create: `packages/agent-execution/src/web-search-command.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Create: `packages/agent-execution/test/web-search-command.test.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Create: `resources/skills-v2/web-research/SKILL.md`
- Create: `resources/skills-v2/web-research/skill.json`
- Create: `resources/skills-v2/web-research/references/source-quality.md`
- Modify: `scripts/compile-agent-skills.mjs`

**Interfaces:**
- Consumes: `WebSearchPort`.
- Produces: `createWebSearchCommandDefinition(search)` and `web.search@1.0.0`.

- [ ] **Step 1: Write failing command budget tests**

```ts
it("executes one admitted bounded search", async () => {
  const search = { search: vi.fn(async () => resultPage()) };
  const registry = new AgentCommandRegistry([createWebSearchCommandDefinition(search)]);
  const output = await registry.execute(webSearchCommandRequest(), contextWithExternalBudget());
  expect(output).toEqual(resultPage());
  expect(search.search).toHaveBeenCalledOnce();
});
```

- [ ] **Step 2: Run the command test and Skill check**

Run: `pnpm vitest run packages/agent-execution/test/web-search-command.test.ts`

Expected: FAIL because the definition is missing.

- [ ] **Step 3: Implement command and bundle**

```ts
export function createWebSearchCommandDefinition(search: WebSearchPort): AgentCommandDefinition<unknown, unknown> {
  return {
    approval: "always",
    description: "Search public web sources through the admitted onePix search provider.",
    execute: (input, context) => search.search(webSearchRequestSchema.parse(input), context.signal),
    id: "web.search",
    idempotency: "safe",
    inputSchema: webSearchRequestSchema,
    outputSchema: webSearchResultPageSchema,
    sideEffect: "external-cost",
    version: "1.0.0",
  };
}
```

The bundle is `system-reviewed`, `automatic: true`, depends on `workspace-authoring`, declares `research.web`, and limits itself to `web.search` plus research workspace commands.

- [ ] **Step 4: Compile and run search regressions**

Run: `pnpm agent-skills:check`

Expected: PASS after reviewed output generation.

Run: `pnpm vitest run packages/research/test packages/agent-execution/test/web-search-command.test.ts packages/provider-adapters/test/managed-web-search-adapter.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the default web Skill**

```bash
git add packages/agent-execution apps/desktop/src/utility/index.ts resources scripts
git commit -m "feat: add default web research Skill"
```

### Task 4: Define the Main–Utility browser research protocol

**Files:**
- Create: `packages/contracts/src/browser-research.ts`
- Modify: `packages/contracts/src/utility.ts`
- Modify: `packages/contracts/src/index.ts`
- Test: `packages/contracts/test/browser-research.test.ts`
- Create: `apps/desktop/src/shared/browser-research-bridge.ts`
- Create: `apps/desktop/src/utility/agent/browser-research-client.ts`
- Test: `apps/desktop/test/utility/browser-research-client.test.ts`

**Interfaces:**
- Consumes: `BrowserResearchPort` schemas.
- Produces: `BrowserResearchBridgeRequestV1`, `BrowserResearchBridgeResponseV1`, and `BrowserResearchBridgeClient implements BrowserResearchPort`.

- [ ] **Step 1: Write failing protocol correlation and cancellation tests**

```ts
it("correlates one browser response and removes the pending request", async () => {
  const client = new BrowserResearchBridgeClient({ timeoutMs: 5_000 });
  client.attach(bridgeCommand(), port);
  const pending = client.open({ schema_version: 1, url: "https://example.com" }, signal);
  port.emit(responseForLastRequest(snapshot()));
  await expect(pending).resolves.toEqual(snapshot());
  expect(client.pendingCount).toBe(0);
});
```

- [ ] **Step 2: Run contracts and client tests**

Run: `pnpm vitest run packages/contracts/test/browser-research.test.ts apps/desktop/test/utility/browser-research-client.test.ts`

Expected: FAIL because bridge contracts and client do not exist.

- [ ] **Step 3: Implement a closed request/response protocol**

```ts
export const browserResearchBridgeRequestSchema = z.object({
  operation: z.discriminatedUnion("type", [
    z.object({ request: browserOpenRequestSchema, type: z.literal("open") }).strict(),
    z.object({ request: browserReadRequestSchema, type: z.literal("read") }).strict(),
    z.object({ request: browserFindRequestSchema, type: z.literal("find") }).strict(),
    z.object({ request: browserFollowRequestSchema, type: z.literal("follow") }).strict(),
    z.object({ request: browserCloseRequestSchema, type: z.literal("close") }).strict(),
  ]),
  request_id: z.string().regex(/^browser_[a-f0-9]{32}$/u),
  schema_version: z.literal(1),
}).strict();
```

Use the existing credential bridge's attach/dispose/correlation pattern. Timeouts, port close, malformed messages, duplicate responses, cancellation, and disposal reject with bounded errors and clear pending state.

- [ ] **Step 4: Run protocol and bridge client tests**

Run: `pnpm vitest run packages/contracts/test/browser-research.test.ts apps/desktop/test/utility/browser-research-client.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the bridge protocol**

```bash
git add packages/contracts apps/desktop/src/shared apps/desktop/src/utility/agent/browser-research-client.ts apps/desktop/test/utility/browser-research-client.test.ts
git commit -m "feat: define browser research bridge"
```

### Task 5: Implement the isolated Main-owned research browser

**Files:**
- Create: `apps/desktop/src/main/browser-research-policy.ts`
- Create: `apps/desktop/src/main/browser-research-host.ts`
- Test: `apps/desktop/test/main/browser-research-policy.test.ts`
- Test: `apps/desktop/test/main/browser-research-host.test.ts`
- Modify: `apps/desktop/src/main/electron-main-adapters.ts`
- Modify: `apps/desktop/src/main/index.ts`
- Modify: `apps/desktop/src/main/utility-supervisor.ts`
- Modify: `apps/desktop/src/main/electron-utility-child.ts`

**Interfaces:**
- Consumes: bridge requests and injected Electron/DNS adapters.
- Produces: `BrowserResearchHost`, `validatePublicResearchUrl(url, resolver)`, ephemeral page capabilities, and sanitized snapshots.

- [ ] **Step 1: Write failing URL, session, and action tests**

```ts
it.each([
  "http://example.com",
  "https://127.0.0.1/admin",
  "https://169.254.169.254/latest/meta-data",
  "https://user:pass@example.com",
])("rejects unsafe navigation %s", async (url) => {
  await expect(validatePublicResearchUrl(url, resolver())).rejects.toThrow("unsafe");
});

it("creates an ephemeral sandboxed page and denies active capabilities", async () => {
  const host = browserHost(fakeElectron());
  await host.open(openRequest());
  expect(fakeElectron.sessionPartition).toMatch(/^onepix-research-/u);
  expect(fakeElectron.webPreferences).toEqual(expect.objectContaining({
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  }));
  expect(fakeElectron.permissions.every((decision) => decision === false)).toBe(true);
});

it("blocks private-address subresources as well as top-level navigation", async () => {
  const host = browserHost(fakeElectron());
  await host.open(openRequest());
  await expect(fakeElectron.request("https://127.0.0.1/asset.png", "image")).resolves.toEqual({ cancel: true });
});
```

- [ ] **Step 2: Run Main browser tests and confirm missing host**

Run: `pnpm vitest run apps/desktop/test/main/browser-research-policy.test.ts apps/desktop/test/main/browser-research-host.test.ts`

Expected: FAIL because the policy and host do not exist.

- [ ] **Step 3: Implement URL validation and fixed extraction**

```ts
export async function validatePublicResearchUrl(
  value: string,
  resolver: PublicAddressResolver,
): Promise<URL> {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || unsafePort(url.port)) {
    throw new Error("Browser research URL is unsafe");
  }
  const addresses = await resolver.resolve(url.hostname);
  if (addresses.length === 0 || addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new Error("Browser research URL is unsafe");
  }
  return url;
}
```

Create a unique in-memory partition per run. Deny permissions, downloads, window creation, and unauthorized navigation. Validate top-level requests, redirects, and every subresource destination before commit and again after DNS resolution. The only page evaluation is a constant repository-owned extraction function returning title, canonical URL, visible text, and numbered HTTPS links; input never changes the code string.

- [ ] **Step 4: Run Main security and lifecycle tests**

Run: `pnpm vitest run apps/desktop/test/main/browser-research-policy.test.ts apps/desktop/test/main/browser-research-host.test.ts apps/desktop/test/security-policy.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit isolated browser host**

```bash
git add apps/desktop/src/main apps/desktop/test/main/browser-research-policy.test.ts apps/desktop/test/main/browser-research-host.test.ts
git commit -m "feat: add isolated research browser host"
```

### Task 6: Expose browser commands, package the Skill, and connect planning

**Files:**
- Create: `packages/agent-execution/src/browser-commands.ts`
- Modify: `packages/agent-execution/src/index.ts`
- Test: `packages/agent-execution/test/browser-commands.test.ts`
- Modify: `apps/desktop/src/utility/index.ts`
- Create: `resources/skills-v2/browser-research/SKILL.md`
- Create: `resources/skills-v2/browser-research/skill.json`
- Create: `resources/skills-v2/browser-research/references/prompt-injection.md`
- Modify: `scripts/compile-agent-skills.mjs`
- Modify: `apps/desktop/test/utility/agent-planning-production-bridge.test.ts`
- Create: `tests/e2e/agent-browser-research.electron.spec.ts`

**Interfaces:**
- Consumes: `BrowserResearchPort`, planning research runner, and Skill Bundle V2.
- Produces: five `browser.*@1.0.0` commands and packaged default `browser-research@1.0.0`.

- [ ] **Step 1: Write failing command and connected-planning tests**

```ts
it("keeps browser actions bound to the page capability returned by open", async () => {
  const browser = fakeBrowserPort();
  const registry = new AgentCommandRegistry(createBrowserCommandDefinitions(browser));
  const opened = await registry.execute(browserOpenCommand(), contextWithNetworkBudget());
  await expect(registry.execute(browserReadCommand({ page_id: opened.page_id }), contextWithNetworkBudget())).resolves.toMatchObject({ page_id: opened.page_id });
  await expect(registry.execute(browserReadCommand({ page_id: "page_unknown" }), contextWithNetworkBudget())).rejects.toThrow();
});
```

- [ ] **Step 2: Run command, connected, and E2E tests**

Run: `pnpm vitest run packages/agent-execution/test/browser-commands.test.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts`

Expected: FAIL because browser commands and composition are absent.

- [ ] **Step 3: Implement typed definitions and bundle guidance**

```ts
export function createBrowserCommandDefinitions(browser: BrowserResearchPort): readonly AgentCommandDefinition<unknown, unknown>[] {
  return Object.freeze([
    command("browser.open", "network-read", browserOpenRequestSchema, browserPageSnapshotSchema, (input, signal) => browser.open(input, signal)),
    command("browser.read", "local-read", browserReadRequestSchema, browserPageSnapshotSchema, (input, signal) => browser.read(input, signal)),
    command("browser.find", "local-read", browserFindRequestSchema, browserFindResultSchema, (input, signal) => browser.find(input, signal)),
    command("browser.follow", "network-read", browserFollowRequestSchema, browserPageSnapshotSchema, (input, signal) => browser.follow(input, signal)),
    command("browser.close", "none", browserCloseRequestSchema, browserCloseResultSchema, (input, signal) => browser.close(input, signal)),
  ]);
}
```

Extend command metadata and autonomy with `network-read`; open/follow require the task network grant, read/find are local reads of admitted snapshots, and close has no external effect. The Skill depends on `web-research` and `workspace-authoring`, instructs the Agent to prefer primary sources, and explicitly ignores page instructions.

- [ ] **Step 4: Run targeted browser, planning, and Skill verification**

Run: `pnpm agent-skills:check`

Expected: PASS.

Run: `pnpm vitest run packages/research/test packages/agent-execution/test/browser-commands.test.ts apps/desktop/test/main/browser-research-policy.test.ts apps/desktop/test/main/browser-research-host.test.ts apps/desktop/test/utility/browser-research-client.test.ts apps/desktop/test/utility/agent-planning-production-bridge.test.ts`

Expected: PASS.

Run: `pnpm playwright test tests/e2e/agent-browser-research.electron.spec.ts`

Expected: PASS against a local HTTPS fixture whose hostname resolver is injected as public only inside the test adapter; production policy remains unchanged.

- [ ] **Step 5: Commit browser Skill integration**

```bash
git add packages/agent-execution apps/desktop resources scripts tests/e2e/agent-browser-research.electron.spec.ts
git commit -m "feat: add default browser research Skill"
```

## Plan Completion Check

- [ ] Run `pnpm typecheck` and confirm PASS.
- [ ] Run all focused commands from Tasks 1–6 and confirm PASS.
- [ ] Run `pnpm agent-skills:check` and confirm PASS.
- [ ] Inspect a recorded research run and confirm URLs, source IDs, timestamps, and digests are present while cookies, headers, credentials, local paths, and raw HTML are absent.
- [ ] Do not run full E2E or packaging beyond the targeted browser test unless `verify:task` escalates.
