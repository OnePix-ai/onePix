import { createHash } from "node:crypto";
import type { ZodType } from "zod";
import type { CreationCliRequest } from "@onepix/agent-execution";
import { portableJsonSchemaFromZod } from "@onepix/agent-contracts";
import {
  actionTransferInputSchema, assetBasedInputSchema, assetBasedInputStructureSchema, audioTranscriptionInputSchema,
  canonicalCreationValue, digitalHumanInputSchema, frameCutInputSchema, imageToVideoInputSchema, motionMediaKind, standardInputSchema,
  type CapabilitySelection,
} from "@onepix/application";
import { episodeManifestSchema } from "@onepix/application/batch";
import { MAX_TASK_RESOURCE_BYTES } from "@onepix/persistence";
import { readTemporaryVideoHostingEnabled } from "./internal/main/temporary-media-hosting.js";
import { bailianPartnerInput, bailianPartnerVideo, isDashScopeWan3Selection, supportsQwenVisionVideo, videoSourceImportPolicy, videoSourceImportPurpose, type VideoSourceImportPurpose, pipelineRequestSchema, type PipelineRequestV1, type ResourceRef, type TemplateBundleRef } from "@onepix/domain";
import { bailianTranscriptionInput, isModelCapabilityCandidate, type CredentialRef, type ProviderRegistryLease } from "@onepix/model-ports";
import { validateTemplateParameters } from "@onepix/resources";
import type { createNodeCreationHost } from "./host.js";
import { createAtomicFileAdapter } from "./internal/main/atomic-file-adapter.js";
import { ProviderVoiceCatalogStore } from "./internal/main/provider-voice-catalog-store.js";

type CatalogRequest = Extract<CreationCliRequest, { command: "production-catalog" }>["input"];
type PreflightRequest = Extract<CreationCliRequest, { command: "preflight" }>["input"];
type EngineHost = Awaited<ReturnType<typeof createNodeCreationHost>>;
type Path = readonly (string | number)[];
type Capability = "text" | "vision" | "image" | "speech" | "video" | "transcription";
type MediaKind = "image" | "video" | "audio";
type SpeechSettings = {
  readonly reference_audio: ResourceRef | null;
  readonly selection: CapabilitySelection;
  readonly speed: number;
  readonly voice_id: string;
};
interface ModelInput {
  readonly path: Path;
  readonly capability: Capability;
  readonly selection: CapabilitySelection;
  readonly speech?: SpeechSettings;
  readonly localVideo?: boolean;
  readonly localBailianAudio?: boolean;
}
interface ResourceInput {
  readonly path: Path;
  readonly reference: ResourceRef;
  readonly mediaKind: MediaKind;
  readonly purpose?: VideoSourceImportPurpose | undefined;
  readonly partnerPolicy?: ReturnType<typeof bailianPartnerInput> | undefined;
  readonly audioPolicy?: ReturnType<typeof bailianTranscriptionInput>;
  readonly assetVideo?: boolean;
}
function motionResource(path: Path, kind: MediaKind, reference: ResourceRef, selection: CapabilitySelection): ResourceInput {
  const partner = bailianPartnerVideo(selection);
  return { ...resource(path, kind, reference), ...(partner ? {partnerPolicy: bailianPartnerInput(partner, kind)}
    : {purpose: videoSourceImportPurpose(selection, kind)}) };
}

interface TemplateInput {
  readonly path: Path;
  readonly reference: TemplateBundleRef;
  readonly parameters: Readonly<Record<string, unknown>> | null;
}
interface PipelineChecks {
  readonly models: readonly ModelInput[];
  readonly resources: readonly ResourceInput[];
  readonly templates?: readonly TemplateInput[];
  readonly retainedSources?: readonly Path[];
}

export interface CliProductionOptions {
  readonly isEpisodeBatch: (taskId:string) => Promise<boolean>;
  readonly host: Pick<EngineHost, "layout" | "providerHost" | "taskResourceStore" | "taskWorkspaceStore" | "taskSessions" |
    "projectRepository" | "resolveFfmpegRuntime" | "templateCatalog" | "bundleLoader" | "validateDigitalHumanVideo">;
  readonly canRender: (signal: AbortSignal) => Promise<boolean>;
  readonly credentials?: { configured(reference: CredentialRef): Promise<boolean> } | undefined;
}

const pipelineVersion = "1.0.0";

export function canonicalCliStartRequest(
  request: PipelineRequestV1,
  original?: PipelineRequestV1,
): PipelineRequestV1 {
  if (request.pipeline_version !== pipelineVersion) return request;
  const schema = request.pipeline_id === "standard" ? standardInputSchema
    : request.pipeline_id === "asset-based" ? assetBasedInputSchema : undefined;
  if (!schema || original && canonicalCreationValue(original) === canonicalCreationValue(request)) return request;
  // The production barrier compares the stored request with the parsed checkpoint input.
  return pipelineRequestSchema.parse({ ...request, input: schema.parse(request.input) });
}

const details = {
  IDENTITY_CONFLICT: "Choose a task ID that is not already used by an episode batch.",
  UNSUPPORTED_PIPELINE: "Select an installed direct pipeline and version from production-catalog.",
  INVALID_PIPELINE_INPUT: "Supply a valid input for this pipeline. See its production-catalog schema.",
  WORKSPACE_UNAVAILABLE: "Check the selected project, task and workspace binding in onePix.",
  ASSET_SCOPE_MISMATCH: "Admit the asset to this exact task before using it.",
  ASSET_UNAVAILABLE: "Select the asset again in the task workspace.",
  ASSET_MEDIA_TYPE: "Select an asset of the required media type.",
  ASSET_MEDIA_LIMIT: "Select an asset within this model’s size limit.",
  AUDIO_URL_REQUIRED: "Supply an HTTP(S) or DashScope temporary OSS URL for Wan 3 audio on this endpoint.",
  VIDEO_URL_REQUIRED: "Supply an HTTP(S) or DashScope temporary OSS URL for video on this endpoint.",
  RETAINED_SOURCE_REVIEW_REQUIRED: "Check the selected previous production source in the onePix task workspace.",
  MODEL_UNAVAILABLE: "Select a compatible installed model or workflow in onePix Settings.",
  CREDENTIAL_UNAVAILABLE: "Check this provider's credentials in onePix Settings.",
  VOICE_UNAVAILABLE: "Select a compatible voice, speed and reference-audio setting in onePix.",
  TEMPLATE_UNAVAILABLE: "Select an installed template or check its layout settings in onePix.",
  INVALID_TEMPLATE_PARAMETERS: "Use parameters supported by the selected template.",
  RENDER_UNAVAILABLE: "Check the installed onePix native style runtime and its integrity manifest.",
  FFMPEG_UNAVAILABLE: "Check the FFmpeg runtime for this onePix installation.",
} as const;
type IssueCode = keyof typeof details;
type Issue = Readonly<{ code: IssueCode; path: Path; detail: string }>;
const issue = (code: IssueCode, path: Path): Issue => ({ code, path, detail: details[code] });
const ffmpegIssue = () => issue("FFMPEG_UNAVAILABLE", ["host", "ffmpeg"]);

function preflightResult(input: PreflightRequest["input"], issues: readonly Issue[]) {
  const { pipeline_id, pipeline_version } = input;
  return { status: issues.length === 0 ? "ready" as const : "failed" as const,
    value: { schema_version: 1 as const, pipeline_id, pipeline_version, ready: issues.length === 0, issues } };
}

export function ffmpegUnavailablePreflight(input: PreflightRequest["input"]) {
  return preflightResult(input, [ffmpegIssue()]);
}

const model = (path: Path, capability: Capability, selection: CapabilitySelection): ModelInput =>
  ({ path, capability, selection });
const resource = (path: Path, mediaKind: MediaKind, reference: ResourceRef): ResourceInput =>
  ({ path, mediaKind, reference });

function speechSettings(speech: SpeechSettings | null): { models: ModelInput[]; resources: ResourceInput[] } {
  if (speech === null) return { models: [], resources: [] };
  return {
    models: [{ ...model(["speech", "selection"], "speech", speech.selection), speech }],
    resources: speech.reference_audio ? [resource(["speech", "reference_audio"], "audio", speech.reference_audio)] : [],
  };
}

type Authored = Pick<import("@onepix/application").StandardInputV2, "authoring" | "template" | "template_params" | "bgm" | "speech">;
function authoredSettings(input: Authored) {
  const checks = speechSettings(input.speech);
  const templates: TemplateInput[] = [{ path: ["template"], reference: input.template, parameters: input.template_params }];
  const retainedSources: Path[] = [];
  if (input.bgm.music) checks.resources.push(resource(["bgm", "music"], "audio", input.bgm.music));
  if (input.authoring?.recipe) templates.push({ path: ["authoring", "recipe"], reference: input.authoring.recipe.bundle, parameters: input.authoring.recipe.parameters });
  for (const [index, shot] of (input.authoring?.shots ?? []).entries()) {
    const path = ["authoring", "shots", index];
    if (shot.source && shot.visual_kind !== "graphic") checks.resources.push(resource([...path, "source"], shot.animation?.mode === "provider" ? "image" : shot.visual_kind, shot.source));
    if (shot.source_work || shot.source_artifact) retainedSources.push([...path, shot.source_work ? "source_work" : "source_artifact"]);
    if (shot.selection && shot.visual_kind !== "graphic") checks.models.push(model([...path, "selection"], shot.visual_kind, shot.selection));
    if (shot.animation?.mode === "provider") checks.models.push(model([...path, "animation", "selection"], "video", shot.animation.selection));
    if (shot.recipe) templates.push({ path: [...path, "recipe"], reference: shot.recipe.bundle, parameters: shot.recipe.parameters });
  }
  for (const [trackIndex, track] of (input.authoring?.effect_tracks ?? []).entries()) {
    for (const [clipIndex, clip] of track.clips.entries()) checks.resources.push(resource(["authoring", "effect_tracks", trackIndex, "clips", clipIndex, "source"], "audio", clip.source));
  }
  return { ...checks, templates, retainedSources };
}

function definePipeline<Input>(schema: ZodType<Input>, inspect: (input: Input) => PipelineChecks, structure: ZodType = schema) {
  return {
    structure,
    checks(input: unknown): PipelineChecks | readonly Issue[] {
      const parsed = schema.safeParse(input);
      if (parsed.success) return inspect(parsed.data);
      return parsed.error.issues.slice(0, 24).map(value => issue("INVALID_PIPELINE_INPUT", ["input", "input", ...safeInputPath(value.path)]));
    },
  };
}

const pipelines = {
  standard: definePipeline(standardInputSchema, input => {
    const shared = authoredSettings(input);
    return { ...shared, models: [model(["text_selection"], "text", input.text_selection), ...shared.models,
      ...("mode" in input.visual ? [] : [model(["visual"], "image", input.visual)])] };
  }),
  "asset-based": definePipeline(assetBasedInputSchema, input => {
    const shared = authoredSettings(input);
    return { ...shared, models: [model(["text_selection"], "text", input.text_selection), model(["analysis_selection"], "vision", input.analysis_selection), ...shared.models,
      ...(input.animation.mode === "none" ? [] : [model(["animation", "selection"], "video", input.animation.selection)])],
    resources: [...shared.resources, ...input.assets.map(({ kind, resource: ref }, index) => ({
      ...resource(["assets", index, "resource"], kind, ref),
      ...(kind === "video" && { assetVideo: true, purpose: supportsQwenVisionVideo(input.analysis_selection) ? "qwen-vision" as const : undefined }),
    }))] };
  }, assetBasedInputStructureSchema),
  "digital-human": definePipeline(digitalHumanInputSchema, input => {
    const speech = speechSettings(input.speech);
    return { models: [model(["text_selection"], "text", input.text_selection), ...speech.models,
      model(["video", "selection"], "video", input.video.selection),
      ...(input.mode === "product" ? [model(["presenter", "selection"], "image", input.presenter.selection)] : [])],
    resources: [resource(["character"], "image", input.character), ...speech.resources,
      ...(input.mode === "product" ? [resource(["product"], "image", input.product)] : [])] };
  }),
  "image-to-video": definePipeline(imageToVideoInputSchema, input => ({
    models: [{ ...model(["selection"], "video", input.selection),
      localBailianAudio: (isDashScopeWan3Selection(input.selection) || !!bailianPartnerVideo(input.selection)?.audioTracks) && input.media?.some(item => item.kind === "reference_audio" && "resource" in item) === true,
      localVideo: input.media?.some(item => motionMediaKind(item.kind) === "video" && "resource" in item) === true }],
    resources: [
      ...input.images.map((reference, index) => motionResource(["images", index], "image", reference, input.selection)),
      ...(input.media ?? []).flatMap((item,index) => "resource" in item
        ? [motionResource(["media", index, "resource"], motionMediaKind(item.kind), item.resource, input.selection)] : []),
    ],
  })),
  "action-transfer": definePipeline(actionTransferInputSchema, input => ({
    models: [model(["selection"], "video", input.selection)],
    resources: [resource(["character_image"], "image", input.character_image), resource(["reference_video"], "video", input.reference_video)],
  })),
  "audio-transcription": definePipeline(audioTranscriptionInputSchema, input => ({
    models: [model(["selection"], "transcription", input.selection)],
    resources: [{
      ...resource(["audio"], "audio", input.audio),
      ...(input.selection.provider_id === "dashscope" && { audioPolicy: bailianTranscriptionInput(input.selection.model_id) }),
    }],
  })),
  "creation.compose": definePipeline(frameCutInputSchema, () => ({ models: [], resources: [] })),
  "short-drama": definePipeline(episodeManifestSchema, () => ({ models: [], resources: [] })),
  "series-production": definePipeline(episodeManifestSchema, () => ({ models: [], resources: [] })),
};

const unsafeMapFields = new Set(["parameters", "template_params"]);
function safeInputPath(path: readonly PropertyKey[]): Path {
  const result: (string | number)[] = [];
  for (const segment of path.slice(0, 12)) {
    if (typeof segment !== "number" && (typeof segment !== "string" || !/^[a-z_]{1,48}$/u.test(segment))) break;
    result.push(segment);
    if (typeof segment === "string" && unsafeMapFields.has(segment)) break;
  }
  return result;
}

function sameSelection(a: CapabilitySelection, b: CapabilitySelection) {
  return a.model_id === b.model_id && a.profile_id === b.profile_id && a.provider_id === b.provider_id && a.workflow_id === b.workflow_id;
}

function catalogPage<Item>(items: readonly Item[], request: CatalogRequest) {
  const digest = createHash("sha256").update(JSON.stringify([request.section, items])).digest("hex");
  const offset = request.cursor ? Number(request.cursor.slice(65)) : 0;
  if (request.cursor && (!request.cursor.startsWith(`${digest}:`) || !Number.isSafeInteger(offset) || offset >= items.length)) {
    throw Object.assign(new Error("Production catalog changed"), { code: "REVISION_CONFLICT" });
  }
  const end = offset + request.limit;
  return { schema_version: 1 as const, section: request.section, items: items.slice(offset, end), catalog_digest: digest,
    ...(end < items.length ? { next_cursor: `${digest}:${end}` } : {}) };
}

function unavailable(signal: AbortSignal) {
  signal.throwIfAborted();
  return false;
}

function installedConstraint<Value>(resolve: () => Value) {
  try {
    return resolve();
  } catch {
    // A catalog can list a configured model whose runtime capabilities are still unavailable.
    return undefined;
  }
}

export function createCliProductionPorts(options: CliProductionOptions) {
  const { host } = options;
  const voices = new ProviderVoiceCatalogStore(createAtomicFileAdapter(host.layout.configRoot, "voice-catalogs.json"));

  async function credentialStatus(lease: ProviderRegistryLease, selection: CapabilitySelection, signal: AbortSignal) {
    const profile = lease.snapshot.profiles.find(row => row.profile_id === selection.profile_id && row.provider_id === selection.provider_id);
    if (!profile) return { requires_credentials: false, credential_available: false };
    const required = profile.credential_ref !== undefined || (profile.credential_kind !== "none" && profile.credential_required !== false);
    const available = !required || (profile.credential_ref !== undefined && !!options.credentials &&
      await options.credentials.configured(profile.credential_ref).catch(() => unavailable(signal)));
    return { requires_credentials: required, credential_available: available };
  }

  async function catalog(request: CatalogRequest, signal: AbortSignal = new AbortController().signal) {
    signal.throwIfAborted();
    if (request.section === "pipelines") {
      const items = Object.entries(pipelines).map(([pipeline_id, pipeline]) => ({
        pipeline_id, pipeline_version: pipelineVersion, requires_template_rendering: pipeline_id === "standard" || pipeline_id === "asset-based",
        input_schema: portableJsonSchemaFromZod(pipeline.structure, { reuseDefinitions: true }),
      }));
      return { status: "ready" as const, value: catalogPage(items, request) };
    }
    if (request.section === "templates") {
      return { status: "ready" as const, value: catalogPage((await host.templateCatalog.list(signal)).filter(row => !row.hidden), request) };
    }
    const lease = host.providerHost.retainCurrent();
    try {
      const defaults = { execution: lease.defaults, ...(lease.snapshot.agent_defaults.planning ? { planning: lease.snapshot.agent_defaults.planning } : {}) };
      if (request.section === "workflows") {
        return { status: "ready" as const, value: { ...catalogPage(lease.workflow_catalog, request), defaults } };
      }
      const models = lease.catalog.map(({ alias, profile_id, model: entry }) => ({
        alias,
        selection: { profile_id, provider_id: entry.provider_id, model_id: entry.model_id },
        model_version: entry.version, verified: entry.verified,
        capabilities: entry.capabilities.filter(capability => isModelCapabilityCandidate(entry, capability)),
        input_modalities: entry.input_modalities, output_modalities: entry.output_modalities, parameter_schema: entry.parameter_schema,
      }));
      if (request.section === "voices") {
        const page = catalogPage(models.filter(row => row.capabilities.includes("speech")), request);
        const items = await Promise.all(page.items.map(async ({ selection }) => {
          signal.throwIfAborted();
          const result = await voices.load(selection.profile_id, selection.model_id) ??
            await host.providerHost.listVoices(selection.profile_id, selection.model_id).catch(() => {
              signal.throwIfAborted();
              return { catalog: null, custom_voice_id_allowed: false };
            });
          return {
            selection,
            voices: result.catalog?.provider_id === selection.provider_id ? result.catalog.voices : [],
            stale: result.catalog?.stale ?? false,
            custom_voice_id_allowed: result.custom_voice_id_allowed,
          };
        }));
        return { status: "ready" as const, value: { ...page, items, defaults } };
      }
      const page = catalogPage(models, request);
      const motion = page.items.some(row => row.capabilities.includes("video")) ? await host.providerHost.listImageToVideoCapabilities(lease) : [];
      const checks = new Map<string, ReturnType<typeof credentialStatus>>();
      const items = await Promise.all(page.items.map(async row => {
        signal.throwIfAborted();
        const { selection, capabilities } = row;
        const motionRoute = motion.find(entry => sameSelection(entry.selection, selection));
        const current = checks.get(selection.profile_id) ?? credentialStatus(lease, selection, signal);
        checks.set(selection.profile_id, current);
        const video_input_roles = capabilities.includes("video") ? installedConstraint(() => lease.videoInputRoles(selection)) : undefined;
        const speech_configuration = capabilities.includes("speech") ? installedConstraint(() => lease.speechConfiguration?.(selection)) : undefined;
        const image_configuration = capabilities.includes("image") ? installedConstraint(() => lease.imageConfiguration?.(selection)) : undefined;
        const image_input_roles = capabilities.includes("image") ? installedConstraint(() => lease.imageInputRoles?.(selection)) : undefined;
        const imageProduction = capabilities.includes("image")
          ? installedConstraint(() => lease.productionCapabilities?.(selection, "image")) : undefined;
        return {
          ...row,
          ...await current,
          ...(video_input_roles ? { video_input_roles } : {}),
          ...(motionRoute?.media_roles ? { media_roles: motionRoute.media_roles } : {}),
          ...(motionRoute?.local_audio_upload === undefined ? {} : {local_audio_upload:motionRoute.local_audio_upload}),
          ...(motionRoute?.local_video_upload === undefined ? {} : {local_video_upload:motionRoute.local_video_upload}),
          ...(motionRoute?.local_video_max_bytes === undefined ? {} : {local_video_max_bytes:motionRoute.local_video_max_bytes}),
          ...(speech_configuration ? { speech_configuration } : {}),
          ...(image_configuration ? { image_configuration } : {}),
          ...(image_input_roles ? { image_input_roles } : {}),
          ...(imageProduction ? { production_capabilities: [imageProduction] } : {}),
        };
      }));
      return { status: "ready" as const, value: { ...page, items, defaults } };
    } finally {
      lease.release();
    }
  }

  async function checkModel(input: ModelInput, lease: ProviderRegistryLease, pipelineId: string, signal: AbortSignal) {
    const { path, capability, selection, speech } = input;
    try {
      const route = pipelineId === "image-to-video" ? await host.providerHost.listImageToVideoCapabilities(lease)
        : pipelineId === "action-transfer" ? await host.providerHost.listActionTransferCapabilities() : undefined;
      if (route && !route.some(row => sameSelection(row.selection, selection))) return issue("MODEL_UNAVAILABLE", path);
      if (input.localBailianAudio && !route?.some(row => sameSelection(row.selection, selection) && "local_audio_upload" in row && row.local_audio_upload === true)) {
        return issue("AUDIO_URL_REQUIRED", path);
      }
      if (input.localVideo && !route?.some(row => sameSelection(row.selection, selection) && "local_video_upload" in row && row.local_video_upload === true)) {
        return issue("VIDEO_URL_REQUIRED", path);
      }
      if (selection.workflow_id) {
        if (!lease.workflow_catalog.some(row => row.profile_id === selection.profile_id && row.workflow.provider_id === selection.provider_id &&
          row.workflow.model_id === selection.model_id && row.workflow.workflow_id === selection.workflow_id &&
          row.workflow.capabilities.some(value => value === capability))) return issue("MODEL_UNAVAILABLE", path);
        lease.resolveWorkflow(selection, selection.workflow_id);
      } else if (capability === "text") lease.resolveText(selection);
      else if (capability === "vision") lease.resolveVision(selection);
      else if (capability === "image") lease.resolveImage(selection);
      else if (capability === "speech") lease.resolveSpeech(selection);
      else if (capability === "transcription") lease.resolveTranscription(selection);
      else lease.resolveVideo(selection);
      if (pipelineId === "digital-human" && capability === "video") {
        await host.validateDigitalHumanVideo(lease, selection, signal);
      }
      if (!(await credentialStatus(lease, selection, signal)).credential_available) {
        const missing = issue("CREDENTIAL_UNAVAILABLE", path);
        return options.credentials ? missing : { ...missing,
          detail: "This host cannot access desktop credentials. Run preflight with the installed desktop CLI Skill." };
      }
      if (speech && !selection.workflow_id) {
        const config = lease.speechConfiguration?.(selection);
        if (config && (speech.speed < config.speed.min || speech.speed > config.speed.max ||
          (speech.reference_audio !== null && !config.reference_audio) ||
          (config.voice_ids !== null && !config.custom_voice_id_allowed && !config.voice_ids.includes(speech.voice_id)))) {
          return issue("VOICE_UNAVAILABLE", [...path.slice(0, -1)]);
        }
      }
      return undefined;
    } catch {
      signal.throwIfAborted();
      return issue("MODEL_UNAVAILABLE", path);
    }
  }

  async function checkResource(input: ResourceInput, taskId: PreflightRequest["task_id"], signal: AbortSignal) {
    if (input.reference.task_id !== taskId) return issue("ASSET_SCOPE_MISMATCH", input.path);
    try {
      const { mediaType, size } = await host.taskResourceStore.withStream(input.reference, async source => {
        for await (const _chunk of source.chunks) signal.throwIfAborted();
        return { mediaType: source.mediaType, size: source.size };
      }, signal);
      const policy = input.purpose ? videoSourceImportPolicy(input.purpose, input.mediaKind) : input.partnerPolicy ?? input.audioPolicy;
      if (!mediaType.startsWith(`${input.mediaKind}/`) || policy && (!input.assetVideo || size > MAX_TASK_RESOURCE_BYTES) && !policy.mediaTypes.some(mime => mime === mediaType)) {
        return issue("ASSET_MEDIA_TYPE", input.path);
      }
      if (input.assetVideo && size > MAX_TASK_RESOURCE_BYTES &&
        (!policy || !await readTemporaryVideoHostingEnabled(host.layout.configRoot))) return issue("ASSET_MEDIA_LIMIT", input.path);
      return policy && size > policy.maxBytes ? issue("ASSET_MEDIA_LIMIT", input.path) : undefined;
    } catch {
      signal.throwIfAborted();
      return issue("ASSET_UNAVAILABLE", input.path);
    }
  }

  async function checkTemplate(input: TemplateInput, signal: AbortSignal) {
    const { id, version, digest } = input.reference;
    const bundle = await host.bundleLoader.load(id, version, digest, signal).catch(() => undefined);
    signal.throwIfAborted();
    if (!bundle) return issue("TEMPLATE_UNAVAILABLE", input.path);
    try {
      validateTemplateParameters(bundle.manifest.parameters, input.parameters ?? {});
      return undefined;
    } catch {
      return issue("INVALID_TEMPLATE_PARAMETERS", input.path);
    }
  }

  async function preflight(request: PreflightRequest, signal: AbortSignal = new AbortController().signal) {
    signal.throwIfAborted();
    const { pipeline_id, pipeline_version } = request.input;
    const finish = (issues: readonly Issue[]) => preflightResult(request.input, issues);
    const pipeline = Object.hasOwn(pipelines, pipeline_id) && pipeline_version === pipelineVersion
      ? pipelines[pipeline_id as keyof typeof pipelines] : undefined;
    if (!pipeline) return finish([issue("UNSUPPORTED_PIPELINE", ["input", "pipeline_id"])]);
    const checks = pipeline.checks(request.input.input);
    if (!("models" in checks)) return finish(checks);
    try {
      const { project_id, output_policy } = request.workspace;
      if (await options.isEpisodeBatch(request.task_id)) return finish([issue("IDENTITY_CONFLICT", ["task_id"])]);
      const [project, existing, session] = await Promise.all([
        project_id ? host.projectRepository.get(project_id) : undefined,
        host.taskWorkspaceStore.load(request.task_id),
        request.task_session_id ? host.taskSessions.get(request.task_session_id) : undefined,
      ]);
      if ((project_id && !project) || (existing && (existing.project_id !== project_id || existing.output_policy !== output_policy)) ||
        (request.task_session_id && (!session || session.project_id !== project_id || session.output_policy !== output_policy))) {
        return finish([issue("WORKSPACE_UNAVAILABLE", ["workspace"])]);
      }
    } catch {
      signal.throwIfAborted();
      return finish([issue("WORKSPACE_UNAVAILABLE", ["workspace"])]);
    }
    const lease = host.providerHost.retainCurrent();
    try {
      const issues = (checks.retainedSources ?? []).map(path => issue("RETAINED_SOURCE_REVIEW_REQUIRED", ["input", "input", ...path]));
      for (const input of checks.models) {
        const diagnostic = await checkModel({ ...input, path: ["input", "input", ...input.path] }, lease, pipeline_id, signal);
        if (diagnostic) issues.push(diagnostic);
      }
      for (const input of checks.resources) {
        const diagnostic = await checkResource({ ...input, path: ["input", "input", ...input.path] }, request.task_id, signal);
        if (diagnostic) issues.push(diagnostic);
      }
      for (const input of checks.templates ?? []) {
        const diagnostic = await checkTemplate({ ...input, path: ["input", "input", ...input.path] }, signal);
        if (diagnostic) issues.push(diagnostic);
      }
      if (checks.templates && !await options.canRender(signal).catch(() => unavailable(signal))) {
        issues.push(issue("RENDER_UNAVAILABLE", ["host", "render"]));
      }
      // Both Bailian endpoints send the admitted audio bytes directly.
      // Ark transcription still requires local audio normalization.
      const requiresFfmpeg = pipeline_id !== "audio-transcription" ||
        checks.models.some(({ selection }) => !["aliyun-token-plan", "dashscope"].includes(selection.provider_id));
      if (requiresFfmpeg && !await host.resolveFfmpegRuntime().then(() => true).catch(() => unavailable(signal))) {
        issues.push(ffmpegIssue());
      }
      signal.throwIfAborted();
      return finish(issues);
    } finally {
      lease.release();
    }
  }

  return { catalog, preflight };
}
