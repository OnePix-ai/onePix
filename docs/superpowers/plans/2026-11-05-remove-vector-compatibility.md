# Remove unused vector compatibility

**Goal:** Follow the explicit prerelease policy: remove the unused vector feature completely, including its old-settings and frozen-snapshot compatibility branches.

**Current contract:** No embedding capability, descriptor exception, default selection, snapshot-reader exception, registration skip, settings migration or public helper remains. The normal snapshot schema and digest validation apply uniformly. Remote vector IDs are excluded as unsupported catalog entries, not migrated into local models.

**Data boundary:** This is source-code cleanup. Do not inspect, clear or rewrite user settings, source documents or generated media. Unsupported saved data is rejected without silently migrating or overwriting its original file.

- [ ] Delete capability/schema/registry/template exceptions and return to a single current snapshot contract.
- [ ] Delete settings migration and obsolete successful-compatibility assertions.
- [ ] Add rejection regressions for unsupported descriptors/defaults and prove rejected files retain their bytes.
- [ ] Run affected provider/settings/host tests, strict TypeScript and desktop build, then integrate under the existing main/push authorization.

The smallest settings regressions first failed 3/3 because old data was still migrated and accepted. The smallest contract regressions separately reproduced acceptance of the old descriptor and frozen default. Full repository, E2E and packaging gates are omitted for this localized removal; no live model calls are needed.
