import {curatedGenerationStyles,curatedStyleExamples} from "./curated-style-examples.js";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { defaultRenderStyleIntent, defaultRenderStyleSpec, resourceIdentitySchema, resourceRevisionRefSchema, resourceRevisionMetadataSchema, resourceStateSchema, styleProfileBodySchema, styleSourceBodySchema, sameResourceIdentity, sameResourceRevision, type ResourceIdentity, type ResourceRevisionRef, type ResourceState } from "@onepix/domain";
import { createResourceOwnerSchemas, resourceOwnerResult, requireOwnerScope, snapshotResourceOwnerInput, unwrapResource, type ResourceAttachmentStore, type ResourceOwnedCurrent, type ResourceOwnedRevision } from "@onepix/application";
import { knowledgeResourceBodySchema, skillResourceBodySchema } from "@onepix/library-management";
import { FileResourceAttachmentStore } from "@onepix/persistence";
import { loadPackagedKnowledgeSources, loadPackagedResourceExamples } from "@onepix/resources/node";
import { resourceContentDigest } from "../../../../../persistence/src/resource-owner-store.js";
import { canonicalAgentJson } from "../../../../../persistence/src/agent-record-file.js";
import { productionTemplateDefinitions } from "../../../../../../resources/template-sources/catalog.js";
import { packagedStyleHistory } from "./packaged-style-history.js";
import { previousPackagedTemplateStyles } from "./packaged-style-history-v0.js";
import { packagedStyleProfile } from "./packaged-style-profile.js";
import { packagedStyleAssets } from "./packaged-style-assets.js";
import { shortDramaStyle } from "./short-drama-style.js";
import { loadCompiledAgentSkills } from "../agent/compiled-skills.js";

export const packagedSkillProvenancePath = "references/onepix-package-source.json";

// Keep the provenance bytes already used by shipped refs while each example block
// still matches its own original content. Newly added or edited blocks use their
// own digests, so changes elsewhere in the package cannot change this skill's ref.
const previousExampleInventoryDigest = "ab2b431db524342e68e5a17113cc761f56602722a0ef24ca6984f7ccf4d35c8a";
const previousSkillExampleDigests: Readonly<Record<string, string>> = {
  "action-transfer": "f9b0a406ce81733b6dd115d61342a08e4d536ce09c47d6b6b9265884a5f6da09",
  "asset-based": "64306c0af2472cf6168700e081a295212e2fc0f7daf27adfef07cded7713036e",
  "asset-preparation": "4613bac3573242797891916faf388f657be1a11e3969f5a1f98f351776cb0510",
  "audio-transcription": "1bf74960822f5229226ac18d715b29702c5034b2b55a62ced90ad9971c828ff6",
  "batch": "8d9c1d55f9f309f772383411b89b8195f07d4e6921d9d334a25ee5e786af4a16",
  "browser-research": "885bce6ccc089d6c5537fce722ddd1992cc4416cedb8df03df2d65351fae5944",
  "digital-human": "618344b266ef4b14c2c2311ccb909c470b261a598b83ed31af2a9bce5b3b9518",
  "exa-search-connector": "293d2a2e1c4d0ea9d0fb974cdadfacd40392c8c89d78ed2a12c202fcc84514a5",
  "ffmpeg": "aa68b71948eec744fbfb5c37a29e7cfffe37b5f7353a3423438d329f9afdf9b2",
  "image-to-video": "12cf7d2924cbfb97577c00e6d51f653d9eed679dd17cd8551b70d5f75a1a8124",
  "research-synthesis": "de900187e257cc59357962ca91cf997155a9087e21eb046850d0bfeee262bc3d",
  "screenplay-writing": "05fa2a9a4f3d6bb7dfe53d854fc4466e4c99f8a063230cacf265582b7a4f621d",
  "script-to-video": "cbfe050e234377721f08fade2118d2843ee6acf857b6993025719aefbab5d9a9",
  "series-production": "6b8b2ac686afa649ad80c3c3e0e9264bd5227b22b5bbc549665ec5f50c7131c7",
  "short-drama": "0b929ba799410ac358fd339b36fc8b42bcb6a96c9346cf5b520e1722c55a3a46",
  "tavily-search-connector": "587c8edaff2c6a15697fe0f70c944611649c015e2e2cf36d2c87b6eb14134003",
  "video-production-planning": "9c435bcb79821802901ee5e3a3fae2d7adc5235b537d319b2fcad996154f7e85",
  "web-research": "1011b359ce043b9cc68bef2aed418029ee907edd91373927e7f0ef9c1aaf2cc0",
  "workspace-authoring": "2f853cc008f457ddee76cac67a80220324309c526394ecab71908ec3940f96e3",
};

const scope = { kind: "global" } as const;
const timestamp = "2026-09-08T00:00:00Z";
const access = { actor: "system", task_scope: scope, allow_global: true } as const;
const hash = (value: unknown) => createHash("sha256").update(canonicalAgentJson(value)).digest("hex");
const bytes = (text: string) => new TextEncoder().encode(text);
const key = (ref: ResourceIdentity) => `${ref.kind}:${ref.id}`;
const schemas = { knowledge: knowledgeResourceBodySchema, skill: skillResourceBodySchema, style: styleSourceBodySchema };

/** Start only the current pair; join every started publication before advancing or rejecting. */
async function publishInPairs<T>(operations: readonly (() => Promise<T>)[], signal?: AbortSignal): Promise<T[]> {
  const values: T[] = [];
  for (let offset = 0; offset < operations.length; offset += 2) {
    signal?.throwIfAborted();
    const settled = await Promise.allSettled(operations.slice(offset, offset + 2).map(operation => Promise.resolve().then(operation)));
    for (const result of settled) {
      if (result.status === "rejected") throw result.reason;
      values.push(result.value);
    }
    signal?.throwIfAborted();
  }
  return values;
}

/** New immutable typed projections of verified package sources, never custom commits. */
export async function loadPackagedCreationResources(options: { readonly root: string; readonly resourcesRoot: string; readonly signal?: AbortSignal; readonly state?: (ref: ResourceRevisionRef) => Promise<ResourceState | undefined>; readonly onAttachmentStorageFailure?: (error: unknown) => void | Promise<void> }) {
  options.signal?.throwIfAborted();
  const [knowledgeResult, skillsResult, examplesResult] = await Promise.allSettled([
    loadPackagedKnowledgeSources(options.resourcesRoot), loadCompiledAgentSkills(options.resourcesRoot), loadPackagedResourceExamples(options.resourcesRoot),
  ]);
  if (knowledgeResult.status === "rejected") throw knowledgeResult.reason;
  if (skillsResult.status === "rejected") throw skillsResult.reason;
  if (examplesResult.status === "rejected") throw examplesResult.reason;
  options.signal?.throwIfAborted();
  const knowledge = knowledgeResult.value, skills = skillsResult.value, examples = examplesResult.value;
  if (Object.keys(examples.body.skills).sort().join("\n") !== skills.bundles.map(bundle => bundle.manifest.id).sort().join("\n")) throw new TypeError("Every packaged skill requires an exact example inventory entry");
  const owned = new Map<string, ResourceOwnedCurrent<unknown>>();
  const isSystemId = (kind: ResourceIdentity["kind"], id: string) => owned.has(`${kind}:${id}`);
  // This write-capable cache never escapes the loader closure. Only verified package inputs seed it.
  const cache = new FileResourceAttachmentStore({ root: join(options.root, "packaged-resource-cache-v1"), isSystemId: () => false,
    ...(options.onAttachmentStorageFailure ? { hooks: { onStorageFailure: options.onAttachmentStorageFailure } } : {}) });
  const custom = new FileResourceAttachmentStore({ root: options.root, isSystemId });
  const attachment = async (owner: ResourceIdentity, media_type: string, source: Uint8Array) => unwrapResource(await cache.put(access, owner, { media_type, bytes: source }));
  const add = (kind: ResourceIdentity["kind"], id: string, name: string, summary: string, rawBody: unknown, dependencies: ResourceRevisionRef[] = [], revision = 0,tags:string[]=[]) => {
    const body = schemas[kind].parse(rawBody);
    const content: ResourceOwnedRevision<unknown> = { metadata: resourceRevisionMetadataSchema.parse({ schema_version: 1, ref: { kind, id, scope, revision, digest: "0".repeat(64) }, name, summary, origin: "system", ...(kind === "style" && "style_type" in body ? { style_type: body.style_type } : {}), dependencies, created_at: timestamp, updated_at: timestamp, applicability: { stages: [], tags, languages: [], condition: "" } }), body };
    content.metadata.ref.digest = resourceContentDigest(content);
    if (owned.has(key(content.metadata.ref))) throw new TypeError("Duplicate packaged resource identity");
    const ref = content.metadata.ref;
    owned.set(key(ref), { content, state: { ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: false, effective_ref: null, validation: { ref, state: "unverified", issues: [] }, projection: { ref, state: kind === "style" || kind === "knowledge" && "subtype" in body && body.subtype === "document" ? "pending" : "not_required", issues: [] } } } });
    return ref;
  };
  for (const source of knowledge) {
    const collection = add("knowledge", source.body.collection_id, source.body.display_name, source.body.description, { schema_version: 1, subtype: "collection", description: `${source.body.description}\nPackaged source ${source.path}@${source.body.version}; sha256:${source.digest}` });
    for (const document of source.body.documents) {
      const identity = { kind: "knowledge", id: document.document_id, scope } as const;
      const [snapshot, section] = await publishInPairs([
        () => attachment(identity, "application/json", source.bytes),
        () => attachment(identity, "text/plain", bytes(document.content)),
      ], options.signal);
      if (!snapshot || !section) throw new TypeError("Packaged document attachments are incomplete");
      add("knowledge", identity.id, document.display_name, source.body.description, { schema_version: 1, subtype: "document", collection, source: { origin: { kind: "file", scope, relative_path: source.path }, snapshot, captured_at: timestamp, attribution: `onePix packaged ${source.body.collection_id}@${source.body.version}; document ${identity.id}; original sha256:${source.digest}`, usage: { state: "unknown" } }, interpretation: "source_material", evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] }, sections: [{ id: "content", title: document.display_name, format: "text", content: section }] }, [collection]);
    }
  }
  const visiting = new Set<string>();
  const addSkill = async (id: string): Promise<ResourceRevisionRef> => {
    const prior = owned.get(`skill:${id}`); if (prior) return prior.content.metadata.ref;
    const bundle = skills.bundles.find(item => item.manifest.id === id);
    if (!bundle || visiting.has(id)) throw new TypeError("Packaged skill dependency is missing or cyclic");
    visiting.add(id);
    const dependencies: ResourceRevisionRef[] = [];
    for (const dependency of bundle.manifest.dependencies.skills) {
      if (skills.bundles.find(item => item.manifest.id === dependency.id)?.manifest.version !== dependency.version) throw new TypeError("Packaged skill dependency version is unavailable");
      dependencies.push(await addSkill(dependency.id));
    }
    const identity = { kind: "skill", id, scope } as const;
    const markdown = bundle.files.find(file => file.path === "SKILL.md");
    if (!markdown || markdown.encoding !== "utf8") throw new TypeError("Packaged skill has no original markdown");
    const originalFiles = bundle.files.filter(file => file.path !== "SKILL.md");
    const provenancePath = packagedSkillProvenancePath;
    if (originalFiles.some(file => file.path === provenancePath)) throw new TypeError("Packaged provenance path collides with original skill content");
    const skillExamples = examples.body.skills[id];
    const skillExampleDigest = hash(skillExamples);
    const provenance = {
      schema_version: 1,
      original_skill: { id, version: bundle.manifest.version, bundle_digest: bundle.bundle_digest },
      example_inventory_digest: previousSkillExampleDigests[id] === skillExampleDigest
        ? previousExampleInventoryDigest
        : skillExampleDigest,
    };
    const publications = originalFiles.map(file => async () => ({ path: file.path, encoding: file.encoding, ref: await attachment(identity, file.media_type, file.encoding === "utf8" ? bytes(file.content) : Buffer.from(file.content, "base64")) }));
    publications.push(async () => ({ path: provenancePath, encoding: "utf8" as const, ref: await attachment(identity, "application/json", bytes(`${canonicalAgentJson(provenance)}\n`)) }));
    const files = await publishInPairs(publications, options.signal);
    const ref = add("skill", id, id, bundle.manifest.description, { schema_version: 1, manifest: bundle.manifest, markdown: markdown.content, files, resource_dependencies: dependencies, examples: skillExamples }, dependencies);
    visiting.delete(id); return ref;
  };
  for (const bundle of skills.bundles) await addSkill(bundle.manifest.id);
  add("style", "onepix-neutral", "中性文字样式", "清晰文字与安全区域；画面、镜头和运动按当前创作决定", {
    schema_version: 1, description: "Neutral semantic text profile. Preserve the authored media, shot duration and motion; arrange readable titles and captions within safe areas.",
    guidance: { intent: defaultRenderStyleIntent, reference_images: [], motion: { amount: "unspecified", transition: "unspecified", rationale: "Use each shot's authored motion without imposing a template strategy" } },
    rules: { ...structuredClone(defaultRenderStyleSpec), typography: {...defaultRenderStyleSpec.typography, body_size_px:48, panel: {
      schema_version: 1, horizontal_padding_em: 0.5, vertical_padding_em: 0.25,
      height: "content", title_anchor: "bottom", caption_anchor: "top",
    }}, fonts: [{ kind: "packaged", id: "noto-sans", digest: "086bfcad0e112af1c9ac0cdea1744dfb11dfdda61906ceee1b32439437096add" }, { kind: "packaged", id: "noto-sans-sc", digest: "a5822f9d6ef83d113dd94741221c16ba7a321f63033a02bd164968188995d547" }], caption: { safe_area: { top: 0.05, right: 0.06, bottom: 0.08, left: 0.06 }, max_lines: 3, background: "#171717", text_color: "#FFFFFF" } }, locked_rules: [], layout_recipes: [],
  }, [], 1);
  for (const definition of productionTemplateDefinitions) {
    const description = `${definition.summary}\nVisual guidance: ${definition.visualTraits.join("; ")}\nSemantic profile from packaged definition ${definition.id}; source sha256:${hash(definition)}`;
    add("style", definition.id, definition.displayNames["zh-CN"], definition.summary,
      packagedStyleProfile(definition, description), [], 1);
  }
  const previousCurrentStyles = [...owned.values()].filter(value => value.content.metadata.ref.kind === "style").map(value => structuredClone(value.content));
  // Keep old exact revisions in immutable source history; publish active V2 leaves/presets.
  for (const old of previousCurrentStyles) {
    const profile = styleProfileBodySchema.parse(old.body), { id } = old.metadata.ref;
    const drama = id === "onepix-neutral" ? shortDramaStyle("adaptive") : undefined;
    const split = drama ?? packagedStyleAssets(profile);
    owned.delete(key(old.metadata.ref));
    const name = drama?.name ?? old.metadata.name.replace(/毛玻璃/gu, "半透明卡片").replace(/玻璃/gu, "卡片");
    const layout = add("style", `${id}.layout`, `${name} · 排版`, "区域、字级和字幕安全区", split.layout, [], 1);
    const brand = add("style", `${id}.brand`, `${name} · 品牌`, "颜色角色与字体；不对原素材调色", split.brand, [], 1);
    add("style", id, name, drama?.summary ?? old.metadata.summary.replace(/毛玻璃/gu, "半透明卡片"), { schema_version: 2, style_type: "preset", description: drama?.summary ?? profile.description,
      spec: { schema_version: 1, layout, brand, art: null, camera: null } }, [layout, brand], 3);
  }
  for (const orientation of ["portrait", "landscape"] as const) {
    const example = shortDramaStyle(orientation), id = `onepix.short-drama.${orientation}`;
    const layout = add("style", `${id}.layout`, `${example.name} · 排版`, example.summary, example.layout);
    const brand = add("style", `${id}.brand`, `${example.name} · 品牌`, example.summary, example.brand);
    add("style", id, example.name, example.summary, { schema_version: 2, style_type: "preset", description: example.summary,
      spec: { schema_version: 1, layout, brand, art: null, camera: null } }, [layout, brand], 0, ["recommended", "short-drama", orientation]);
  }
  for(const example of curatedGenerationStyles())add("style",example.id,example.name,"可组合的生成意图；样片未评估",example.body);
  for(const example of curatedStyleExamples()){
    const layout=add("style",`${example.id}.layout`,`${example.name} · 排版`,example.summary,example.layout);
    const brand=add("style",`${example.id}.brand`,`${example.name} · 品牌`,"颜色与字体角色",example.brand);
    add("style",example.id,example.name,example.summary,{schema_version:2,style_type:"preset",description:example.summary,spec:{schema_version:1,layout,brand,art:null,camera:null}},[layout,brand],0,["recommended","layout-example"]);
  }
  // Bundled immutable data is the only historical system-source authority.
  // It cannot be supplied by a caller or a user-selected filesystem path.
  const historicalStyles = new Map<string, ResourceOwnedCurrent<unknown>>();
  for (const raw of [...packagedStyleHistory, ...previousPackagedTemplateStyles, ...previousCurrentStyles]) {
    const content = createResourceOwnerSchemas(styleProfileBodySchema).revision.parse(raw);
    const ref = content.metadata.ref;
    if (ref.kind !== "style" || ref.scope.kind !== "global" || content.metadata.origin !== "system"
      || resourceContentDigest(content) !== ref.digest || !owned.has(key(ref))) {
      throw new TypeError("Historical packaged style source is invalid");
    }
    const identity = `${key(ref)}:${ref.revision}:${ref.digest}`;
    if (historicalStyles.has(identity)) throw new TypeError("Duplicate historical packaged style source");
    historicalStyles.set(identity, { content, state: resourceStateSchema.parse({
      ref, state_revision: 0, status: { lifecycle: "live", requested_enabled: false, effective_ref: null,
        validation: { ref, state: "unverified", issues: [] }, projection: { ref, state: "pending", issues: [] } },
    }) });
  }
  const overlay = async (value: ResourceOwnedCurrent<unknown> | undefined) => {
    if (!value) return undefined;
    const current = structuredClone(value), derived = await options.state?.(structuredClone(current.content.metadata.ref));
    if (derived) {
      const state = snapshotResourceOwnerInput(derived, resourceStateSchema);
      if (!sameResourceRevision(state.ref, current.content.metadata.ref)) throw new TypeError("Package availability names another exact source");
      return { content: current.content, state };
    }
    return current;
  };
  const get = async (raw: ResourceIdentity) => {
    const identity = snapshotResourceOwnerInput(raw, resourceIdentitySchema), value = owned.get(key(identity));
    return overlay(value && sameResourceIdentity(value.content.metadata.ref, identity) ? value : undefined);
  };
  const read = async (raw: ResourceRevisionRef) => {
    const ref = snapshotResourceOwnerInput(raw, resourceRevisionRefSchema), value = owned.get(key(ref));
    if (value && sameResourceRevision(value.content.metadata.ref, ref)) return overlay(value);
    // Exact current-policy evidence may prepare pinned work; it never changes the catalog head.
    const historical = historicalStyles.get(`${key(ref)}:${ref.revision}:${ref.digest}`);
    return historical && sameResourceRevision(historical.content.metadata.ref, ref) ? overlay(historical) : undefined;
  };
  const files = Object.freeze<ResourceAttachmentStore>({
    put: custom.put.bind(custom),
    readRange: (context, ref, range) => resourceOwnerResult(async () => {
      requireOwnerScope(context, ref.owner.scope);
      return unwrapResource(await (isSystemId(ref.owner.kind, ref.owner.id) ? cache : custom).readRange(context, ref, range));
    }),
  });
  return Object.freeze({ isSystemId, files, read,
    headers: async (kind?: ResourceIdentity["kind"]) => Promise.all([...owned.values()]
      .filter(value => kind === undefined || value.content.metadata.ref.kind === kind)
      .map(async value => { const current = (await overlay(value))!; return { metadata: current.content.metadata, state: current.state }; })),
    repositoryOptions: <T>(kind: ResourceIdentity["kind"], body: z.ZodType<T>) => {
      const schema = createResourceOwnerSchemas(body).revision;
      const typed = (value: ResourceOwnedCurrent<unknown> | undefined) => value ? { content: schema.parse(value.content), state: value.state } : undefined;
      return { isSystemId,
        getSystem: async (identity: ResourceIdentity) => identity.kind === kind ? typed(await get(identity)) : undefined,
        readSystem: async (ref: ResourceRevisionRef) => ref.kind === kind ? typed(await read(ref)) : undefined,
        readSystemDependency: async (ref: ResourceRevisionRef) => { const value = await read(ref); if (!value) return undefined; return { content: createResourceOwnerSchemas(schemas[ref.kind] as z.ZodType<unknown>).revision.parse(value.content), state: value.state }; },
      };
    },
  });
}
