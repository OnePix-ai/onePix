# Remove unused vector compatibility

**Goal:** Follow the explicit prerelease policy: remove the unused vector feature completely, including its old-settings and frozen-snapshot compatibility branches.

**Current contract:** No embedding capability, descriptor exception, default selection, snapshot-reader exception, registration skip, settings migration or public helper remains. The normal snapshot schema and digest validation apply uniformly. Remote vector IDs are excluded as unsupported catalog entries, not migrated into local models.

**Data boundary:** This is source-code cleanup. Do not inspect, clear or rewrite user settings, source documents or generated media. Unsupported saved data is rejected without silently migrating or overwriting its original file.

- [x] Delete capability/schema/registry/template exceptions and return to a single current snapshot contract.
- [x] Delete settings migration and obsolete successful-compatibility assertions.
- [x] Add rejection regressions for unsupported descriptors/defaults and prove rejected files retain their bytes.
- [x] Run affected provider/settings/host tests, strict TypeScript and desktop build. Integration uses the existing main/push authorization after verification.

The smallest settings regressions first failed 3/3 because old data was still migrated and accepted. The smallest contract regressions separately reproduced acceptance of the old descriptor and frozen default. Full repository, E2E and packaging gates are omitted for this localized removal; no live model calls are needed.

Final merged-tree verification: 10 directly affected files, 250 tests passed (`/private/tmp/onepix-remove-vector-compat-merged-tests.log`); strict TypeScript and desktop build exited 0 (`/private/tmp/onepix-remove-vector-compat-merged-types.log`, `/private/tmp/onepix-remove-vector-compat-merged-build.log`). Independent source review was clean. Main had advanced with other dialogue/provider work; the only merge conflict was test imports, resolved by retaining the new main tests' required imports while keeping the obsolete vector test deleted. These are development checks, not release evidence.
