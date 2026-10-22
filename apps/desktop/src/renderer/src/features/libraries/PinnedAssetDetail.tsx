import {useEffect,useState} from "react";
import {sameResourceScope,type AssetVersionRefV1} from "@onepix/domain";
import type {SettingsResourceValue} from "@onepix/contracts";
import type {OnePixApi} from "../../../../preload/api.js";
import {useI18n} from "../../localization/LocaleProvider.js";
type Detail=Extract<SettingsResourceValue,{kind:"read_asset"}>;
/** Uses the existing scoped settings boundary; never derives a native file path. */
export function PinnedAssetDetail({api,reference}:{api:OnePixApi["taskResources"];reference:AssetVersionRefV1}){
 const {t}=useI18n();const [version,setVersion]=useState(reference),[detail,setDetail]=useState<Detail>(),[failed,setFailed]=useState(false),[attempt,setAttempt]=useState(0);
 useEffect(()=>{setVersion(reference);},[reference]);
 useEffect(()=>{let active=true;setDetail(undefined);setFailed(false);void api.settings({target:{kind:"workspace",...(version.scope.kind==="project"?{project_id:version.scope.project_id}:{})},action:{kind:"read_asset",version}}).then(result=>{if(!active)return;if(result.kind!=="settings"||result.value.kind!=="read_asset"||(result.value.version.asset_id!==version.asset_id||result.value.version.revision!==version.revision||result.value.version.digest!==version.digest||!sameResourceScope(result.value.version.scope,version.scope)))throw Error("asset_detail_reference_mismatch");setDetail(result.value);}).catch(()=>{if(active)setFailed(true);});return()=>{active=false;};},[api,version,attempt]);
 const current=detail?.current_version,earlier=current&&(current.digest!==version.digest||current.revision!==version.revision);
 return <section className="project-file-preview"><strong>{detail?.manifest.name??version.asset_id}</strong><small>{version.asset_id} · @{version.revision}</small><code>{version.digest}</code>{failed?<p role="alert">{t("resourceActivity.previewUnavailable")} <button className="secondary-button" onClick={()=>setAttempt(value=>value+1)}>{t("common.retry")}</button></p>:!detail?<p role="status">{t("common.loading")}</p>:<><p>{t(detail.archived?"resourceActivity.state.archived":"resourceActivity.state.saved")}</p><p>{t("resourceActivity.assetManifestOnly")}</p>{earlier?<><p>{t("resourceActivity.historical")}</p><button className="secondary-button" onClick={()=>setVersion(current)}>{t("resourceActivity.currentVersion")} @{current.revision}</button></>:null}{version.digest!==reference.digest?<button className="secondary-button" onClick={()=>setVersion(reference)}>{t("resourceActivity.originalVersion")} @{reference.revision}</button>:null}<pre className="project-file-text-preview">{JSON.stringify(detail.manifest,null,2)}</pre></>}</section>;
}
