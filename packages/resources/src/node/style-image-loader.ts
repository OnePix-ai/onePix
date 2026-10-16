import {createHash} from "node:crypto";
import {resourceAttachmentRefSchema,sameResourceIdentity,type ResourceIdentity} from "@onepix/domain";
import {requireOwnerScope,snapshotResourceAccessContext,type ResourceAccessContext,type ResourceAttachmentStore} from "@onepix/application";
import {readStyleAttachment} from "./style-font-loader.js";

/** Reads controlled bytes only. The media kernel freshly decodes the single still image. */
export class StyleImageLoader {
 readonly files:ResourceAttachmentStore;
 constructor(files:ResourceAttachmentStore){this.files=files;}
 async load(raw:ResourceAccessContext,owner:ResourceIdentity,file:unknown,signal:AbortSignal){
  const context=snapshotResourceAccessContext(raw),ref=resourceAttachmentRefSchema.parse(file);
  signal.throwIfAborted();requireOwnerScope(context,owner.scope);
  if(owner.kind!=="style"||!sameResourceIdentity(owner,ref.owner)||!["image/png","image/jpeg","image/webp"].includes(ref.media_type))throw Error("Style image must belong to its exact component owner");
  const bytes=await readStyleAttachment(this.files,context,ref,signal);
  if(createHash("sha256").update(bytes).digest("hex")!==ref.digest)throw Error("Style image differs from its pinned attachment");
  return {ref,bytes};
 }
}
