import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createVitest } from "vitest/node";

// Keep the budgets with their real persistence, execution and desktop fixtures.
// Discover the tag so a new case also runs in the short standalone check.
const tag = "[agent-perf]";
const files = globSync(["apps/*/test/**/*.test.ts", "apps/*/test/**/*.test.tsx", "packages/*/test/**/*.test.ts", "tests/**/*.test.ts"])
  .filter(file => readFileSync(file, "utf8").includes(tag)).sort();
if (!files.length) throw Error("No Agent performance tests found");
const runner = await createVitest("test", {
  run: true, watch: false, maxWorkers: 1, testTimeout: 120_000, testNamePattern: /\[agent-perf\]/,
});
try {
  await runner.start(files);
  const missing = new Set(files.map(file => resolve(file)));
  let passed = 0;
  for (const suite of runner.state.getTestModules()) {
    for (const test of suite.children.allTests()) {
      if (!test.name.includes(tag)) continue;
      if (test.result().state !== "passed") throw Error(`Unverified performance case ${test.name}`);
      missing.delete(resolve(suite.moduleId));
      passed++;
    }
  }
  if (missing.size || runner.state.getUnhandledErrors().length || runner.state.getCountOfFailedTests()) {
    throw Error(`Incomplete Agent performance check. Missing suites ${[...missing].join(", ")}`);
  }
  console.log(`Agent performance check passed (${passed} cases in ${files.length} files)`);
} finally {
  await runner.close();
}
