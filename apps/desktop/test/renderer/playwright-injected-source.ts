import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const selectorDeclarations = [
  "InjectedScript",
  "SelectorEvaluatorImpl",
  "getElementLabels",
  "parseCSS",
  "customCSSNames",
  "getAriaRole",
  "createRoleEngine",
].map(name => new RegExp(`^\\s*(?:var|let|const|class|function)\\s+${name}\\b`, "mu"));

/** Find the complete selector engine source independently of Playwright's generated numbering. */
export function readPlaywrightInjectedSelectorSource(): string {
  const require = createRequire(import.meta.url);
  const playwrightRequire = createRequire(require.resolve("@playwright/test"));
  const bundle = readFileSync(join(dirname(playwrightRequire.resolve("playwright-core")), "lib/coreBundle.js"), "utf8");
  const literals = bundle.matchAll(/^\s*(?:(?:var|const|let)\s+)?source\d*\s*=\s*('(?:\\.|[^'\\])*')\s*;/gmu);
  const sources = Array.from(literals, ([, literal]) => new Function(`return ${literal}`)() as string);
  const matches = sources.filter(source => selectorDeclarations.every(declaration => declaration.test(source)));
  const [source] = matches;
  if (source === undefined || matches.length !== 1) {
    throw new Error(`Expected one installed Playwright injected selector source, found ${matches.length}`);
  }
  return source;
}
