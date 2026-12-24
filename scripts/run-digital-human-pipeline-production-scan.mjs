import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { parse as parseJavaScript } from "@babel/parser";

import { scanProviderVerificationProductionSources } from "./run-provider-verification-tests.runtime.mjs";

export async function scanDigitalHumanPipelineProductionSources(repositoryRoot, options = {}) {
  const root = resolve(repositoryRoot);
  const scanBaseline = options.scanBaseline ?? scanProviderVerificationProductionSources;
  await scanBaseline(root);

  const utilitySource = await readFile(
    join(root, "packages", "node-engine", "src", "internal", "utility", "assembly.ts"),
    "utf8",
  );
  assertDigitalHumanFixtureGuard(utilitySource);

  const fixtureSettings = options.readFixtureSetting !== undefined &&
      options.readProviderTaskFixtureSetting !== undefined
    ? undefined
    : await loadFixtureSettings(root);
  const readFixtureSetting = options.readFixtureSetting ??
    fixtureSettings.readFixtureSetting;
  const readProviderTaskFixtureSetting =
    options.readProviderTaskFixtureSetting ??
    fixtureSettings.readProviderTaskFixtureSetting;
  for (const value of [undefined, "", "1"]) {
    if (readFixtureSetting("packaged", value) !== false) {
      throw new Error("Digital Human pipeline packaged fixture capability must remain disabled");
    }
  }
  if (
    readFixtureSetting("development", undefined) !== false ||
    readFixtureSetting("development", "") !== false ||
    readFixtureSetting("development", "1") !== true
  ) {
    throw new Error("Digital Human pipeline development fixture capability contract is invalid");
  }
  assertProviderTaskFixtureSetting(readProviderTaskFixtureSetting);
  return "pass";
}

function assertDigitalHumanFixtureGuard(source) {
  if (
    !/const\s+fixtureCapabilities\s*=\s*readUtilityFixtureCapabilitySetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_STANDARD_PIPELINE_FIXTURE_CAPABILITIES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Digital Human pipeline fixture execution-mode guard is missing");
  }
  if (
    !/const\s+fixtureDigitalHumanTask\s*=\s*fixtureCapabilities\s*\?/u
      .test(source) ||
    !/createUtilityFixtureDigitalHumanServices\(/u.test(source)
  ) {
    throw new Error("Digital Human pipeline deterministic Digital Human registration guard is missing");
  }
  if (
    !/const\s+providerTaskFixtures\s*=\s*readUtilityProviderTaskFixtureSetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_E2E_TEST_MODE\s*,\s*fixtureCapabilities\s*,\s*process\.env\.ONEPIX_PROVIDER_TASK_FIXTURES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Digital Human pipeline provider-task fixture guard is missing");
  }
  if (
    !/const\s+localTaskFixtures\s*=\s*readUtilityProviderTaskFixtureSetting\(\s*executionMode\s*,\s*process\.env\.ONEPIX_E2E_TEST_MODE\s*,\s*fixtureCapabilities\s*,\s*process\.env\.ONEPIX_LOCAL_TASK_FIXTURES\s*,?\s*\)/u
      .test(source)
  ) {
    throw new Error("Digital Human pipeline local-task fixture isolation guard is missing");
  }
  assertCanonicalLocalTaskFixtureRouting(source, "Digital Human pipeline");
  assertCanonicalProviderTaskFixtureRouting(source, "Digital Human pipeline");
}


// Local tasks own composition only. Controlled external services must pass through
// the original production factory, definition and retained lease below.
// Compare whole method ASTs: extra returns, aliases or routing branches fail closed.
const canonicalLocalTaskCreateSource = `({
    create(id, version, input) {
      if (id === "creation.compose" && version === "1.0.0" && frameCutInputSchema.safeParse(input).success) return frameCuts.task;
      const composition = creationCompositionLocal.create(id, version);
      if (composition) {
        if (!productEntryAssemblyDiagnostic) return composition;
        const port=(composition.services as {readonly composition:import("@onepix/pipelines/creation-composition").CreationCompositionPipelinePort}).composition;
        return {...composition,services:{...composition.services,composition:{
          admit:(request,signal)=>productEntryAssemblyDiagnostic.run("composition.admit",()=>port.admit(request,signal),{task_id:request.task_id}),
          reconcile:(request,signal)=>productEntryAssemblyDiagnostic.run("composition.reconcile",()=>port.reconcile(request,signal),{task_id:request.task_id}),
          finalize:port.finalize.bind(port),
        } satisfies import("@onepix/pipelines/creation-composition").CreationCompositionPipelinePort}};
      }
      return undefined;
    }
})`;

export function assertCanonicalLocalTaskFixtureRouting(source, label) {
  const fail = () => {
    throw new Error(label + " local-task fixture isolation guard is missing");
  };
  const options = executionOptions(source, fail);
  const localTasks = uniqueProperty(options, "localTasks", fail).value;
  if (localTasks.type !== "ObjectExpression" || localTasks.properties.length !== 1) fail();
  const expected = parseJavaScript(canonicalLocalTaskCreateSource, {
    sourceType: "module", plugins: ["typescript"],
  }).program.body[0].expression.properties[0];
  if (canonicalAst(localTasks.properties[0]) !== canonicalAst(expected)) fail();
}

/** Every fixture overlays services only; the original factory receives the exact lease. */
export function assertCanonicalProviderTaskFixtureRouting(source, label) {
  const fail = () => { throw new Error(label + " provider registration guard is missing"); };
  const options = executionOptions(source, fail);
  const providers = uniqueProperty(options, "providerTasks", fail).value;
  if (providers.type !== "ObjectExpression") fail();
  for (const [service, fixture] of [
    ["actionTransferTaskServices", "fixtureActionTransferTask"],
    ["assetBasedTaskServices", "fixtureAssetBasedTask"],
    ["digitalHumanTaskServices", "fixtureDigitalHumanTask"],
    ["imageToVideoTaskServices", "fixtureImageToVideoTask"],
  ]) {
    const property = uniqueProperty(providers, service, fail);
    const expected = parseJavaScript(`({
      ${service}: localTaskFixtures && !providerTaskFixtures && ${fixture}
        ? {create(lease) {return {...${service}.create(lease),services:${fixture}.services};}}
        : ${service}
    })`, { sourceType: "module", plugins: ["typescript"] }).program.body[0].expression.properties[0];
    if (canonicalAst(property) !== canonicalAst(expected)) fail();
  }
}

function executionOptions(source, fail) {
  let ast;
  try {
    ast = parseJavaScript(source, { sourceType: "module", plugins: ["typescript"] });
  } catch {
    fail();
  }
  const owners = [];
  const pending = [ast];
  while (pending.length > 0) {
    const node = pending.pop();
    if (node?.type === "NewExpression" &&
      node.callee.type === "Identifier" &&
      node.callee.name === "UtilityPipelineExecutionAdapter") {
      owners.push(node);
    }
    for (const value of Object.values(node ?? {})) {
      if (Array.isArray(value)) {
        for (const child of value) {
          if (typeof child?.type === "string") pending.push(child);
        }
      } else if (typeof value?.type === "string") {
        pending.push(value);
      }
    }
  }
  if (owners.length !== 1 || owners[0].arguments.length !== 1) fail();
  const options = owners[0].arguments[0];
  if (options.type !== "ObjectExpression" ||
    options.properties.some((property) =>
      property.type !== "ObjectProperty" || property.computed
    )) fail();
  return options;
}

function uniqueProperty(object, name, fail) {
  if (object.properties.some(property => property.type !== "ObjectProperty" || property.computed)) fail();
  const matches = object.properties.filter(property =>
    property.key.type === "Identifier" && property.key.name === name ||
    property.key.type === "StringLiteral" && property.key.value === name
  );
  if (matches.length !== 1) fail();
  return matches[0];
}

function canonicalAst(node) {
  const omitMetadata = (key, value) => [
    "start", "end", "loc", "extra", "leadingComments", "trailingComments",
    "innerComments", "comments", "tokens",
  ].includes(key) ? undefined : value;
  return JSON.stringify(node, omitMetadata);
}

function assertProviderTaskFixtureSetting(readSetting) {
  for (const value of [undefined, "", "1", "invalid"]) {
    if (
      readSetting("packaged", "1", true, value) !== false ||
      readSetting("development", undefined, true, value) !== false ||
      readSetting("development", "1", false, value) !== false
    ) {
      throw new Error("Digital Human pipeline provider-task fixture capability contract is invalid");
    }
  }
  if (
    readSetting("development", "1", true, undefined) !== false ||
    readSetting("development", "1", true, "") !== false ||
    readSetting("development", "1", true, "1") !== true
  ) {
    throw new Error("Digital Human pipeline provider-task fixture capability contract is invalid");
  }
  let rejected = false;
  try {
    readSetting("development", "1", true, "true");
  } catch {
    rejected = true;
  }
  if (!rejected) {
    throw new Error("Digital Human pipeline provider-task fixture capability contract is invalid");
  }
}

async function loadFixtureSettings(repositoryRoot) {
  const moduleUrl = pathToFileURL(join(
    repositoryRoot,
    "packages",
    "node-engine",
    "src",
    "internal",
    "utility-execution-mode.ts",
  ));
  moduleUrl.searchParams.set("digital-human-pipeline-scan", `${String(process.pid)}-${String(Date.now())}`);
  const module = await import(moduleUrl.href);
  if (
    typeof module.readUtilityFixtureCapabilitySetting !== "function" ||
    typeof module.readUtilityProviderTaskFixtureSetting !== "function"
  ) {
    throw new Error("Digital Human pipeline fixture capability reader is unavailable");
  }
  return Object.freeze({
    readFixtureSetting: module.readUtilityFixtureCapabilitySetting,
    readProviderTaskFixtureSetting: module.readUtilityProviderTaskFixtureSetting,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await scanDigitalHumanPipelineProductionSources(resolve(import.meta.dirname, ".."));
    console.log("DIGITAL_HUMAN_PIPELINE_PRODUCTION_SCAN_PASS");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
