# M3 Completion Audit

- Candidate: `f979e9f6f833101b30164dadc4a366a29637b7df`
- Technical status: **TECHNICAL_INCOMPLETE**
- Release status: **BLOCKED_FOR_RELEASE**
- Release status can change only after a versioned legal-approval evidence format is implemented.
- PASS requires one GitHub OIDC certificate to cross-bind the fixed workflow/source/run/event identity plus API confirmation of the candidate and completed successful hosted producer job/gate step; the run must be in_progress/null during same-run audit or completed/success afterward.

| DoD | Gate | Command | Timestamp | Target | Result | Evidence |
|---|---|---|---|---|---|---|
| 1,9 | check | `pnpm check` | NOT_AVAILABLE | local | MISSING | `test-results/m3/check.json` |
| 9 | build | `pnpm build` | NOT_AVAILABLE | local | MISSING | `test-results/m3/build.json` |
| 9 | test-m2 | `pnpm test:m2` | NOT_AVAILABLE | local | MISSING | `test-results/m3/test-m2.json` |
| 9 | test-m2-coverage | `pnpm test:m2:coverage` | NOT_AVAILABLE | local | MISSING | `test-results/m3/test-m2-coverage.json` |
| 1,3,4,5,6 | test-m3 | `pnpm test:m3` | NOT_AVAILABLE | local | MISSING | `test-results/m3/test-m3.json` |
| 2,6,9 | renderer-layout | `pnpm test:renderer-layout` | NOT_AVAILABLE | local | MISSING | `test-results/m3/renderer-layout.json` |
| 6,9 | electron-e2e | `pnpm test:e2e` | NOT_AVAILABLE | local | MISSING | `test-results/m3/electron-e2e.json` |
| 2 | visual-macos | `pnpm test:m3:visual` | NOT_AVAILABLE | darwin-x64 | MISSING | `test-results/m3/visual-macos.json` |
| 2 | visual-windows | `pnpm test:m3:visual` | NOT_AVAILABLE | win32-x64 | MISSING | `test-results/m3/visual-windows.json` |
| 7,9 | package-darwin-x64 | `node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release` | NOT_AVAILABLE | darwin-x64 | MISSING | `test-results/m3/package-darwin-x64.json` |
| 7,9 | package-darwin-arm64 | `node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release` | NOT_AVAILABLE | darwin-arm64 | MISSING | `test-results/m3/package-darwin-arm64.json` |
| 7,9 | package-win32-x64 | `node scripts/verify-package.mjs release && node scripts/verify-package.mjs --smoke release` | NOT_AVAILABLE | win32-x64 | MISSING | `test-results/m3/package-win32-x64.json` |
| 9 | python-characterization | `uv run --project ../Pixelle-Video pytest -c reference/python/pytest.ini reference/python/tests/characterization -q` | NOT_AVAILABLE | local | MISSING | `test-results/m3/python-characterization.json` |
| 9 | python-ruff | `uv run --project ../Pixelle-Video ruff check reference/python/tests reference/python/scripts/characterization` | NOT_AVAILABLE | local | MISSING | `test-results/m3/python-ruff.json` |
| 8 | allow-builds | `inspect pnpm-workspace.yaml allowBuilds` | NOT_AVAILABLE | repository | PASS | `pnpm-workspace.yaml` |
