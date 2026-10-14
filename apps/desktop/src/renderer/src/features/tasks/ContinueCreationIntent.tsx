import { DEFAULT_CREATION_ANALYSIS_LIMITS, creationResearchAuthorizationSchema } from "@onepix/domain";
import { ResearchAuthorizationControls } from "./ResearchAuthorizationControls.js";
import { useEffect, useState } from "react";
import type { TaskSessionDetailViewV1 } from "@onepix/contracts";
import { currentTaskComposition, type CreationResearchAuthorizationV1, type CreationAuthorizationV1 } from "@onepix/domain";
import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { useAgentSession } from "../../hooks/useAgentSession.js";
import { AgentModelSettings } from "./AgentModelSettings.js";
import { TaskSourceControls } from "./TaskSourceControls.js";
import { newTaskSessionOperationId } from "./task-session-identities.js";
const capabilitiesByLabel = {
  "asset.analysis": "理解选定素材",
  "creation.compose": "现有素材重新编排",
  standard: "生成新素材",
  "asset-based": "素材视频",
  "digital-human": "数字人",
  "image-to-video": "图片转视频",
  "action-transfer": "动作迁移",
  "audio-transcription": "音频转写"
} as const;
type Capability = keyof typeof capabilitiesByLabel;
interface Props {
  api: OnePixApi;
  detail: TaskSessionDetailViewV1;
  busy: boolean;
  run(action: () => Promise<TaskSessionDetailViewV1>): Promise<TaskSessionDetailViewV1 | undefined>;
  message?: string;
  onMessageChange?(text: string): void;
}
export function ContinueCreationIntent({
  api,
  detail,
  busy,
  run,
  message,
  onMessageChange
}: Props) {
  const {t} = useI18n();
  const [ownMessage, setOwnMessage] = useState("");
  const text = message ?? ownMessage;
  const [composition, setComposition] = useState(() => currentTaskComposition(detail.agent_composition ?? {
    context_documents: [],
    selected_skills: []
  }) ?? {
    schema_version: 2 as const,
    source_selections: {
      knowledge: [],
      skills: []
    }
  });
  const [valid, setValid] = useState(true);
  const [researchAuthorization,setResearchAuthorization]=useState<CreationResearchAuthorizationV1>();
  const [calls, setCalls] = useState(detail.creation_budget?.max_calls??8);
  const [cost, setCost] = useState(detail.creation_budget?.cost_policy.kind==="bounded"?detail.creation_budget.cost_policy.max_cost_microunits/1_000_000:0);
  const [unknownCost, setUnknownCost] = useState(detail.creation_budget?.cost_policy.kind==="unknown_allowed");
  const ceiling=detail.creation_parent_allowance;
  useEffect(()=>{if(ceiling){setCalls(ceiling.max_calls);setUnknownCost(ceiling.cost_policy?.kind==="unknown_allowed");setCost(ceiling.max_cost_microunits/1_000_000);}},[ceiling?.version,ceiling?.max_calls,ceiling?.max_cost_microunits,ceiling?.cost_policy?.kind]);
  const [capabilities, setCapabilities] = useState<CreationAuthorizationV1["capabilities"]>(["creation.compose"]);
  const [retry, setRetry] = useState<() => Promise<TaskSessionDetailViewV1>>();
  const agent = useAgentSession(api.agent, true, {
    recoverExistingSession: false
  });
  if (!detail.creation) return null;
  const submit = (action: () => Promise<TaskSessionDetailViewV1>) => {
    setRetry(() => action);
    void run(action).then(result => {
      if (result) {
        setRetry(undefined);
        setOwnMessage("");
        onMessageChange?.("");
      }
    });
  };
  const expandBudget=()=>{
    if(!ceiling||!detail.creation)return;
    const request={schema_version:1 as const,task_session_id:detail.task_session_id,operation_id:newTaskSessionOperationId(),expected_revision:detail.creation.aggregate_revision,expected_allowance_version:ceiling.version,max_calls:calls,cost_policy:unknownCost?{kind:"unknown_allowed" as const}:{kind:"bounded" as const,max_cost_microunits:Math.round(cost*1_000_000)}};
    const action=()=>api.taskSession.creationBudgetExpand(request);setRetry(()=>action);void run(action).then(result=>{if(result)setRetry(undefined);});
  };
  const begin = () => {
    const request = {
      schema_version: 1 as const,
      task_session_id: detail.task_session_id,
      expected_revision: detail.creation!.aggregate_revision,
      document_revision: detail.creation!.document_revision,
      expected_metadata_revision: detail.revision,
      operation_id: newTaskSessionOperationId(),
      message: text.trim(),
      agent_composition: composition,
      ...(researchAuthorization ? {research_authorization:researchAuthorization} : {}),
      creation_authorization: {
        schema_version: 1 as const,
        execution_policy: {
          mode: "interactive" as const
        },
        capabilities: [...capabilities],
        ...(capabilities.includes("asset.analysis")?{analysis:detail.creation_analysis??{schema_version:1 as const,modes:["vision" as const,"transcription" as const,"document" as const,"video" as const],limits:DEFAULT_CREATION_ANALYSIS_LIMITS}}:{}),
        budget: {
          max_calls: calls,
          cost_policy: unknownCost ? {
            kind: "unknown_allowed" as const
          } : {
            kind: "bounded" as const,
            max_cost_microunits: Math.round(cost * 1_000_000)
          }
        }
      }
    };
    submit(() => api.taskSession.creationNewIntent(request));
  };
  const disabled = Boolean(researchAuthorization && !creationResearchAuthorizationSchema.safeParse(researchAuthorization).success) || busy || !valid || !text.trim() || !capabilities.length || !Number.isSafeInteger(calls) || calls < 1 || calls > 1000 || (!unknownCost && (!Number.isFinite(cost) || cost < 0 || cost > 1_000_000));
  return <details className="creation-intent">
    <summary>继续修改</summary>
    <p>继续修改现有作品，保留已完成的素材。可在下方调整本轮模型、参考资料和可用能力；调用仍计入原总预算。</p>
    {message === undefined ? <label className="field-label">
      <span>新一轮修改要求</span>
      <textarea aria-label="新一轮修改要求" value={ownMessage} disabled={busy} onChange={event => setOwnMessage(event.target.value)} />
    </label> : <p>修改要求：{text || "请在上方输入修改要求"}</p>}
    {agent.availability?.available ? <AgentModelSettings availability={agent.availability} disabled={busy} {...composition.model_overrides ? {
      modelOverrides: composition.model_overrides
    } : {}} onChange={model_overrides => setComposition({
      ...composition,
      model_overrides
    })} /> : <p>使用当前默认模型；如模型暂不可用，授权和作品仍会保存。</p>}
    <TaskSourceControls api={api.taskResources} target={{
      kind: "task",
      task_session_id: detail.task_session_id
    }} selected={composition.source_selections} disabled={busy} onChange={async source_selections => {
      setComposition({
        ...composition,
        source_selections
      });
    }} onValidityChange={setValid} />
    <ResearchAuthorizationControls value={researchAuthorization} disabled={busy} onChange={setResearchAuthorization}/>
    <fieldset className="creation-intent-capabilities">
      <legend>本轮可用能力</legend>
      {(Object.keys(capabilitiesByLabel) as Capability[]).map(capability => <label key={capability}>
        <input type="checkbox" checked={capabilities.includes(capability)} disabled={busy} onChange={event => setCapabilities(event.target.checked ? [...capabilities, capability] : capabilities.filter(value => value !== capability))} />
        {capabilitiesByLabel[capability]}
      </label>)}
    </fieldset>
    <div className="creation-intent-budget">
      <label className="field-label"><span>最多调用次数</span>
        <input type="number" min={1} max={1000} value={calls} disabled={busy&&!ceiling} onChange={event => setCalls(Number(event.target.value))} />
      </label>
      {!unknownCost ? <label className="field-label"><span>{t("creation.maxCost")}</span>
        <input aria-label={t("creation.maxCost")} type="number" min={0} max={1_000_000} step={0.01} value={cost} disabled={busy&&!ceiling} onChange={event => setCost(Math.max(0, Math.min(1_000_000, Number(event.target.value) || 0)))} />
        <small>{t("creation.boundedHint")}</small>
      </label> : null}
    </div>
    <label className="creation-intent-cost"><input type="checkbox" checked={unknownCost} disabled={busy&&!ceiling} onChange={event => setUnknownCost(event.target.checked)} />允许价格未知的调用</label>
    {ceiling?<p>作品累计上限：{ceiling.max_calls} 次。已用及结果未知的调用继续计入。</p>:null}
    {ceiling?<button className="secondary-button" disabled={!Number.isSafeInteger(calls)||calls<ceiling.max_calls||calls>1000||!unknownCost&&(ceiling.cost_policy?.kind==="unknown_allowed"||!Number.isFinite(cost)||cost*1_000_000<ceiling.max_cost_microunits)||calls===ceiling.max_calls&&unknownCost===(ceiling.cost_policy?.kind==="unknown_allowed")&&(unknownCost||Math.round(cost*1_000_000)===ceiling.max_cost_microunits)} onClick={expandBudget}>明确增加作品累计预算</button>:null}
    <div className="creation-actions">
      <button className="secondary-button" disabled={Boolean(disabled)} onClick={begin}>授权并开始新一轮交互创作</button>
      {retry ? <button className="secondary-button" disabled={busy} onClick={() => submit(retry)}>重试原授权</button> : null}
    </div>
  </details>;
}
