import type {TaskSessionDetailViewV1} from "@onepix/contracts";
import type {TaskSessionApi} from "../../../../preload/task-session-api.js";
import {useI18n} from "../../localization/LocaleProvider.js";
import {CreationPreview} from "./CreationWork.js";
/** Uses the existing disclosure/preview controls; all labels and media are projected by the native owner. */
export function ProductionWorkDetails({api,detail}:{api:TaskSessionApi;detail:TaskSessionDetailViewV1}){
 const {t}=useI18n(),value=detail.creation_production;if(!value)return null;
 return <section aria-label={t("creation.production.title")}><h4>{t("creation.production.title")}</h4><p>{t("creation.production.unassessed")}</p>
 {value.assets.map(asset=><details key={asset.id}><summary>{asset.name}</summary>{asset.views.map(view=><div key={view.id}><span>{t(`creation.production.view.${view.angle}`)}</span><CreationPreview api={api} detail={detail} artifact={view.artifact}/></div>)}</details>)}
 {value.roles.length?<ul>{value.roles.map(role=><li key={role.id}>{role.name}{role.voice_id?` · ${role.voice_id}`:""}</li>)}</ul>:null}
 {value.dialogue.map(line=><p key={line.id}><strong>{value.roles.find(role=>role.id===line.role_id)?.name??line.role_id}</strong>：<span>{line.text}</span></p>)}
 {value.boards.length?<details><summary>{t("creation.production.boards")}</summary>{value.boards.map((board,index)=><div key={board.shot_id}><span>{t("creation.work.shot",{index:index+1})}</span><CreationPreview api={api} detail={detail} artifact={board.artifact}/></div>)}</details>:null}
 </section>;
}
