import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build as buildBundle } from "esbuild";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";

import { reviewedBuildScripts } from "../support/workspace-builds.js";
import {
  buildWorkflowProviderRendererContractBundle,
  externalizeWorkflowProviderThirdPartyImports,
} from "../support/workflow-provider-renderer-contract-bundle.js";

// @ts-expect-error Executable package policy intentionally has no declaration file.
import { assertNoWorkflowProviderProductionMaterial, assertNoWorkflowProviderSourceMaterial } from "../../scripts/quality/workflow-providers/package-policy.mjs";
// @ts-expect-error Executable package material scanner intentionally has no declaration file.
import { assertNoWorkflowProviderPackageMaterial } from "../../scripts/quality/workflow-providers/package-material.mjs";
// @ts-expect-error Executable package verifier intentionally has no declaration file.
import { assertNoProviderTestMaterial, runtimeImportsFromSource } from "../../scripts/verify-package.runtime.mjs";

const legacyProjectName = ["Pixelle", "Video"].join("-");
const directPython3 = ["py", "thon3"].join("");
const directLauncher = ["py", ".exe"].join("");
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("Workflow providers production package policy", () => {
  it("preserves the narrow canonical helper identity and exact serialization", async () => {
    const specifier = "@onepix/application/canonical-creation-value";
    const narrow = await import(specifier);
    const application = await import("@onepix/application");
    const leaf = await import("../../packages/application/src/creation/canonical-value.js");
    expect(narrow.canonicalCreationValue).toBe(application.canonicalCreationValue);
    expect(narrow.canonicalCreationValue).toBe(leaf.canonicalCreationValue);
    for (const [value, expected] of [
      [{ z: 1, a: { d: undefined, c: [null, true, "same"] } }, '{"a":{"c":[null,true,"same"]},"z":1}'],
      [undefined, "null"],
      [[3, { b: false, a: 2 }], '[3,{"a":2,"b":false}]'],
    ] as const) {
      expect(narrow.canonicalCreationValue(value)).toBe(expected);
    }
  });

  it("keeps the executable Renderer agent bundle outside workflow material", async () => {
    const result = await buildWorkflowProviderRendererContractBundle(repositoryRoot);
    expect(result.outputFiles).toHaveLength(1);
    const source = result.outputFiles[0]!.text;
    const bundle = Buffer.from(source, "utf8");
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs).toContain("packages/contracts/src/agent.ts");
    expect(inputs).toContain("packages/model-ports/src/provider/profile-id.ts");
    expect(inputs).toContain("packages/model-ports/src/provider/snapshot-id.ts");
    expect(inputs.some((path) => path.includes("node_modules"))).toBe(false);
    expect(inputs).toContain("packages/dsh-integration/src/client/modules.ts");
    expect(inputs).toContain("packages/dsh-integration/src/client/frame.tsx");
    expect(inputs).toContain("packages/dsh-integration/src/client/composer.tsx");
    const forbiddenInputs = new Set([
      "packages/agent-contracts/src/creation-output-failure.ts",
      "packages/contracts/src/index.ts",
      "packages/contracts/src/ipc.ts",
      "packages/contracts/src/utility.ts",
      "packages/model-ports/src/index.ts",
      "packages/model-ports/src/provider/credential.ts",
      "packages/model-ports/src/provider/index.ts",
      "packages/model-ports/src/provider/snapshot.ts",
      "packages/model-ports/src/provider/workflow-descriptor.ts",
    ]);
    expect(inputs.filter((path) => forbiddenInputs.has(path))).toEqual([]);
    expect(inputs).toContain("packages/application/src/creation/canonical-value.ts");
    expect(inputs).not.toContain("packages/application/src/index.ts");
    expect(inputs).not.toContain("packages/application/src/creation/contracts.ts");
    const output = Object.values(result.metafile.outputs)[0];
    for (const privateSchema of [
      "packages/agent-contracts/src/creation-admission.ts",
      "packages/agent-contracts/src/creation-research.ts",
    ]) {
      expect(output?.inputs[privateSchema]?.bytesInOutput ?? 0).toBe(0);
    }
    const externalImports = [...new Set(
      output?.imports.filter(({ external }) => external).map(({ path }) => path),
    )].sort();
    expect(externalImports).toEqual([
      "@deepseek-ai/cordis",
      "@deepseek-ai/dsh-client-shortcuts/client",
      "@deepseek-ai/dsh-client-store",
      "@deepseek-ai/dsh-client-ui-conversation/client",
      "@deepseek-ai/dsh-client-ui-layout/client",
      "@deepseek-ai/dsh-client-ui-primitives/client",
      "@deepseek-ai/dsh-client-ui-renderer/client",
      "@deepseek-ai/dsh-client-ui-settings-general/client",
      "@deepseek-ai/dsh-client-ui-sidebar/client",
      "@deepseek-ai/dsh-client-ui-slots/client",
      "@deepseek-ai/dsh-client-ui-theme/client",
      "lucide-react",
      "react",
      "react-dom",
      "react-dom/client",
      "react/jsx-runtime",
      "zod",
    ]);
    expect(output?.imports.some(({ path }) => path.startsWith("@onepix/"))).toBe(false);
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/renderer/assets/agent.js",
      bundle,
    )).not.toThrow();
  });

  it.each([
    "node:fs",
    "@deepseek-ai/dsh-client-ui-unreviewed/client",
    "unreviewed-renderer-alias",
  ])("does not externalize the unreviewed bare specifier %s", async (specifier) => {
    await expect(buildBundle({
      bundle: true,
      format: "esm",
      logLevel: "silent",
      platform: "browser",
      plugins: [externalizeWorkflowProviderThirdPartyImports],
      stdin: {
        contents: `import ${JSON.stringify(specifier)};`,
        loader: "js",
        resolveDir: repositoryRoot,
      },
      write: false,
    })).rejects.toThrow(/Could not resolve/iu);
  });

  it("keeps relative and @onepix imports in the local bundle graph", async () => {
    const result = await buildBundle({
      bundle: true,
      format: "esm",
      logLevel: "silent",
      metafile: true,
      platform: "browser",
      plugins: [externalizeWorkflowProviderThirdPartyImports],
      stdin: {
        contents: [
          'import "./packages/model-ports/src/provider/profile-id.ts";',
          'import "@onepix/contracts/agent";',
        ].join("\n"),
        loader: "js",
        resolveDir: repositoryRoot,
      },
      write: false,
    });
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs).toEqual(expect.arrayContaining([
      "packages/contracts/src/agent.ts",
      "packages/model-ports/src/provider/profile-id.ts",
    ]));
    expect(Object.values(result.metafile.outputs).flatMap(({ imports }) => imports)
      .some(({ path }) => path.startsWith("@onepix/"))).toBe(false);
  });

  it.each([
    ["out/main/reference.py", "print('reference')", /Python/iu],
    ["out/main/index.js", `spawn('${directPython3}')`, /Python/iu],
    [
      "out/main/index.js",
      `import { readFile } from 'node:fs/promises'; readFile('../${legacyProjectName}/data/workflow.json')`,
      /parent-directory/iu,
    ],
    [
      "out/main/index.js",
      "import { readFile } from 'node:fs/promises'; readFile('../any-parent-runtime/data/workflow.json')",
      /parent-directory/iu,
    ],
    ["out/main/index.js", "createTestOnlyProviderHttpGrant()", /test material/iu],
    ["out/main/index.js", "const token = 'sk-proj-abcdefghijklmnopqrstuvwxyz';", /provider key/iu],
    ["out/renderer/assets/index.js", "const value = profile.credential_ref", /Renderer workflow material/iu],
    ["out/renderer/assets/index.js", "const value = bundle.remote_workflow_ref", /Renderer workflow material/iu],
    ["out/renderer/assets/index.js", "const value = graph.nodeInfoList", /Renderer workflow material/iu],
  ])("rejects %s production material", (path, source, message) => {
    expect(() => assertNoWorkflowProviderProductionMaterial(path, Buffer.from(source))).toThrow(message);
  });

  it("accepts safe Renderer workflow descriptors", () => {
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const descriptor={workflow_id:'image-flux',supports_cancel:true}"),
    )).not.toThrow();
  });

  it("allows SPDX Python license metadata without allowing a Python runtime", () => {
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "licenses/third-party.cdx.json",
      Buffer.from('{"licenses":[{"expression":"Python-2.0"}]}'),
    )).not.toThrow();
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/main/index.js",
      Buffer.from(`execFile('${directLauncher}', ['worker.py'])`),
    )).toThrow(/Python/iu);
  });

  it("allows user-visible API key settings text without allowing credential material", () => {
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const field={label:'API key',name:'api_key',type:'password'}"),
    )).not.toThrow();
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/renderer/index.html",
      Buffer.from("<label>API key<input name='api_key' type='password'></label>"),
    )).not.toThrow();
  });

  it("allows credential redaction dictionaries but rejects sensitive Renderer properties", () => {
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const redacted=['authorization','credential','password']"),
    )).not.toThrow();
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const value=profile['credential_ref']"),
    )).toThrow(/Renderer workflow material/iu);
  });

  it.each([
    ["const credential key", "const key='credential_ref'; profile[key]"],
    ["optional remote key", "const key='remote_workflow_ref'; bundle?.[key]"],
    ["graph key", "const key='graph'; plan[key]"],
    [
      "computed destructuring key",
      "const key='nodeInfoList'; const {[key]: value}=workflowBundle",
    ],
    [
      "bounded concatenation",
      "const key='credential'+'_'+'ref'; profile[key]",
    ],
    [
      "bounded template",
      "const suffix='ref'; const key=`credential_${suffix}`; profile[key]",
    ],
    [
      "TypeScript wrappers",
      "const key=('credential_ref' as const)!; profile[key]",
    ],
    [
      "one-hop const alias",
      "const source='remote_workflow_ref'; const key=source; bundle[key]",
    ],
    [
      "for initializer binding",
      "for (const key='credential_ref'; ready; stop()) profile[key]",
    ],
    [
      "switch case binding",
      "switch(mode){case 1: const key='remote_workflow_ref'; bundle[key]; break}",
    ],
    [
      "hoisted conditional var binding",
      "function read(flag){if(flag)var key='credential_ref'; return profile[key]}",
    ],
    [
      "hoisted var write union",
      "function read(flag){var key='display_name'; if(flag)key='credential_ref'; return profile[key]}",
    ],
    ["Reflect.get", "const key='credential_ref'; Reflect.get(profile,key)"],
    ["Reflect.has", "const key='credential_ref'; Reflect.has(profile,key)"],
    ["Reflect.set", "const key='credential_ref'; Reflect.set(profile,key,value)"],
    [
      "Reflect.deleteProperty",
      "const key='credential_ref'; Reflect.deleteProperty(profile,key)",
    ],
    [
      "Reflect.getOwnPropertyDescriptor",
      "const key='credential_ref'; Reflect.getOwnPropertyDescriptor(profile,key)",
    ],
    [
      "Reflect.defineProperty",
      "const key='credential_ref'; Reflect.defineProperty(profile,key,{value})",
    ],
    [
      "Object.defineProperty",
      "const key='credential_ref'; Object.defineProperty(profile,key,{value})",
    ],
    [
      "Object.getOwnPropertyDescriptor",
      "const key='credential_ref'; Object.getOwnPropertyDescriptor(profile,key)",
    ],
    ["Object.hasOwn", "const key='credential_ref'; Object.hasOwn(profile,key)"],
    [
      "propertyIsEnumerable",
      "const key='credential_ref'; profile.propertyIsEnumerable(key)",
    ],
    [
      "Reflect method alias",
      "const key='credential_ref'; const get=Reflect.get; get(profile,key)",
    ],
    [
      "Object method alias",
      "const key='credential_ref'; const define=Object.defineProperty; define(profile,key,{value})",
    ],
    [
      "const alias keeps its declaration scope",
      "const source='credential_ref'; const key=source; function read(source){return profile[key]}",
    ],
    [
      "property API alias keeps its declaration scope",
      "const get=Reflect.get; function read(Reflect){const key='credential_ref'; return get(profile,key)}",
    ],
    [
      "var write keeps its lexical write scope",
      "function read(flag){var key='display_name'; if(flag){const source='credential_ref'; key=source} return profile[key]}",
    ],
    [
      "program var initializer keeps its declaration scope",
      "const source='credential_ref'; var key=source; function read(source){return profile[key]}",
    ],
    ["let initializer", "let key='credential_ref'; profile[key]"],
    [
      "let write union",
      "let key='display_name'; key='credential_ref'; profile[key]",
    ],
    [
      "let reachable initializer union",
      "let key='credential_ref'; key='display_name'; profile[key]",
    ],
    [
      "var compound write",
      "var key='credential'; key += '_ref'; profile[key]",
    ],
    [
      "dynamic cycle still reaches a static forbidden write",
      "var left=right; var right=left; right='credential_ref'; profile[left]",
    ],
    [
      "property API cycle still reaches a trusted API",
      "var get=Reflect.get; get=get; const key='credential_ref'; get(profile,key)",
    ],
    [
      "conditional key branch",
      "const key=flag?'credential_ref':'display_name'; profile[key]",
    ],
    [
      "logical OR key branch",
      "const key=flag||'remote_workflow_ref'; profile[key]",
    ],
    [
      "logical AND key branch",
      "const key=flag&&'nodeInfoList'; profile[key]",
    ],
    [
      "logical nullish key branch",
      "const key=flag??'graph'; profile[key]",
    ],
    [
      "sequence last key",
      "const key=('display_name','credential_ref'); profile[key]",
    ],
    [
      "logical OR assignment",
      "let key=getKey(); key||='credential_ref'; profile[key]",
    ],
    [
      "logical nullish assignment",
      "let key=getKey(); key??='remote_workflow_ref'; profile[key]",
    ],
    [
      "logical AND assignment",
      "let key=getKey(); key&&='nodeInfoList'; profile[key]",
    ],
    [
      "destructured Reflect.get",
      "const {get}=Reflect; const key='credential_ref'; get(profile,key)",
    ],
    [
      "destructured Object.defineProperty",
      "const {defineProperty}=Object; const key='credential_ref'; defineProperty(profile,key,{value})",
    ],
    [
      "globalThis Reflect.get",
      "const key='credential_ref'; globalThis.Reflect.get(profile,key)",
    ],
    [
      "globalThis Object.defineProperty",
      "const key='credential_ref'; globalThis.Object.defineProperty(profile,key,{value})",
    ],
    [
      "sequence Reflect.get",
      "const key='credential_ref'; (0,Reflect.get)(profile,key)",
    ],
    [
      "sequence API alias",
      "const get=(0,Reflect.get); const key='credential_ref'; get(profile,key)",
    ],
    [
      "conditional API alias",
      "const get=flag?Reflect.get:localGet; const key='credential_ref'; get(profile,key)",
    ],
    [
      "computed Reflect destructure",
      "const method='get'; const {[method]:get}=Reflect; const key='credential_ref'; get(profile,key)",
    ],
    [
      "computed Object destructure",
      "const method='defineProperty'; const {[method]:define}=Object; const key='credential_ref'; define(profile,key,{value})",
    ],
    [
      "assigned Reflect destructure",
      "let get; ({get}=Reflect); const key='credential_ref'; get(profile,key)",
    ],
    [
      "rest Reflect namespace",
      "const {...R}=Reflect; const key='credential_ref'; R.get(profile,key)",
    ],
    [
      "globalThis namespace alias",
      "const g=globalThis; const get=g.Reflect.get; const key='credential_ref'; get(profile,key)",
    ],
    [
      "Reflect.get.apply",
      "const key='credential_ref'; Reflect.get.apply(null,[profile,key])",
    ],
    [
      "Reflect.get.apply static argument alias",
      "const key='credential_ref'; const args=[profile,key]; Reflect.get.apply(null,args)",
    ],
    [
      "Reflect.apply",
      "const key='credential_ref'; Reflect.apply(Reflect.get,null,[profile,key])",
    ],
    [
      "immediate Reflect.get bind invocation",
      "const key='credential_ref'; Reflect.get.bind(Reflect)(profile,key)",
    ],
    [
      "aliased Reflect.get bound function",
      "const get=Reflect.get.bind(Reflect); const key='credential_ref'; get(profile,key)",
    ],
    [
      "partially bound Reflect.get",
      "const get=Reflect.get.bind(Reflect,profile); const key='credential_ref'; get(key)",
    ],
    [
      "aliased Reflect.get bind method",
      "const bind=Reflect.get.bind; const get=bind(Reflect); const key='credential_ref'; get(profile,key)",
    ],
    [
      "immediate bound Object.defineProperty",
      "const key='credential_ref'; Object.defineProperty.bind(Object)(profile,key,{value})",
    ],
    [
      "aliased bound Object.getOwnPropertyDescriptor",
      "const get=Object.getOwnPropertyDescriptor.bind(Object); const key='credential_ref'; get(profile,key)",
    ],
    [
      "immediate double bind",
      "const key='credential_ref'; Reflect.get.bind(Reflect).bind(null)(profile,key)",
    ],
    [
      "aliased double bind",
      "const get=Reflect.get.bind(Reflect); const again=get.bind(null); const key='credential_ref'; again(profile,key)",
    ],
    [
      "bound call adapter",
      "const get=Reflect.get.bind(Reflect); const key='credential_ref'; get.call(null,profile,key)",
    ],
    [
      "bound apply adapter",
      "const get=Reflect.get.bind(Reflect); const key='credential_ref'; get.apply(null,[profile,key])",
    ],
    [
      "partial bind then call ordering",
      "const get=Reflect.get.bind(Reflect,profile); const key='credential_ref'; get.call(null,key)",
    ],
    [
      "double partial bind then apply ordering",
      "const get=Reflect.get.bind(Reflect).bind(null,profile); const key='credential_ref'; get.apply(null,[key])",
    ],
    [
      "Reflect.apply bound target",
      "const get=Reflect.get.bind(Reflect); const key='credential_ref'; Reflect.apply(get,null,[profile,key])",
    ],
    [
      "Object prototype hasOwnProperty call",
      "const key='credential_ref'; Object.prototype.hasOwnProperty.call(profile,key)",
    ],
  ])("rejects sensitive Renderer material through %s", (_label, source) => {
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(source),
    )).toThrow(/Renderer workflow material/iu);
  });

  it.each([
    ["unconsumed prose", "const note='credential_ref is redacted'"],
    ["unconsumed exact string", "const key='credential_ref'; void key"],
    ["dynamic key", "const key=getSafeKey(); profile[key]"],
    [
      "shadowed function parameter",
      "const key='credential_ref'; function read(key){return profile[key]} read('display_name')",
    ],
    [
      "shadowed local binding",
      "const key='credential_ref'; { const key='display_name'; profile[key] }",
    ],
    [
      "hoisted safe var shadows outer",
      "const key='credential_ref'; function read(){var key='display_name'; return profile[key]}",
    ],
    [
      "hoisted unknown var shadows outer",
      "const key='credential_ref'; function read(){var key; return profile[key]}",
    ],
    [
      "switch case safe shadow",
      "const key='credential_ref'; switch(mode){case 1: const key='display_name'; profile[key]; break}",
    ],
    [
      "shadowed Reflect",
      "function read(Reflect){const key='credential_ref'; return Reflect.get(profile,key)}",
    ],
    [
      "shadowed Object",
      "const Object={defineProperty(){}}; const key='credential_ref'; Object.defineProperty(profile,key,{})",
    ],
    [
      "local method alias",
      "const local={get(){}}; const get=local.get; const key='credential_ref'; get(profile,key)",
    ],
    [
      "numeric var updates",
      "for(var _i=1;_i<arguments.length;_i++) children[_i-1]=arguments[_i+2]",
    ],
    [
      "inner let write does not mutate outer var",
      "function read(){var key='display_name'; {let key; key='credential_ref'} return profile[key]}",
    ],
    [
      "dynamic var cycle without a static string",
      "var left=right; var right=left; profile[left]",
    ],
    [
      "React-like for-in alias cycle",
      "var propKey=null, defaultChecked=null; for(propKey in lastProps){defaultChecked=propKey; propKey=defaultChecked} lastProps[defaultChecked]",
    ],
    [
      "local callable self alias",
      "var invoke=localHandler; invoke=invoke; invoke(value)",
    ],
    [
      "plus assignment does not consume its RHS alone",
      "let key='display_name'; key+='credential_ref'; profile[key]",
    ],
    [
      "paragraph plus graph remains a safe key",
      "let key='paragraph'; key+='graph'; profile[key]",
    ],
    [
      "known truthy OR assignment skips RHS",
      "let key='display_name'; key||='credential_ref'; profile[key]",
    ],
    [
      "known non-nullish assignment skips RHS",
      "let key='display_name'; key??='credential_ref'; profile[key]",
    ],
    [
      "known falsy AND assignment skips RHS",
      "let key=''; key&&='credential_ref'; profile[key]",
    ],
    [
      "shadowed globalThis",
      "const globalThis={Reflect:{get(){}}}; const key='credential_ref'; globalThis.Reflect.get(profile,key)",
    ],
    [
      "destructured local method",
      "const local={get(){}}; const {get}=local; const key='credential_ref'; get(profile,key)",
    ],
    [
      "sequence local method",
      "const local={get(){}}; const get=(0,local.get); const key='credential_ref'; get(profile,key)",
    ],
    [
      "conditional local method",
      "const local={get(){}}; const get=flag?local.get:other; const key='credential_ref'; get(profile,key)",
    ],
    [
      "dynamic computed local destructure",
      "const method=getMethod(); const {[method]:get}=local; const key='credential_ref'; get(profile,key)",
    ],
    [
      "assigned local destructure",
      "let get; ({get}=local); const key='credential_ref'; get(profile,key)",
    ],
    [
      "rest local namespace",
      "const {...R}=local; const key='credential_ref'; R.get(profile,key)",
    ],
    [
      "shadowed globalThis namespace alias",
      "const globalThis={Reflect:{get(){}}}; const g=globalThis; const get=g.Reflect.get; const key='credential_ref'; get(profile,key)",
    ],
    [
      "local apply adapter",
      "const key='credential_ref'; local.get.apply(null,[profile,key])",
    ],
    [
      "dynamic apply argument list",
      "const key='credential_ref'; Reflect.get.apply(null,args)",
    ],
    [
      "spread apply argument list",
      "const key='credential_ref'; Reflect.get.apply(null,[profile,...keys])",
    ],
    [
      "shadowed Reflect apply",
      "function read(Reflect){const key='credential_ref'; Reflect.apply(Reflect.get,null,[profile,key])}",
    ],
    [
      "local bind adapter",
      "const key='credential_ref'; local.get.bind(null,profile,key)",
    ],
    [
      "uninvoked trusted bind",
      "const get=Reflect.get.bind(Reflect); const key='credential_ref'; void get; void key",
    ],
    [
      "uninvoked prebound trusted bind",
      "const key='credential_ref'; const get=Reflect.get.bind(Reflect,profile,key); void get",
    ],
    [
      "invoked local bound function",
      "const get=local.get.bind(local); const key='credential_ref'; get(profile,key)",
    ],
    [
      "shadowed Reflect bound function",
      "function read(Reflect){const get=Reflect.get.bind(Reflect); const key='credential_ref'; return get(profile,key)}",
    ],
    [
      "dynamic bound property key",
      "Reflect.get.bind(Reflect)(profile,getKey())",
    ],
    [
      "spread bound invocation",
      "Reflect.get.bind(Reflect)(profile,...keys)",
    ],
    [
      "invoked local double bind",
      "const get=local.get.bind(local).bind(null); const key='credential_ref'; get(profile,key)",
    ],
    [
      "dynamic bound call property key",
      "const get=Reflect.get.bind(Reflect); get.call(null,profile,getKey())",
    ],
    [
      "spread bound apply arguments",
      "const get=Reflect.get.bind(Reflect); get.apply(null,[profile,...keys])",
    ],
    [
      "local bound alias cycle",
      "let get=local.get; get=get; const bound=get.bind(local); const key='credential_ref'; bound(profile,key)",
    ],
    [
      "shadowed Object prototype call",
      "const Object={prototype:{hasOwnProperty:{call(){}}}}; const key='credential_ref'; Object.prototype.hasOwnProperty.call(profile,key)",
    ],
    [
      "deep local namespace on a non-property method",
      "const a=b; const b=c; const c=d; const d=e; const e=f; const f=g; const g=h; const h=i; const i=local; a._zod.run(value)",
    ],
  ])("allows a non-sensitive Renderer binding: %s", (_label, source) => {
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(source),
    )).not.toThrow();
  });

  it("distinguishes the static POSIX ASCII table from workflow graph material", () => {
    const check = (source: string) => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/client.js", Buffer.from(source),
    );
    const table = "{ graph: `!-~`, print: ` -~` }";
    expect(() => check(`let ascii = ${table}[value];`)).not.toThrow();
    for (const source of [
      `const data = ${table};`,
      `const ascii = ${table}[profile.graph];`,
      `const ascii = ${table}[value]; profile.graph`,
      "const ascii = { graph: data, print: ` -~` }[value]",
      "const ascii = { graph: `!-~`, print: ` -~`, extra: 0 }[value]",
      "const ascii = { graph: `!-~`, print: ` ${data}-~` }[value]",
    ]) expect(() => check(source)).toThrow(/Renderer workflow material/iu);
  });

  it("fails closed only when an exhausted write budget reaches a property consumer", () => {
    const writes = Array.from(
      { length: 257 },
      (_value, index) => `key='display_name_${index}';`,
    ).join("");
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(`let key;${writes}`),
    )).not.toThrow();
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(`let key;${writes}profile[key]`),
    )).toThrow(/Renderer workflow material/iu);
  });

  it("does not turn an exhausted local namespace apply into a property API", () => {
    const writes = Array.from(
      { length: 257 },
      (_value, index) => `errors=local_${index};`,
    ).join("");
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(`let errors;${writes}errors.push.apply(errors,values)`),
    )).not.toThrow();
  });

  it("fails closed on adapter limits only when the bound function is invoked", () => {
    const deepBind = ".bind(null)".repeat(9);
    const manyArguments = Array.from({ length: 17 }, () => "safeValue").join(",");
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(`const get=Reflect.get.bind(Reflect)${deepBind}; void get`),
    )).not.toThrow();
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(`const get=Reflect.get.bind(Reflect)${deepBind}; get(profile,getKey())`),
    )).toThrow(/Renderer workflow material/iu);
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(`const get=Reflect.get.bind(Reflect,${manyArguments}); void get`),
    )).not.toThrow();
    expect(() => assertNoWorkflowProviderPackageMaterial(
      "out/renderer/assets/index.js",
      Buffer.from(`const get=Reflect.get.bind(Reflect,${manyArguments}); get()`),
    )).toThrow(/Renderer workflow material/iu);
  });

  it.each([
    [
      "optional computed credential property",
      "out/renderer/assets/index.js",
      "const value=profile?.['credential_ref']",
    ],
    [
      "bounded computed credential property",
      "out/renderer/assets/index.js",
      "const value=profile['credential'+'_'+'ref']",
    ],
    [
      "renderer asset remote workflow property",
      "out/renderer/assets/preview.js",
      "const value=bundle.remote_workflow_ref",
    ],
  ])("rejects the verified Renderer bypass: %s", (_label, path, source) => {
    expect(() => assertNoWorkflowProviderProductionMaterial(path, Buffer.from(source)))
      .toThrow(/Renderer workflow material/iu);
  });

  it("does not treat domain methods named require as runtime loader adapters", () => {
    expect(runtimeImportsFromSource(
      "class Store { require(input) { return input; } } const store=new Store(); store.require('owned-task')",
    )).toEqual([]);
    expect(() => runtimeImportsFromSource("const load=require; load(specifier)"))
      .toThrow(/string literals/iu);
  });

  it("tracks unshadowed Node loader roots and aliases without rejecting domain require methods", () => {
    expect(runtimeImportsFromSource(
      'process.mainModule.require("left-pad")',
    )).toEqual(["left-pad"]);
    expect(runtimeImportsFromSource(
      'const m=module; m.require("left-pad")',
    )).toEqual(["left-pad"]);
    expect(runtimeImportsFromSource(
      "const process={mainModule:{require(){}}}; process.mainModule.require('owned-task')",
    )).toEqual([]);
    expect(runtimeImportsFromSource(
      "function load(require) { return require('owned-task'); }",
    )).toEqual([]);
    expect(runtimeImportsFromSource(
      "function inspect(process) { return process.getBuiltinModule('owned-task'); }",
    )).toEqual([]);
    expect(runtimeImportsFromSource(
      "const m=module; function load(m) { return m.require('owned-task'); }",
    )).toEqual([]);
    expect(runtimeImportsFromSource(
      "class Store { require(input) { return input; } } new Store().require('owned-task')",
    )).toEqual([]);
  });

  it("integrates Workflow providers parent-runtime and Renderer rejection into the package verifier", () => {
    expect(() => assertNoProviderTestMaterial(
      "out/main/index.js",
      Buffer.from(
        `import { readFile } from 'node:fs/promises'; readFile('../${legacyProjectName}/workflows/image.json')`,
      ),
    )).toThrow(/parent-directory/iu);
    expect(() => assertNoProviderTestMaterial(
      "out/renderer/assets/index.js",
      Buffer.from("const value=bundle.remote_workflow_ref"),
    )).toThrow(/Renderer workflow material/iu);
  });

  it("allows controlled test seams only in source while rejecting them from output", () => {
    const source = Buffer.from("import { createTestOnlyProviderHttpGrant } from './internal/test-seam.js'");
    expect(() => assertNoWorkflowProviderSourceMaterial(
      "packages/provider-adapters/src/http/endpoint-policy.ts",
      source,
    )).not.toThrow();
    expect(() => assertNoWorkflowProviderProductionMaterial(
      "out/main/index.js",
      source,
    )).toThrow(/test material/iu);
  });

  it("makes package:current verify and launch-smoke the current package", async () => {
    const manifest = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(manifest.scripts["package:current"]).toContain("scripts/verify-package.mjs release");
    expect(manifest.scripts["package:current"]).toContain("scripts/verify-package.mjs --smoke release");
    expect(manifest.scripts).toMatchObject({
      "workflow-providers:gate": "node scripts/run-workflow-providers-gate.mjs",
      "workflow-providers:audit": "node scripts/quality/workflow-providers/audit.mjs",
      "test:workflow-providers": "node scripts/run-workflow-providers-tests.mjs",
      "test:workflow-providers:coverage": "node scripts/run-workflow-providers-coverage.mjs",
      "test:workflow-providers:repeat": "node scripts/run-workflow-providers-repeat.mjs",
    });
  });

  it("pins the isolated Agent runtime without expanding lifecycle build permissions", async () => {
    const [workspaceSource, runtimeSource] = await Promise.all([
      readFile(new URL("../../pnpm-workspace.yaml", import.meta.url), "utf8"),
      readFile(new URL("../../packages/agent-runtime/package.json", import.meta.url), "utf8"),
    ]);
    const workspace = parseYaml(workspaceSource) as {
      allowBuilds?: Record<string, boolean>;
    };
    const runtime = JSON.parse(runtimeSource) as {
      dependencies?: Record<string, string>;
    };

    expect(workspace.allowBuilds).toEqual(reviewedBuildScripts);
    expect(runtime.dependencies).not.toHaveProperty("@openai/agents");
  });
});
