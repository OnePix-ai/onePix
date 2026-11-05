# Remove unused realtime speech

**Goal:** Remove the unused realtime speech model integration and settings, while retaining normal speech synthesis and transcription.

**Scope:** Current model capability schemas, defaults, registry ports, Token Plan realtime protocol/adapter/socket, native composition, renderer/IPC settings, model discovery, and obsolete dedicated verification commands. No compatibility bridge, source-file deletion or user-data reset.

## Tasks

- [x] Prove current contracts reject realtime capability/defaults and remove the dedicated port and resolver.
- [x] Remove Token Plan realtime models, protocol, adapter/codec and native socket composition; retain TTS/ASR (including ASR WebSocket transports).
- [x] Skip unsupported realtime/embedding model families in provider discovery, including configured discovery hints, rather than inferring text capability or exposing pending choices.
- [x] Remove global model settings, translations and IPC/default projections for realtime speech; preserve the six used model capabilities and Agent planning.
- [x] Retire dedicated realtime test/gate scripts, retaining relevant security/correctness coverage and current speech/transcription checks.
- [x] Run affected regressions, strict TypeScript and desktop build; review combined changes.

Integration follows the standing commit/main merge/push authorization after verification.

Full repository/E2E/release/native Skill evidence gates and packaging are omitted. This removal has direct contract, provider and host regressions; full native Skill trials are unrelated and expensive.

## Verification

- Contracts/registry: 5 files, 203 tests (`/private/tmp/onepix-realtime-contracts-registry-final.log`).
- Token Plan TTS/ASR/text/image/vision/video and catalog: 10 files, 240 tests (implementer output). An existing video recovery test omitted the current required request digest; its fixture now hashes the same parsed original request, with a missing-digest rejection test. Runtime authority was unchanged.
- Native composition, credentials, usage, retained Ark ASR WebSocket and source inventories: 7 files, 102 tests (`/private/tmp/onepix-remove-realtime-native-final-tests.log`); targeted Agent defaults projection: 1 test (`/private/tmp/onepix-remove-realtime-agent-defaults-green.log`).
- Settings, catalog discovery and current IPC: 6 files, 237 tests (`/private/tmp/onepix-remove-realtime-settings-catalog-green.log`).
- Unsupported saved configuration rejection/source preservation: 6 tests (`/private/tmp/onepix-remove-realtime-storage.log`). No migration or file rewrite on rejection.
- Final provider host rerun after the shared discovery filter: 53 tests (`/private/tmp/onepix-remove-realtime-host-final.log`).
- Strict TypeScript exit 0 (`/private/tmp/onepix-remove-realtime-types-final.log`); desktop build exit 0 (`/private/tmp/onepix-remove-realtime-build.log`).
- Completion audit smoke PASS (`/private/tmp/onepix-remove-realtime-audit-final.log`); independent review found no actionable P1/P2. Operative source/command scans found no realtime port, protocol, setting or socket references. The retained catalog exclusion policy contains the unsupported name.

These are development regressions, not Candidate or trusted release evidence. User source files, generated media, provider credentials and task records were not modified.
