import { createHash } from "node:crypto";
import { canonicalCreationValue, unwrapResource, type ResourceIntentAdmission, type ResourceMutationContext } from "@onepix/application";
import { sameResourceIdentity } from "@onepix/domain";
import { readOwnedResourceBytes, type SkillEvaluationRequest, type SkillResourceBody } from "@onepix/library-management";
import { compileSkillBundleV2, type SkillBundleFileV2 } from "@onepix/skills";
import type { createDesktopCreationResourceSources } from "./sources.js";

const same = (a: unknown, b: unknown) => canonicalCreationValue(a) === canonicalCreationValue(b);
const digest = (value: unknown) => createHash("sha256").update(canonicalCreationValue(value)).digest("hex");
type Sources = Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;

/** Shared exact source proof. The caller separately verifies its original creator or settings authority. */
export async function verifySkillEvaluationSource(input: {
  readonly context: ResourceMutationContext;
  readonly request: SkillEvaluationRequest;
  readonly sources: Sources;
  readonly expectedIntentDigest?: string;
  readonly check: () => Promise<void>;
}): Promise<ResourceIntentAdmission<SkillResourceBody>> {
  const { context, request, sources, check } = input;
  await check();
  const { repository, admissions } = sources.ownerDependencies.skill;
  if (request.binding.operation_id !== context.operation_id) throw Error("Skill evaluation source operation differs");
  const admission = unwrapResource(await admissions.readOriginal(context, context.operation_id));
  if (!admission || admission.actor !== context.actor || admission.admitted_at !== context.timestamp || !same(admission.task_scope, context.task_scope) || input.expectedIntentDigest && admission.intent_digest !== input.expectedIntentDigest || admission.command.action !== "validate" || admission.command.primary?.kind !== "state" || !same(admission.command.primary.state.ref, request.binding.resource_ref) || admission.command.primary.expected_revision !== request.binding.resource_ref.revision) throw Error("Skill evaluation original resource admission is missing or changed");
  const committed = await repository.lookupOperation(context, admission.operation_id, admission.command_digest);
  if (committed.status !== "committed" || committed.receipt.operation_id !== context.operation_id || committed.receipt.command_digest !== admission.command_digest) throw Error("Skill evaluation original resource commit is missing");
  const source = unwrapResource(await repository.readRevision(context, request.binding.resource_ref));
  if (!source || !same(source.metadata.ref, request.binding.resource_ref) || !same(source.body.examples, request.examples) || digest(source.body.examples) !== request.binding.examples_digest) throw Error("Skill evaluation exact source/examples differ");
  const files: SkillBundleFileV2[] = [{ path: "SKILL.md", encoding: "utf8", media_type: "text/markdown", content: source.body.markdown }];
  for (const file of source.body.files) {
    if (!sameResourceIdentity(file.ref.owner, source.metadata.ref)) throw Error("Skill evaluation attachment owner differs");
    const bytes = await readOwnedResourceBytes(sources.files, context, file.ref);
    if (await sources.bytesDigest.digest(bytes) !== file.ref.digest) throw Error("Skill evaluation source bytes differ");
    files.push({ path: file.path, encoding: file.encoding, media_type: file.ref.media_type, content: file.encoding === "utf8" ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : Buffer.from(bytes).toString("base64") });
  }
  const bundle = await compileSkillBundleV2({ schema_version: 2, manifest: source.body.manifest, files }, sources.bytesDigest);
  if (!same(bundle, request.bundle) || bundle.bundle_digest !== request.binding.bundle_digest) throw Error("Skill evaluation original compiled method differs");
  await check();
  return admission;
}
