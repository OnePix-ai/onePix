# Utility WebSocket Optional-Peer Design

## Problem

The Electron Utility bundle includes `ws`, whose optional native acceleration
peers are `bufferutil` and `utf-8-validate`. A clean installation does not
install either optional peer. Vite currently converts each missing optional
peer into a top-level throwing placeholder in `out/main/utility.js`, so the
Utility process exits before sending `health.ready`. The Main process then
reports the secondary symptom `Utility readiness timed out`.

## Design

Keep `ws` bundled with the Utility and preserve its built-in JavaScript/Node
fallback. The desktop build will resolve only the two reviewed optional peer
module IDs to inert modules and define the corresponding `WS_NO_*` environment
flags for the bundle. This prevents `ws` from attempting to load native
acceleration while leaving its WebSocket API and transport behavior unchanged.

The reviewed module set is exact: `bufferutil` and `utf-8-validate`. Other
missing imports remain build or runtime failures. No native dependency, dynamic
module lookup, or broader externalization is introduced.

## Verification

Add a build contract that produces the real Utility bundle without either
optional peer and proves that loading it in an Electron Utility process reaches
the strict `health.ready` event instead of throwing. The contract also locks the
exact reviewed module IDs so an unrelated missing dependency cannot silently use
the fallback.

After the focused contract passes, run the desktop build and an actual
`pnpm dev` startup probe. Startup must pass protocol-root validation and Utility
readiness. The existing `punycode` deprecation warning is outside this change
because it does not terminate startup.

The development readiness wait is bounded at 20 seconds, matching the reviewed
release maximum launch budget, because a real development Utility cold start
loads the unoptimized workspace bundle and takes more than 5 seconds. Packaged
startup retains its existing 5-second wait. Both modes still require the strict
`health.ready` event and still reject timeout or initialization failure.

## Non-goals

- Do not add `bufferutil` or `utf-8-validate` as dependencies.
- Do not externalize `ws` or change packaged dependency ownership.
- Do not relax protocol-root, the strict Utility readiness signal, or
  package-verification policy.
- Do not change WebSocket request, authentication, or provider behavior.
