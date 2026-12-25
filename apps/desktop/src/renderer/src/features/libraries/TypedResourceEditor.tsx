import { ManagementAction, ManagementInput, ManagementCheckbox } from "@onepix/dsh-integration/client";
import { VideoPlayer } from "../media/VideoPlayer.js";
import { useEffect, useRef, useState } from "react";
import { isShortDramaCaptionStyle, stylePreviewCaseSchema,styleRequiresLocalProjection,creationStageSchema, sameResourceRevision, styleSourceBodySchema, type StylePreviewCase,type ResourceDescriptor, type ResourceRevisionRef, type ResourceScope, type StyleProfileBody, type StyleSourceBody } from "@onepix/domain";
import { skillResourceBodySchema, type SkillResourceBody } from "@onepix/library-management";
import type { SettingsResourceAction, SettingsResourceValue } from "@onepix/contracts";
import { StyleAssetFields } from "../render-styles/StyleAssetFields.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { readSettingsBody, settingsCall, type ResourceSettingsProps, type SettingsRecord } from "./ResourceSettingsData.js";
import { ResourceDetailStatus, ResourceDiagnostics, resourceDetailLabel } from "./ResourceDetailStatus.js";

type Kind = "skill" | "style";
type Body = SkillResourceBody | StyleSourceBody;
interface Props extends Pick<ResourceSettingsProps, "api" | "projects"> {
  readonly kind: Kind;
  readonly record?: SettingsRecord;
  readonly scope: ResourceScope;
  readonly busy: boolean;
  readonly mutate: (scope: ResourceScope, action: SettingsResourceAction) => Promise<boolean>;
  readonly onSaved: () => void;
  readonly onUseStyle?: (ref: import("@onepix/domain").StyleRevisionRef) => void;
}
const defaultSkill = (id: string): SkillResourceBody => skillResourceBodySchema.parse({
  schema_version: 1,
  manifest: { schema_version: 2, id, version: "1.0.0", description: "Describe when and how to use this method", capabilities: ["text"], dependencies: { commands: [], skills: [] }, permissions: { browser: false, scripts: false, credential_slots: [], network_hosts: [], workspace_prefixes: [] }, execution: { worker_role: "editor", max_turns: 1, max_retries: 0, completion_artifact_kinds: ["text"] } },
  markdown: `---\nname: ${id}\ndescription: Describe when and how to use this method\n---\nWrite the method instructions here.`, files: [], resource_dependencies: [],
  examples: [{ id: "case.one", input: "Example input", execution: { kind: "text" }, criteria: [{ id: "result", instruction: "Describe the expected result" }] }],
});
const bodyFor = (kind: Kind, record: SettingsRecord | undefined, id: string): Body | undefined => record ? kind === "skill" ? skillResourceBodySchema.safeParse(record.body).data : styleSourceBodySchema.safeParse(record.body).data : kind === "skill" ? defaultSkill(id) : undefined;
function nextDraftId(prefix:string,existing:readonly string[]){let index=1;while(existing.includes(`${prefix}.${index}`))index++;return `${prefix}.${index}`;}

export function TypedResourceEditor({ api, projects, kind, record, scope: initialScope, busy: requestBusy, mutate, onSaved, onUseStyle }: Props) {
  const { t } = useI18n();
  const initialId = record?.descriptor.ref.id ?? `${kind}.user-${Date.now().toString(36)}`;
  const [base, setBase] = useState(record?.descriptor);
  const [id, setId] = useState(initialId);
  const [name, setName] = useState(record?.descriptor.name ?? "");
  const [summary, setSummary] = useState(record?.descriptor.summary ?? "");
  const [condition, setCondition] = useState(record?.descriptor.applicability.condition ?? "");
  const [stages, setStages] = useState<readonly (typeof creationStageSchema.options)[number][]>(record?.descriptor.applicability.stages ?? []);
  const [scope, setScope] = useState<ResourceScope>(record?.descriptor.ref.scope ?? initialScope);
  const [body, setBody] = useState<Body | undefined>(() => bodyFor(kind, record, initialId));
  const [advanced, setAdvanced] = useState(false);
  const [advancedJson, setAdvancedJson] = useState("");
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string>();
  const [cloneId, setCloneId] = useState("");
  const [history, setHistory] = useState<ResourceRevisionRef[]>();
  const [historyRef, setHistoryRef] = useState<ResourceRevisionRef>();
  const [historyText, setHistoryText] = useState("");
  const [fileText, setFileText] = useState("");
  const [dependencyQuery,setDependencyQuery]=useState("");
  const [dependencyCandidates,setDependencyCandidates]=useState<ResourceDescriptor[]>([]);
  const [preview, setPreview] = useState<Extract<SettingsResourceValue,{kind:"style_preview_media"}>>();
  const [previewCase,setPreviewCase]=useState<StylePreviewCase["id"]|"representative">("representative");
  const [previewAspect,setPreviewAspect]=useState<StylePreviewCase["aspect"]>("9:16");
  const [previewIssues,setPreviewIssues]=useState<string[]>([]);
  const protectedStyle = base?.system_protected && kind === "style";
  const stockShortDrama = protectedStyle && isShortDramaCaptionStyle(base.ref.id);
  const stockSummary = stockShortDrama ? t("styleAssets.shortDramaSummary") : undefined;
  const savedStyle = kind === "style" ? styleSourceBodySchema.safeParse(record?.body).data : undefined;
  const titlePreviewCase = savedStyle?.schema_version === 2 && (
    savedStyle.style_type === "preset" && savedStyle.spec.title_font !== undefined ||
    savedStyle.style_type === "layout" && savedStyle.spec.title_font !== undefined && savedStyle.spec.title_visible === false
  );
  const defaultCase = stockShortDrama || titlePreviewCase ? "short-drama-presentation" : protectedStyle ? "scene-long-zh" : undefined;
  const caseId = previewCase === "representative" ? defaultCase : previewCase;
  const sample: StylePreviewCase | undefined = caseId ? { schema_version: 1, id: caseId, aspect: previewAspect } : undefined;
  const [previewState, setPreviewState] = useState<"idle"|"loading"|"ready"|"missing"|"error">("idle");
  const generation = useRef(0);
  const locked = Boolean(base?.system_protected || base && !base.allowed_operations.includes("update"));
  const busy = requestBusy || Boolean(!dirty && record && base && (record.descriptor.ref.digest !== base.ref.digest || record.descriptor.state_revision !== base.state_revision));
  const loadCurrent = () => {
    if (!record) return;
    setBase(record.descriptor); setId(record.descriptor.ref.id); setName(record.descriptor.name);
    setSummary(record.descriptor.summary); setCondition(record.descriptor.applicability.condition);
    setStages(record.descriptor.applicability.stages); setScope(record.descriptor.ref.scope);
    setBody(bodyFor(kind, record, record.descriptor.ref.id)); setAdvancedJson(""); setFileText("");
  };
  useEffect(() => { if (!dirty) loadCurrent(); }, [record]);
  useEffect(() => () => { generation.current++; }, []);
  const changed = (update: () => void) => { setDirty(true); update(); };
  // Editing is a loose draft: empty intermediate values remain visible and only save validates.
  const updateSkill = (update: (current: SkillResourceBody) => SkillResourceBody) => changed(() => setBody(current => update(current as SkillResourceBody)));
  const updateStyle = (update: (current: StyleProfileBody) => StyleProfileBody) => changed(() => setBody(current => update(current as StyleProfileBody)));
  const method = kind === "skill" ? body as SkillResourceBody | undefined : undefined;
  const styleSource = kind === "style" ? body as StyleSourceBody | undefined : undefined;
  const sourceOnlyStyle=Boolean(styleSource&&!styleRequiresLocalProjection(styleSource));
  const style = styleSource?.schema_version === 1 ? styleSource : undefined;
  const defaultPreviewKey = kind === "style" && base?.status.projection.state === "ready" && base.status.projection.manifest_ref && base.status.effective_ref && sameResourceRevision(base.ref,base.status.effective_ref) ? `${base.ref.digest}:${base.status.projection.manifest_ref.digest}` : undefined;
  const previewSource = base && record?.descriptor.status.lifecycle === "live" && sameResourceRevision(base.ref, record.descriptor.ref) ? base.ref : undefined;
  const previewKey = sample ? previewSource && `${previewSource.digest}:${sample.id}:${sample.aspect}` : defaultPreviewKey;
  const loadPreview = async (ref: ResourceRevisionRef, token: number) => {
    setPreviewState("loading"); setPreview(undefined);setPreviewIssues([]);
    try {
      const result=await settingsCall(api,ref.scope,{kind:"style_preview_media",ref:{...ref,kind:"style"},...(sample?{sample}:{})});
      if(token!==generation.current)return;
      if(result.kind==="style_preview_unavailable"){setPreviewState(result.state==="pending"?"loading":result.issues.length?"error":"missing");setPreviewIssues(result.issues);return;}
      if(result.kind!=="style_preview_media")throw Error("Style preview access was not granted");
      setPreview(result);setPreviewState("ready");
    }catch(failure){if(token===generation.current){setPreviewState("error");setPreviewIssues([String(failure)]);}}
  };
  useEffect(() => {
    const token=++generation.current;
    if(!previewKey || !base){setPreview(undefined);setPreviewState("idle");return;}
    void loadPreview(base.ref,token);
    return()=>{generation.current++;};
  },[previewKey,api]);
  const renderPreview=async()=>{
    if(!sample||!previewSource||dirty)return;
    const token = generation.current;
    try {
      const prepared = await mutate(previewSource.scope, { kind: "prepare_style_preview", ref: { ...previewSource, kind: "style" }, sample });
      if (prepared && token === generation.current) await loadPreview(previewSource, ++generation.current);
    } catch (failure) {
      if (token === generation.current) { setPreviewIssues([String(failure)]); setPreviewState("error"); }
    }
  };
  const operation = (value: ResourceDescriptor["allowed_operations"][number]) => base?.allowed_operations.includes(value) ?? false;
  const toggleAdvanced = () => {
    if (!advanced) { setAdvancedJson(JSON.stringify(body, null, 2)); setAdvanced(true); setError(undefined); return; }
    try {
      const candidate: unknown = JSON.parse(advancedJson);
      setBody(kind === "skill" ? skillResourceBodySchema.parse(candidate) : styleSourceBodySchema.parse(candidate));
      setAdvanced(false); setAdvancedJson(""); setError(undefined); setDirty(true);
    } catch (failure) { setError(String(failure)); }
  };
  const save = async () => {
    if (busy || locked) return;
    try {
      const source = advanced && advancedJson.trim() ? JSON.parse(advancedJson) as unknown : body;
      const parsed = kind === "skill" ? skillResourceBodySchema.parse(source) : styleSourceBodySchema.parse(source);
      const fields = { name, summary, applicability: { stages: [...stages], tags: base?.applicability.tags ?? [], languages: base?.applicability.languages ?? [], condition } };
      const action: SettingsResourceAction = kind === "skill" ? { kind: "save_skill", id, expected_revision: base?.ref.revision ?? null, fields, body: parsed as SkillResourceBody } : { kind: "save_style", id, expected_revision: base?.ref.revision ?? null, fields, body: parsed as StyleSourceBody };
      if (await mutate(scope, action)) { setDirty(false); onSaved(); }
    } catch (failure) { setError(String(failure)); }
  };
  const upgradeStyle=async()=>{
    if(!base||locked||busy||dirty)return;
    try{if(await mutate(scope,{kind:"upgrade_style",ref:{...base.ref,kind:"style"}})){setDirty(false);onSaved();}}catch(failure){setError(String(failure));}
  };
  const lifecycle = async (action: "validate" | "rebuild_projection" | "trash" | "restore") => {
    if (!base) return;
    await mutate(scope, { kind: "lifecycle", resource_kind: kind, id, expected_revision: base.ref.revision, expected_state_revision: base.state_revision, action });
  };
  const changeDefault = async (target: ResourceRevisionRef | null) => {
    if (!base) return;
    try {
      const value = await settingsCall(api, scope, { kind: "get_default", resource_kind: kind });
      if (value.kind !== "get_default") throw Error("recovery_required");
      const displayed = base.default_bindings.find(binding => binding.kind === kind && binding.purpose === "creation");
      if (target === null && (!displayed?.target || !value.binding?.target || displayed.revision !== value.binding.revision || !sameResourceRevision(displayed.target, value.binding.target))) throw Error("revision_conflict");
      await mutate(scope, { kind: "set_default", resource_kind: kind, expected_revision: value.binding?.revision ?? null, target });
    } catch (failure) { setError(String(failure)); }
  };
  const readHistory = async () => {
    if (!base) return;
    try {
      const refs: ResourceRevisionRef[] = []; let cursor: Extract<SettingsResourceAction, {kind:"history"}>["cursor"];
      for (let page = 0; page < 128; page++) {
        const result = await settingsCall(api, scope, { kind: "history", identity: { kind, id, scope }, ...(cursor ? { cursor } : {}) });
        if (result.kind !== "history") throw Error("recovery_required");
        refs.push(...result.page.items);
        if (!result.page.next_cursor) break;
        if (page === 127 || cursor && result.page.next_cursor.offset <= cursor.offset) throw Error("cursor_invalid");
        cursor = result.page.next_cursor;
      }
      setHistory(refs);
    } catch (failure) { setError(String(failure)); }
  };
  const readFile = async (path: string) => {
    if (!base) return;
    const epoch = ++generation.current;
    try {
      let text = "", offset = 0;
      for (let page = 0; page < 64; page++) {
        const result = await settingsCall(api, scope, { kind: "read_skill_file", ref: { ...base.ref, kind: "skill" }, path, offset, limit: 65536 });
        if (epoch !== generation.current) return;
        if (result.kind !== "read_skill_file" || result.page.offset !== offset) throw Error("recovery_required");
        text += result.page.text;
        if (result.page.next_offset === undefined) { setFileText(text); return; }
        if (result.page.next_offset <= offset) throw Error("cursor_invalid");
        offset = result.page.next_offset;
      }
      throw Error("recovery_required");
    } catch (failure) { if (epoch === generation.current) setError(String(failure)); }
  };
  const findDependencies=async()=>{
    try{
      const value=await settingsCall(api,scope,{kind:"list",resource_kind:"skill",query:dependencyQuery,lifecycle:"live"});
      if(value.kind!=="list")throw Error("recovery_required");
      setDependencyCandidates(value.page.items.filter(item=>item.ref.kind==="skill"&&Boolean(item.status.effective_ref)));
    }catch(failure){setError(String(failure));}
  };
  const addDependency=async(descriptor:ResourceDescriptor)=>{
    const ref=descriptor.status.effective_ref;
    if(!ref||ref.kind!=="skill"||ref.id===id&&JSON.stringify(ref.scope)===JSON.stringify(scope))return;
    try{
      const dependency=await readSettingsBody(api,ref);
      if(!("manifest" in dependency))throw Error("Selected dependency is not a Skill Bundle V2");
      updateSkill(current=>{
        if(current.resource_dependencies.some(existing=>sameResourceRevision(existing,ref))||current.manifest.dependencies.skills.some(existing=>existing.id===dependency.manifest.id))return current;
        return {...current,resource_dependencies:[...current.resource_dependencies,ref],manifest:{...current.manifest,dependencies:{...current.manifest.dependencies,skills:[...current.manifest.dependencies.skills,{id:dependency.manifest.id,version:dependency.manifest.version}]}}};
      });
      setDependencyCandidates([]);setDependencyQuery("");
    }catch(failure){setError(String(failure));}
  };
  return <form aria-label={kind === "skill" ? t("skill.details") : t("renderStyles.previewHeading")} className="library-detail-form typed-resource-editor" onSubmit={event => { event.preventDefault(); void save(); }}>
    {base ? <ResourceDetailStatus descriptor={base} /> : null}
    {kind==="skill"&&record?.skill_trial_issues?.length?<div className="library-detail-state"><ResourceDiagnostics issues={record.skill_trial_issues}/></div>:null}
    {kind==="skill"&&record?.skill_trials?.length?<section className="library-detail-state" aria-label={t("skill.trialEvidence")}>{record.skill_trials.map(trial=><div key={trial.trial_id}><p>{t("skill.trialStatus",{state:resourceDetailLabel(t,"trial",trial.state)})}</p><p>{trial.trial_id} · @{trial.candidate_ref.revision}</p><ResourceDiagnostics issues={trial.issues}/>{trial.evidence.map(item=><p key={item.action_event_id}>{item.command} · {resourceDetailLabel(t,"action",item.status)}<br/><code>{item.action_event_id}</code></p>)}</div>)}</section>:null}
    {!base ? <label>{t(kind === "skill" ? "skill.id" : "renderStyles.field.name")}<ManagementInput className="library-control" value={id} required onChange={event => { const value = event.target.value; changed(() => { setId(value); if (kind === "skill") setBody(current => current ? { ...current, manifest: { ...(current as SkillResourceBody).manifest, id: value }, markdown: (current as SkillResourceBody).markdown.replace(/^name: .*$/mu, `name: ${value}`) } as SkillResourceBody : current); }); }} /></label> : null}
    <label>{t("resourceSettings.name")}<ManagementInput className="library-control" value={name} required disabled={busy || locked} onChange={event => changed(() => setName(event.target.value))} /></label>
    <label>{t("resourceSettings.summary")}<ManagementInput className="library-control" value={stockSummary ?? summary} disabled={busy || locked} onChange={event => changed(() => setSummary(event.target.value))} /></label>
    <label>{t("resourceSettings.applicability")}<ManagementInput className="library-control" value={condition} disabled={busy || locked} onChange={event => changed(() => setCondition(event.target.value))} /></label>
    <fieldset className="typed-resource-stages" disabled={busy || locked}><legend>{t("skill.stages")}</legend><div className="typed-resource-stages-options">{creationStageSchema.options.map(stage => <ManagementCheckbox key={stage} label={t(`skill.stage.${stage}`)} checked={stages.includes(stage)} onChange={checked => changed(() => setStages(current => checked ? [...current, stage] : current.filter(value => value !== stage)))} />)}</div></fieldset>
    <label>{t("library.scope")}<select className="library-control" disabled={Boolean(base) || busy} value={scope.kind === "global" ? "global" : `project:${scope.project_id}`} onChange={event => changed(() => setScope(event.target.value === "global" ? { kind: "global" } : { kind: "project", project_id: event.target.value.slice(8) }))}><option value="global">{t("library.scope.global")}</option>{projects.map(project => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}</select></label>
    {method ? <>
      <label>{t("skill.version")}<ManagementInput className="library-control" value={method.manifest.version} disabled={busy || locked || advanced} onChange={event => updateSkill(current => ({ ...current, manifest: { ...current.manifest, version: event.target.value } }))} /></label>
      <label>{t("skill.description")}<ManagementInput className="library-control" value={method.manifest.description} disabled={busy || locked || advanced} onChange={event => updateSkill(current => ({ ...current, manifest: { ...current.manifest, description: event.target.value } }))} /></label>
      <label>{t("skill.instructions")}<textarea rows={8} value={method.markdown} disabled={busy || locked || advanced} onChange={event => updateSkill(current => ({ ...current, markdown: event.target.value }))} /></label>
      <fieldset disabled={busy || locked || advanced}>
        <legend>{t("skill.examples")}</legend>
        {method.examples.map((example,index)=><div className="typed-resource-example" key={index}>
          <label>{t("skill.exampleId")}<ManagementInput className="library-control" value={example.id} onChange={event=>updateSkill(current=>({...current,examples:current.examples.map((value,at)=>at===index?{...value,id:event.target.value}:value)}))}/></label>
          <label>{t("skill.exampleInput")}<textarea rows={2} value={example.input} onChange={event=>updateSkill(current=>({...current,examples:current.examples.map((value,at)=>at===index?{...value,input:event.target.value}:value)}))}/></label>
          <ManagementCheckbox label={t("skill.textCase")} checked={example.execution?.kind==="text"} onChange={checked=>updateSkill(current=>({...current,examples:current.examples.map((value,at)=>at===index?{...value,...(checked?{execution:{kind:"text" as const}}:{execution:undefined})}:value)}))}/>
          {example.criteria.map((criterion,criterionIndex)=><div key={criterionIndex}>
            <label>{t("skill.criterionId")}<ManagementInput className="library-control" value={criterion.id} onChange={event=>updateSkill(current=>({...current,examples:current.examples.map((value,at)=>at===index?{...value,criteria:value.criteria.map((entry,atCriterion)=>atCriterion===criterionIndex?{...entry,id:event.target.value}:entry)}:value)}))}/></label>
            <label>{t("skill.criterion")}<ManagementInput className="library-control" value={criterion.instruction} onChange={event=>updateSkill(current=>({...current,examples:current.examples.map((value,at)=>at===index?{...value,criteria:value.criteria.map((entry,atCriterion)=>atCriterion===criterionIndex?{...entry,instruction:event.target.value}:entry)}:value)}))}/></label>
            <ManagementAction className="library-control" type="button" disabled={example.criteria.length<=1} onClick={()=>updateSkill(current=>({...current,examples:current.examples.map((value,at)=>at===index?{...value,criteria:value.criteria.filter((_,atCriterion)=>atCriterion!==criterionIndex)}:value)}))}>{t("skill.removeCriterion")}</ManagementAction>
          </div>)}
          <ManagementAction className="library-control" type="button" disabled={example.criteria.length>=8} onClick={()=>updateSkill(current=>({...current,examples:current.examples.map((value,at)=>at===index?{...value,criteria:[...value.criteria,{id:nextDraftId("criterion",value.criteria.map(entry=>entry.id)),instruction:"Expected result"}]}:value)}))}>{t("skill.addCriterion")}</ManagementAction>
          <ManagementAction className="library-control" type="button" disabled={method.examples.length<=1} onClick={()=>updateSkill(current=>({...current,examples:current.examples.filter((_,at)=>at!==index)}))}>{t("skill.removeExample")}</ManagementAction>
        </div>)}
        <ManagementAction className="library-control" type="button" disabled={method.examples.length>=16} onClick={()=>updateSkill(current=>({...current,examples:[...current.examples,{id:nextDraftId("case",current.examples.map(example=>example.id)),input:"Example input",execution:{kind:"text"},criteria:[{id:"result",instruction:"Expected result"}]}]}))}>{t("skill.addExample")}</ManagementAction>
      </fieldset>
      <fieldset disabled={busy || locked || advanced}>
        <legend>{t("skill.dependencies")}</legend>
        {method.resource_dependencies.map((ref,index)=><div key={JSON.stringify(ref)}>
          <span>{ref.id} @{ref.revision} · {method.manifest.dependencies.skills[index]?.version}</span>
          <ManagementAction className="library-control" type="button" onClick={()=>updateSkill(current=>({...current,resource_dependencies:current.resource_dependencies.filter((_,at)=>at!==index),manifest:{...current.manifest,dependencies:{...current.manifest.dependencies,skills:current.manifest.dependencies.skills.filter((_,at)=>at!==index)}}}))}>{t("skill.removeDependency")}</ManagementAction>
        </div>)}
        <label>{t("skill.findDependency")}<ManagementInput className="library-control" value={dependencyQuery} onChange={event=>setDependencyQuery(event.target.value)}/></label>
        <ManagementAction className="library-control" type="button" onClick={()=>void findDependencies()}>{t("skill.searchDependency")}</ManagementAction>
        {dependencyCandidates.map(descriptor=><ManagementAction className="library-control" key={JSON.stringify(descriptor.ref)} type="button" disabled={!descriptor.status.effective_ref||descriptor.ref.id===id} onClick={()=>void addDependency(descriptor)}>{descriptor.name} @{descriptor.status.effective_ref?.revision}</ManagementAction>)}
      </fieldset>
      <p>{t("skill.files")}: {method.files.length}</p>
      {method.files.map((file,index)=><div key={file.path}><ManagementAction className="library-control" type="button" onClick={()=>void readFile(file.path)}>{file.path}</ManagementAction><ManagementAction className="library-control" type="button" disabled={busy||locked||advanced} onClick={()=>updateSkill(current=>({...current,files:current.files.filter((_,at)=>at!==index)}))}>{t("skill.removeFile")}</ManagementAction></div>)}
      {fileText?<pre>{fileText}</pre>:null}
    </> : null}
    {styleSource?.schema_version === 2 ? <><label>{t("renderStyles.field.description")}<textarea rows={4} value={stockSummary ?? styleSource.description} disabled={busy || locked || advanced} onChange={event => changed(() => setBody({...styleSource,description:event.target.value}))}/></label><StyleAssetFields body={styleSource} disabled={busy || locked || advanced} api={api} scope={scope} onChange={next=>changed(()=>setBody(next))}/></> : null}
    {style ? <><p>{t("styleAssets.upgradeExplanation")}</p><ManagementAction className="library-control" type="button" disabled={busy||locked||dirty} onClick={()=>void upgradeStyle()}>{t("styleAssets.upgrade")}</ManagementAction><label>{t("renderStyles.field.description")}<textarea rows={4} value={style.description} disabled={busy || locked || advanced} onChange={event => updateStyle(current => ({ ...current, description: event.target.value }))} /></label><label>{t("renderStyles.field.useCases")}<ManagementInput className="library-control" value={style.guidance.intent.use_cases.join(", ")} disabled={busy || locked || advanced} onChange={event => updateStyle(current => ({ ...current, guidance: { ...current.guidance, intent: { ...current.guidance.intent, use_cases: event.target.value.split(",").map(value => value.trim()).filter(Boolean) } } }))} /></label>{(["accent", "ink", "muted", "surface"] as const).map(color => <label key={color}>{color}<input type="color" value={style.rules.colors[color]} disabled={busy || locked || advanced||color==="accent"||color==="muted"} title={color==="accent"||color==="muted"?t("styleAssets.legacyUnbound"):undefined} onChange={event => updateStyle(current => ({ ...current, rules: { ...current.rules, colors: { ...current.rules.colors, [color]: event.target.value.toUpperCase() } } }))} /></label>)}<p>{t("styleAssets.legacyUnbound")}</p><p>{t("skill.files")}: {style.guidance.reference_images.length} · {t("renderStyles.field.font")}: {style.rules.fonts.length}</p></> : null}
    {styleSource && !sourceOnlyStyle ? <div className="render-style-preview-media" data-testid="style-preview-media">
      <p className="library-detail-state">{t("styleAssets.localPreview")}</p>
      <label>{t("styleAssets.previewCase")}<select className="library-control" value={previewCase} onChange={event=>setPreviewCase(event.target.value as typeof previewCase)}><option value="representative">{t(defaultCase === "short-drama-presentation" ? "styleAssets.case.short-drama-presentation" : "styleAssets.case.default")}</option>{stylePreviewCaseSchema.shape.id.options.filter(value=>value!==defaultCase).map(value=><option key={value} value={value}>{t(`styleAssets.case.${value}`)}</option>)}</select></label>
      <label>{t("styleAssets.previewAspect")}<select className="library-control" value={previewAspect} disabled={!sample} onChange={event=>setPreviewAspect(event.target.value as typeof previewAspect)}>{["9:16","16:9","1:1"].map(value=><option key={value} value={value}>{value}</option>)}</select></label>
      {sample?<><ManagementAction className="library-control" type="button" disabled={busy||dirty||!previewSource} onClick={()=>void renderPreview()}>{t("styleAssets.renderLocal")}</ManagementAction><p>{dirty?t("styleAssets.saveBeforePreview"):t("styleAssets.cachePreview")}</p></>:null}
      {previewIssues.length?<div role="status"><ResourceDiagnostics issues={previewIssues}/></div>:null}{previewState==="loading"?<p role="status">{t("common.loading")}</p>:null}{preview?<><VideoPlayer label={t("renderStyles.previewHeading")} poster={preview.thumbnail.url} src={preview.video.url} onError={()=>setPreviewState("error")}/><ManagementAction className="library-control" type="button" onClick={()=>{if(base)void loadPreview(base.ref,++generation.current);}}>{t("resourceSettings.refresh")}</ManagementAction></>:null}{previewState==="error"?<p role="alert">{t("renderStyles.previewMediaUnavailable")}</p>:null}{!previewKey||previewState==="missing"?<p>{t("renderStyles.previewNotReady")}</p>:null}</div> : null}
    {body ? <div className="typed-resource-advanced"><ManagementAction className="library-control" type="button" aria-expanded={advanced} onClick={toggleAdvanced}>{t("skill.advancedJson")}</ManagementAction>{advanced ? <textarea aria-label={t("skill.advancedJson")} rows={12} value={advancedJson} disabled={busy || locked} onChange={event => changed(() => setAdvancedJson(event.target.value))} /> : null}</div> : null}
    {error ? <div className="library-error" role="alert"><ResourceDiagnostics issues={[error]} /></div> : null}
    {dirty && record && base && (record.descriptor.ref.digest !== base.ref.digest || record.descriptor.state_revision !== base.state_revision) ? <div className="library-conflict" role="alert"><p>{t("resourceSettings.changed")}</p><ManagementAction className="library-control" type="button" onClick={() => setBase(record.descriptor)}>{t("resourceSettings.keepDraft")}</ManagementAction><ManagementAction className="library-control" type="button" onClick={() => { setDirty(false); loadCurrent(); }}>{t("resourceSettings.useCurrent")}</ManagementAction></div> : null}
    <div className="library-dialog-actions typed-resource-actions">
      {!locked && body ? <ManagementAction primary className="library-control" type="submit" disabled={busy}>{t("common.save")}</ManagementAction> : null}
      {!base?.system_protected && operation("validate") ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void lifecycle("validate")}>{t("resourceSettings.validate")}</ManagementAction> : null}
      {!base?.system_protected && operation("rebuild_projection") ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void lifecycle("rebuild_projection")}>{t("renderStyles.previewHeading")}</ManagementAction> : null}
      {!base?.system_protected && operation("set_enabled") && base ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void mutate(scope, { kind: "set_enabled", resource_kind: kind, id, expected_revision: base.ref.revision, expected_state_revision: base.state_revision, enabled: !base.status.requested_enabled })}>{t(base.status.requested_enabled ? "resourceSettings.disable" : "resourceSettings.enable")}</ManagementAction> : null}
      {operation("trash") && base?.status.lifecycle === "live" ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void lifecycle("trash")}>{t("resourceSettings.trash")}</ManagementAction> : null}
      {operation("restore") ? <ManagementAction className="library-control" type="button" disabled={busy} onClick={() => void lifecycle("restore")}>{t("resourceSettings.restore")}</ManagementAction> : null}
      {base ? <ManagementAction className="library-control" type="button" disabled={busy} onClick={() => void readHistory()}>{t("resourceSettings.history")}</ManagementAction> : null}
      {operation("set_default") && base?.status.effective_ref ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void changeDefault(base.status.effective_ref!)}>{t("resourceSettings.default")}</ManagementAction> : null}
      {base?.default_bindings.length ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void changeDefault(null)}>{t("resourceSettings.clearDefault")}</ManagementAction> : null}
      {kind === "style" && (styleSource?.schema_version === 1 || styleSource?.style_type === "preset") && onUseStyle && base?.status.effective_ref && sameResourceRevision(base.ref, base.status.effective_ref) ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => onUseStyle({...base.ref,kind:"style"})}>{t("renderStyles.use")}</ManagementAction> : null}
    </div>
    {operation("clone") && base ? <div className="library-dialog-actions library-clone-actions"><label>{t("resourceSettings.cloneId")}<ManagementInput className="library-control" value={cloneId} onChange={event => setCloneId(event.target.value)} /></label><ManagementAction className="library-control" type="button" disabled={busy || !cloneId.trim()} onClick={() => void mutate(scope, { kind: "clone", id: cloneId, source: base.ref })}>{t("resourceSettings.clone")}</ManagementAction></div> : null}
    {history ? <div><h3>{t("resourceSettings.history")}</h3>{history.map(ref => <ManagementAction className="library-control" key={`${ref.revision}:${ref.digest}`} type="button" onClick={() => void readSettingsBody(api, ref).then(value => { setHistoryRef(ref); setHistoryText(JSON.stringify(value, null, 2)); }).catch(failure => setError(String(failure)))}>{ref.revision} · {ref.digest.slice(0, 12)}</ManagementAction>)}{historyText ? <pre>{historyText}</pre> : null}{historyRef && base && !locked ? <ManagementAction className="library-control" type="button" disabled={busy || dirty} onClick={() => void mutate(scope, { kind: "restore_version", resource_kind: kind, id, expected_revision: base.ref.revision, expected_state_revision: base.state_revision, source: historyRef })}>{t("resourceSettings.restoreVersion")}</ManagementAction> : null}</div> : null}
  </form>;
}
