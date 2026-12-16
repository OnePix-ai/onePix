import { createHash } from "node:crypto";
import { ResourceOwnerError, unwrapResource, type ResourceOwnedVersion, type ResourceMutationContext } from "@onepix/application";
import { sameResourceScope, sameResourceRevision, sameResourceIdentity, type ResourceDescriptor } from "@onepix/domain";
import { describeResource, ResourceSelectionResolver } from "@onepix/library-management";
import type { createDesktopCreationResourceSources } from "./sources.js";
type Sources=Awaited<ReturnType<typeof createDesktopCreationResourceSources>>;
export class ImportSourceInvalidError extends ResourceOwnerError{constructor(){super("validation_failed","Choose a bounded nonempty UTF-8 text or subtitle file");}}
export class ImportCollectionUnavailableError extends ResourceOwnerError{constructor(){super("dependency_conflict","Choose a live user-owned collection for this import");}}
const fields={name:"Imported files",summary:"Files selected by the user",applicability:{stages:[],tags:[],languages:[],condition:""}};
const collectionBody={schema_version:1 as const,subtype:"collection" as const,description:"Files selected by the user"};
const defaultCollectionId = "imported-files";
const explicitImportReason = "Import selected file into the chosen collection";
export function importedKnowledgeId(operationId: string) {
 return `imported-${createHash("sha256").update(operationId).digest("hex")}`;
}
type ImportStep = "collection" | "collection-validate" | "document" | "document-validate" | "document-project";
export function knowledgeImportOperationId(operationId: string, step: ImportStep) {
 return `resource_operation_${createHash("sha256").update(operationId + ":" + step).digest("hex")}`;
}
export async function describeSelectedResource(host:Sources,context:ResourceMutationContext,ref:ResourceDescriptor["ref"]):Promise<ResourceDescriptor>{
 unwrapResource(await new ResourceSelectionResolver({owners:host.repositories,catalog:host.catalog}).resolve(context,{kind:"exact",ref}));
 const version=unwrapResource<ResourceOwnedVersion<unknown>|undefined>(await host.repositories[ref.kind].readVersion(context,ref));
 if(!version)throw new ResourceOwnerError("not_found","Selected revision is unavailable");
 unwrapResource(await new ResourceSelectionResolver({owners:host.repositories,catalog:host.catalog}).resolve(context,{kind:"exact",ref}));
 return describeResource({metadata:version.content.metadata,state:version.recorded_state,defaults:[]},context,{system_protected:host.inventory.isSystemId(ref.kind,ref.id)});
}
/** Only host-granted bytes enter this importer. Immutable attachments are retained on uncertain failure. */
export async function importKnowledgeFile(input:{host:Sources;context:ResourceMutationContext;source:{display_name:string;base64:string};collection_ref?:ResourceDescriptor["ref"];check:()=>Promise<void>;signal:AbortSignal}):Promise<ResourceDescriptor>{
 const { host, signal, check } = input;
 const context=structuredClone(input.context), source=structuredClone(input.source);
 const requestedCollection = input.collection_ref && structuredClone(input.collection_ref);
 const boundary = async () => {
   signal.throwIfAborted();
   await check();
   signal.throwIfAborted();
 };
 await boundary();
 const bytes=Buffer.from(source.base64,"base64");
 if(bytes.length===0||bytes.length>262144||bytes.toString("base64")!==source.base64)throw new ImportSourceInvalidError();
 const extension=source.display_name.split(".").at(-1)?.toLowerCase();
 const format=extension==="txt"?"text":extension==="md"?"markdown":extension==="srt"?"srt":extension==="vtt"?"vtt":undefined;
 if(!format)throw new ImportSourceInvalidError();
 let text:string;
 try{text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{throw new ImportSourceInvalidError();}
 if(!text.trim()||/[\u0000]/u.test(text))throw new ImportSourceInvalidError();
 const step = (name: ImportStep) => ({ ...context, operation_id: knowledgeImportOperationId(context.operation_id, name) });
 const identity={id:importedKnowledgeId(context.operation_id),kind:"knowledge" as const,scope:context.task_scope};
 // Recover original intent evidence before observing today's collection.
 // Lookup errors remain errors: corruption/uncertainty must never authorize retargeting.
 const admissions = host.ownerDependencies.knowledge.admissions;
 // Preserve previously admitted steps. A new document claims the caller's own ID
 // under the same atomic admission as a concurrent save from the other interface.
 const retained = unwrapResource(await admissions.readOriginal(context, step("document").operation_id));
 const documentContext = retained ? step("document") : context;
 const original = retained ?? unwrapResource(await admissions.readOriginal(context, context.operation_id));
 await boundary();
 let collectionRef: ResourceDescriptor["ref"] | undefined;
 let selectedStateRevision: number | undefined;
 if (original) {
   const primary = original.command.primary;
   if (original.command.action !== "create" || primary?.kind !== "content" ||
       !sameResourceIdentity(primary.content.metadata.ref, identity) ||
       primary.content.body.subtype !== "document" ||
       primary.content.body.source.origin.kind !== "imported_file" ||
       primary.content.body.source.origin.display_name !== source.display_name ||
       primary.content.body.source.snapshot.digest !== createHash("sha256").update(bytes).digest("hex") ||
       primary.content.body.source.captured_at !== original.admitted_at) {
     throw new ResourceOwnerError("operation_conflict", "Original import belongs to different source intent");
   }
   collectionRef = primary.content.body.collection;
   // The automatic collection may be reselected by Desktop after an uncertain import.
   // An explicit choice, including the default collection chosen by ID, pins the exact revision.
   if ((original.reason === explicitImportReason || collectionRef.id !== defaultCollectionId) &&
       (!requestedCollection || !sameResourceRevision(requestedCollection, collectionRef))) {
     throw new ResourceOwnerError("operation_conflict", "The original import selected another collection");
   }
 } else {
   const collectionIdentity = requestedCollection
     ? { id: requestedCollection.id, kind: "knowledge" as const, scope: requestedCollection.scope }
     : { id: defaultCollectionId, kind: "knowledge" as const, scope: context.task_scope };
   let collection = unwrapResource(await host.knowledge.get(context, collectionIdentity));
   await boundary();
   if (requestedCollection) {
     if (requestedCollection.kind !== "knowledge" ||
         !sameResourceScope(requestedCollection.scope, context.task_scope) ||
         !collection || collection.content.metadata.origin !== "user" ||
         collection.content.body.subtype !== "collection" ||
         !collection.state.status.effective_ref ||
         !sameResourceRevision(collection.state.status.effective_ref, requestedCollection)) {
       throw new ImportCollectionUnavailableError();
     }
     selectedStateRevision = collection.state.state_revision;
     await describeSelectedResource(host, context, requestedCollection);
     await boundary();
   }
   if (!requestedCollection && collection && (
       collection.content.metadata.origin !== "user" ||
       collection.content.body.subtype !== "collection" ||
       collection.content.body.description !== collectionBody.description ||
       collection.content.metadata.name !== fields.name ||
       collection.state.status.lifecycle !== "live" || !collection.state.status.requested_enabled)) {
     throw new ImportCollectionUnavailableError();
   }
   if (!collection) {
     unwrapResource(await host.knowledge.mutate(step("collection"), {
       schema_version: 1, action: "create", identity: collectionIdentity, fields,
       body: collectionBody, reason: "Import selected file collection"
     }));
     await boundary();
     collection = unwrapResource(await host.knowledge.get(context, collectionIdentity))!;
   }
   if (!collection.state.status.effective_ref) {
     unwrapResource(await host.knowledge.mutate(step("collection-validate"), {
       schema_version: 1, action: "validate", identity: collectionIdentity,
       expected_revision: 0, expected_state_revision: 0,
       reason: "Validate imported files collection structure"
     }));
     await boundary();
     collection = unwrapResource(await host.knowledge.get(context, collectionIdentity))!;
   }
   collectionRef = collection.state.status.effective_ref ?? undefined;
   if (!collectionRef) throw new ImportCollectionUnavailableError();
 }
 const snapshot=unwrapResource(await host.files.put(context,identity,{media_type:"application/octet-stream",bytes}));
 await boundary();
 const content=unwrapResource(await host.files.put(context,identity,{media_type:"text/plain",bytes:new TextEncoder().encode(text)}));
 await boundary();
 if (selectedStateRevision !== undefined) {
   const current = unwrapResource(await host.knowledge.get(context, {
     kind: "knowledge", id: collectionRef.id, scope: collectionRef.scope,
   }));
   if (current?.state.state_revision !== selectedStateRevision || !current.state.status.effective_ref ||
       !sameResourceRevision(current.state.status.effective_ref, collectionRef)) throw new ImportCollectionUnavailableError();
   await boundary();
 }
 const saved = unwrapResource(await host.knowledge.mutate(documentContext, {
   schema_version: 1, action: "create", identity,
   fields: { ...fields, name: source.display_name, summary: "Imported source material" },
   body: {
     schema_version: 1, subtype: "document", collection: collectionRef,
     source: {
       origin: { kind: "imported_file", display_name: source.display_name },
       snapshot, captured_at: original?.admitted_at ?? context.timestamp, attribution: "", usage: { state: "unknown" }
     },
     interpretation: "source_material",
     evidence: { authority: { level: "unassessed", rationale: "" }, inference: null, assessments: [], human_reviews: [] },
     sections: [{ id: "text", title: "Text", format, content }]
   },
   reason: original?.reason ?? (requestedCollection ? explicitImportReason : "Import selected file")
 }));
 await boundary();
 const validated=unwrapResource(await host.knowledge.mutate(step("document-validate"),{schema_version:1,action:"validate",identity,expected_revision:0,expected_state_revision:0,reason:"Validate imported source structure"}));
 await boundary();
 unwrapResource(await host.knowledge.mutate(step("document-project"),{schema_version:1,action:"rebuild_projection",identity,expected_revision:0,expected_state_revision:(validated.completion_receipt??validated.receipt).state_revision!,reason:"Index imported source text"}));
 await boundary();
 const descriptor=await describeSelectedResource(host,context,saved.receipt.resource_ref!);
 await boundary();
 if(!sameResourceRevision(descriptor.ref,saved.receipt.resource_ref!))throw new ResourceOwnerError("revision_conflict","Imported source changed");
 return descriptor;
}
