import { useEffect, useState } from "react";
import type { ResourceRevisionRef } from "@onepix/domain";
import type { OnePixApi } from "../../../../preload/api.js";
import { readSettingsBody } from "./ResourceSettingsData.js";
import { useI18n } from "../../localization/LocaleProvider.js";

/** A receipt stays pinned while the existing editor manages the current head. */
export function PinnedResourcePreview({api,reference,current}:{readonly api:OnePixApi["taskResources"];readonly reference?:ResourceRevisionRef|undefined;readonly current?:ResourceRevisionRef|undefined}){
 const {t}=useI18n();const [open,setOpen]=useState(false),[body,setBody]=useState<string>(),[failed,setFailed]=useState(false);
 const identity=reference?JSON.stringify(reference):"";
 useEffect(()=>{setOpen(false);setBody(undefined);setFailed(false);},[api,identity]);
 useEffect(()=>{if(!open||!reference)return;let active=true;setBody(undefined);setFailed(false);void readSettingsBody(api,reference,()=>{if(!active)throw Error("stale_reference_preview");}).then(value=>{if(active)setBody(JSON.stringify(value,null,2));}).catch(()=>{if(active)setFailed(true);});return()=>{active=false;};},[api,identity,open]);
 if(!reference||!current||reference.digest===current.digest&&reference.revision===current.revision)return null;
 return <section className="library-detail-state"><p>{t("resourceActivity.historical")}</p><details open={open} onToggle={event=>setOpen(event.currentTarget.open)}><summary>{t("resourceActivity.exactReference")} @{reference.revision}</summary><code>{reference.digest}</code>{failed?<p role="alert">{t("resourceActivity.previewUnavailable")}</p>:body?<pre className="resource-pinned-preview">{body}</pre>:<p role="status">{t("common.loading")}</p>}</details></section>;
}
