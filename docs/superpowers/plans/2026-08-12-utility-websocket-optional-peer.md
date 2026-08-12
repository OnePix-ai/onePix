# Utility WebSocket Optional-Peer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a clean onePix installation start its Electron Utility process without installing the optional native `ws` acceleration peers.

**Architecture:** Keep `ws` bundled in the Utility. The Electron Vite Main configuration will define the two `WS_NO_*` flags and resolve only the exact reviewed optional peer IDs to a build-only inert module, preserving `ws`'s built-in JavaScript/Node fallback. A focused contract will bundle and execute a real `ws` entry with the same config, and integration verification will launch the real Utility process until its strict `health.ready` event.

**Tech Stack:** TypeScript 7, Vite 7, electron-vite 5, Vitest 4, Electron 43, `ws` 8.21.

## Global Constraints

- Product-facing identity remains exactly `onePix` / `一素` / `@onepix/*`.
- Do not add `bufferutil` or `utf-8-validate` as dependencies.
- Do not externalize `ws` or change packaged dependency ownership.
- Do not relax protocol-root, Utility readiness, package-verification, or Renderer boundaries.
- The reviewed optional peer set is exactly `bufferutil` and `utf-8-validate`.
- Preserve strict TypeScript and test-first development.

---

### Task 1: Preserve the Utility WebSocket JavaScript fallback

**Files:**
- Create: `apps/desktop/src/build/ws-optional-peer-shim.ts`
- Modify: `apps/desktop/electron.vite.config.ts`
- Create: `tests/contract/utility-websocket-build.contract.test.ts`

**Interfaces:**
- Consumes: the exported Electron Vite config object and Vite's `build()` API.
- Produces: Main-build definitions for `process.env.WS_NO_BUFFER_UTIL` and `process.env.WS_NO_UTF_8_VALIDATE`, plus exact aliases for `bufferutil` and `utf-8-validate` to the inert build shim.

- [ ] **Step 1: Write the failing real-bundle contract**

Create a temporary entry that imports `ws`, bundles it through Vite using the Main config's `define` and `resolve` values, imports the generated ESM bundle, and asserts that the `WebSocket` constructor loads without either optional peer installed. Also assert that the config exposes exactly the two reviewed aliases and both `WS_NO_*` definitions.

```ts
expect(optionalPeerAliases).toEqual([
  ["bufferutil", shimPath],
  ["utf-8-validate", shimPath],
]);
expect(main.define).toMatchObject({
  "process.env.WS_NO_BUFFER_UTIL": JSON.stringify("1"),
  "process.env.WS_NO_UTF_8_VALIDATE": JSON.stringify("1"),
});
await expect(import(pathToFileURL(bundlePath).href)).resolves.toMatchObject({
  default: "function",
});
```

- [ ] **Step 2: Run the contract and verify RED**

Run:

```bash
./node_modules/.bin/vitest run tests/contract/utility-websocket-build.contract.test.ts
```

Expected: FAIL because the Main config has neither the two definitions nor the exact aliases, and the generated bundle contains the missing-optional-peer throw.

- [ ] **Step 3: Implement the exact build-only fallback**

Create an inert shim with no native behavior:

```ts
const unavailableOptionalAcceleration = Object.freeze({});
export default unavailableOptionalAcceleration;
```

Add the two exact aliases and compile-time environment values to `main` in `electron.vite.config.ts`. Do not add wildcard matching, dependency changes, or `ws` externalization.

- [ ] **Step 4: Run focused GREEN verification**

Run:

```bash
./node_modules/.bin/vitest run tests/contract/utility-websocket-build.contract.test.ts tests/contract/provider-core-package.contract.test.ts apps/desktop/test/utility-edge-speech-websocket.test.ts
pnpm typecheck
```

Expected: all focused tests pass and TypeScript exits 0.

- [ ] **Step 5: Build and verify the real Utility process**

Run:

```bash
pnpm --filter @onepix/desktop build
```

Then launch a temporary Electron probe that calls `utilityProcess.fork()` with:

```text
apps/desktop/out/main/utility.js
<temporary-user-data-root>
resources
development
```

Expected: the first terminal Utility event is strict `health.ready` with `request_id: "utility_startup"`; neither optional-peer error appears on stderr.

- [ ] **Step 6: Verify the actual development command**

Run `pnpm dev` in a PTY and wait past the five-second Utility readiness boundary.

Expected: Electron remains running; output contains neither `Invalid protocol root`, `Utility readiness timed out`, nor `Could not resolve "bufferutil"`. Stop only the verification instance afterward.

- [ ] **Step 7: Final verification and commit**

Run:

```bash
git diff --check
git status --short
```

Commit only the shim, config, and focused contract:

```bash
git add apps/desktop/src/build/ws-optional-peer-shim.ts apps/desktop/electron.vite.config.ts tests/contract/utility-websocket-build.contract.test.ts
git commit -m "fix: preserve utility websocket fallback"
```
