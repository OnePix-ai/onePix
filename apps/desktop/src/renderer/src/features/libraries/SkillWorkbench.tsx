import type {
  RendererLibraryDetailV1,
  RendererLibraryListQueryV1,
  RendererPendingLibraryApprovalV1,
} from "@onepix/contracts";
import { skillManifestSchema } from "@onepix/skills";
import { Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { useI18n } from "../../localization/LocaleProvider.js";
import {
  LibraryWorkbench,
  type LibrarySurfaceProps,
  mapWithLibraryConcurrency,
  useLibraryData,
} from "./LibraryWorkbench.js";

export function SkillWorkbench({ api, onDetailChange, projects, utilityReady }: LibrarySurfaceProps): React.JSX.Element {
  const { t } = useI18n();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"active" | "all" | "disabled" | "draft" | "invalid">("all");
  const [creating, setCreating] = useState(false);
  const [skillDetails, setSkillDetails] = useState<ReadonlyMap<string, RendererLibraryDetailV1>>(new Map());
  const [detailsLoading, setDetailsLoading] = useState(true);
  const [loadedDetailsIdentity, setLoadedDetailsIdentity] = useState<string>();
  const [detailsError, setDetailsError] = useState(false);
  const [approvals, setApprovals] = useState<readonly RendererPendingLibraryApprovalV1[]>([]);
  const [approvalState, setApprovalState] = useState<"error" | "loading" | "ready">("loading");
  const [approvalRevision, setApprovalRevision] = useState(0);
  const [approvalFeedback, setApprovalFeedback] = useState<string>();
  const detailsGeneration = useRef(0);
  const query = useMemo<RendererLibraryListQueryV1>(() => ({
    kind: "skill",
    limit: 100,
    offset: 0,
    ...(search.trim() === "" ? {} : { search: search.trim() }),
    ...(status === "all" ? {} : { status }),
  }), [search, status]);
  const data = useLibraryData(api, query, utilityReady);
  const items = data.page?.items ?? [];
  const itemIdentity = items.map(({ id, revision }) => `${id}@${revision}`).join("|");

  useEffect(() => {
    if (!utilityReady || items.length === 0) {
      setSkillDetails(new Map());
      setDetailsLoading(false);
      setDetailsError(false);
      setLoadedDetailsIdentity(itemIdentity);
      return;
    }
    const generation = ++detailsGeneration.current;
    setDetailsLoading(true);
    setDetailsError(false);
    void mapWithLibraryConcurrency(
      items,
      async ({ id }) => [id, await api.get(id)] as const,
      () => generation === detailsGeneration.current,
    ).then(
      (entries) => {
        if (generation === detailsGeneration.current) {
          setSkillDetails(new Map(entries));
          setLoadedDetailsIdentity(itemIdentity);
        }
      },
      () => {
        if (generation === detailsGeneration.current) {
          setSkillDetails(new Map());
          setDetailsError(true);
          setLoadedDetailsIdentity(itemIdentity);
        }
      },
    ).finally(() => {
      if (generation === detailsGeneration.current) setDetailsLoading(false);
    });
    return () => { detailsGeneration.current += 1; };
  }, [api, itemIdentity, utilityReady]);

  useEffect(() => {
    if (!utilityReady) { setApprovals([]); setApprovalState("loading"); return; }
    let active = true;
    setApprovalState("loading");
    void api.pending().then(
      (next) => {
        if (active) {
          setApprovals(next);
          setApprovalState("ready");
        }
      },
      () => {
        if (active) {
          setApprovals([]);
          setApprovalState("error");
        }
      },
    );
    return () => { active = false; };
  }, [api, approvalRevision, utilityReady]);

  const skillDetail = data.detail?.record.kind === "skill" ? data.detail : undefined;
  const pendingActivation = skillDetail === undefined ? false : approvals.some((approval) =>
    approval.operation === "activate" && approval.record_id === skillDetail.record.id
  );
  const detail = creating
    ? <SkillEditor api={api} onApplied={() => { setCreating(false); data.refresh(); }} projects={projects} translate={t} />
    : skillDetail === undefined || skillDetail.record.kind !== "skill"
    ? <p className="library-detail-state">{t("library.detail.empty")}</p>
    : <SkillEditor approvalReady={approvalState === "ready"} api={api} detail={skillDetail} key={`${skillDetail.record.id}@${skillDetail.record.revision}`} onApplied={data.refresh} pendingActivation={pendingActivation} projects={projects} translate={t} />;
  const approvalsSurface = (
    <section aria-label={t("approval.heading")} className="library-approvals" role="region">
      <h3>{t("approval.heading")}</h3>
      {approvalState === "loading" ? <p className="library-state" role="status">{t("common.loading")}</p> : null}
      {approvalState === "error" ? <p className="library-error" role="alert">{t("library.loadFailed")}</p> : null}
      {approvalFeedback === undefined ? null : <p className="library-error" role="alert">{approvalFeedback}</p>}
      {approvals.map((approval) => {
        const action = approvalAction(approval.operation, t);
        const revision = approval.expected_revision ?? 0;
        return (
          <div className="library-approval-row" key={approval.approval_id}>
            <span>{t("approval.summary", { action, record: approval.record_id, revision })}</span>
            <button className="secondary-button library-control" onClick={() => void api.approve(approval.approval_id).then(
              (result) => {
                setApprovalRevision((value) => value + 1);
                if (result.status === "conflict") {
                  setApprovalFeedback(t("memory.conflict", { revision: result.current?.revision ?? 0 }));
                } else if (result.status === "invalid") {
                  setApprovalFeedback(t("library.status.invalid"));
                } else {
                  setApprovalFeedback(undefined);
                }
                data.refresh();
              },
              () => setApprovalFeedback(t("library.loadFailed")),
            )} type="button">{t("approval.approve", { action, record: approval.record_id })}</button>
            <button className="secondary-button library-control" onClick={() => void api.deny(approval.approval_id).then(
              () => {
                setApprovalFeedback(undefined);
                setApprovalRevision((value) => value + 1);
              },
              () => setApprovalFeedback(t("library.loadFailed")),
            )} type="button">{t("approval.deny", { action, record: approval.record_id })}</button>
          </div>
        );
      })}
    </section>
  );

  return (
    <LibraryWorkbench
        actions={<button className="action-button library-control" onClick={() => setCreating(true)} type="button"><Plus aria-hidden="true" size={15} />{t("skill.new")}</button>}
        detail={detail}
        detailIdentity={creating
          ? "skill:new"
          : skillDetail === undefined
          ? "skill:empty"
          : `${skillDetail.record.id}@${skillDetail.record.revision}`}
        {...(data.error === undefined && !detailsError ? {} : { error: t("library.loadFailed") })}
        filters={(
          <select aria-label={t("library.status.active")} className="library-control" onChange={(event) => setStatus(event.currentTarget.value as typeof status)} value={status}>
            <option value="all">{t("library.origin.all")}</option>
            <option value="active">{t("library.status.active")}</option>
            <option value="draft">{t("library.status.draft")}</option>
            <option value="invalid">{t("library.status.invalid")}</option>
            <option value="disabled">{t("library.status.disabled")}</option>
          </select>
        )}
        heading={t("skill.heading")}
        list={detailsLoading || loadedDetailsIdentity !== itemIdentity || (items.length === 0 && approvals.length === 0) ? null : (
          <div className="skill-library-list-surface">
            <div aria-label={t("skill.list")} className="library-record-list" role="list">
              {items.map((item) => {
                const skill = skillDetails.get(item.id)?.record;
                const manifest = skill?.kind === "skill" && skill.definition.kind === "manifest-v1"
                  ? skill.definition.manifest
                  : undefined;
                const issues = skill?.kind === "skill" ? skill.validation_issues : [];
                const restoresPackaged = item.status === "disabled" &&
                  skill?.kind === "skill" && skill.packaged_ref !== undefined;
                return (
                  <div className="library-record-row library-skill-row" key={item.id} role="listitem">
                    <button aria-current={data.selectedId === item.id ? "true" : undefined} aria-label={t("skill.select", { name: item.display_name })} className="library-row-select" onClick={() => { setCreating(false); data.select(item.id); }} type="button">
                      <span className="library-row-title">{item.display_name}</span>
                      <span>{item.origin === "packaged" ? t("library.origin.packaged") : item.origin === "agent-created" ? t("library.origin.agentAdded") : t("library.origin.human")}</span>
                      <span>{statusLabel(item.status, t)}</span>
                      <span>{item.version}</span>
                      <span>{manifest?.pipeline === undefined ? t("common.none") : `${manifest.pipeline.id}@${manifest.pipeline.version}`}</span>
                      <span>{manifest?.allowed_tools.map(({ id, version }) => `${id}@${version}`).join(", ") ?? t("common.none")}</span>
                      <span>{manifest?.retrieval_scopes?.join(", ") ?? t("common.none")}</span>
                      <span>{issues.length === 0 ? t("library.validation.valid") : issues.map((issue) => issueLabel(issue, t)).join(", ")}</span>
                    </button>
                    <button aria-label={t("skill.edit", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => { setCreating(false); data.select(item.id); }} title={t("skill.edit", { name: item.display_name })} type="button"><Pencil aria-hidden="true" size={15} /></button>
                    {restoresPackaged ? (
                      <button aria-label={t("skill.restore", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => void api.mutate({ expected_revision: item.revision, operation: "restore", record_id: item.id, schema_version: 1 }).then(data.refresh)} title={t("skill.restore", { name: item.display_name })} type="button"><RotateCcw aria-hidden="true" size={15} /></button>
                    ) : (
                      <button aria-label={t("skill.disable", { name: item.display_name })} className="icon-button library-icon-button" onClick={() => void api.mutate({ expected_revision: item.revision, operation: "disable", record_id: item.id, schema_version: 1 }).then(data.refresh)} title={t("skill.disable", { name: item.display_name })} type="button"><Trash2 aria-hidden="true" size={15} /></button>
                    )}
                  </div>
                );
              })}
            </div>
            {approvalsSurface}
          </div>
        )}
        loading={data.loading || detailsLoading || (items.length > 0 && loadedDetailsIdentity !== itemIdentity)}
        onDetailChange={onDetailChange}
        onSearchChange={setSearch}
        search={search}
    />
  );
}

interface SkillEditorProps {
  readonly approvalReady?: boolean;
  readonly api: LibrarySurfaceProps["api"];
  readonly detail?: RendererLibraryDetailV1;
  readonly onApplied: () => void;
  readonly pendingActivation?: boolean;
  readonly projects: LibrarySurfaceProps["projects"];
  readonly translate: ReturnType<typeof useI18n>["t"];
}

function SkillEditor({ approvalReady = false, api, detail, onApplied, pendingActivation = false, projects, translate: t }: SkillEditorProps): React.JSX.Element {
  const record = detail?.record.kind === "skill" ? detail.record : undefined;
  const manifest = record?.definition.kind === "manifest-v1" ? record.definition.manifest : undefined;
  const [recordId, setRecordId] = useState(record?.id ?? "skill.");
  const [skillId, setSkillId] = useState(manifest?.id ?? "");
  const [version, setVersion] = useState(manifest?.version ?? "1.0.0");
  const [instructions, setInstructions] = useState(manifest?.instructions ?? "");
  const [pipelineId, setPipelineId] = useState(manifest?.pipeline?.id ?? "");
  const [pipelineVersion, setPipelineVersion] = useState(manifest?.pipeline?.version ?? "1.0.0");
  const [toolsJson, setToolsJson] = useState(JSON.stringify(manifest?.allowed_tools ?? [], null, 2));
  const [executionJson, setExecutionJson] = useState(manifest?.execution === undefined ? "" : JSON.stringify(manifest.execution, null, 2));
  const [scopes, setScopes] = useState(manifest?.retrieval_scopes?.join(", ") ?? "");
  const [inputJson, setInputJson] = useState(JSON.stringify(manifest?.input_schema ?? { additionalProperties: false, properties: {}, type: "object" }, null, 2));
  const [outputJson, setOutputJson] = useState(JSON.stringify(manifest?.output_schema ?? { additionalProperties: false, properties: {}, type: "object" }, null, 2));
  const [scope, setScope] = useState(record?.scope.kind === "project" ? `project:${record.scope.project_id}` : "global");
  const [serverIssues, setServerIssues] = useState<readonly string[]>(record?.validation_issues ?? []);
  const [expectedRevision, setExpectedRevision] = useState<number | null>(record?.revision ?? null);
  const [conflictRevision, setConflictRevision] = useState<number>();
  const [conflictCurrent, setConflictCurrent] = useState<typeof record>();
  const [retryChoice, setRetryChoice] = useState(false);
  const parsedInput = parseJson(inputJson);
  const parsedOutput = parseJson(outputJson);
  const parsedTools = parseJson(toolsJson);
  const parsedExecution = parseJson(executionJson);
  const invalidJson = !parsedInput.ok || !parsedOutput.ok || !parsedTools.ok || !parsedExecution.ok || !Array.isArray(parsedTools.value);
  const parsedManifest = invalidJson || !parsedInput.ok || !parsedOutput.ok || !parsedTools.ok || !parsedExecution.ok
    ? undefined
    : skillManifestSchema.safeParse({
      ...(manifest?.approval_policy === undefined ? {} : { approval_policy: manifest.approval_policy }),
      allowed_tools: parsedTools.value,
      execution: parsedExecution.value,
      id: skillId,
      input_schema: parsedInput.value,
      ...(manifest?.input_schema_id === undefined ? {} : { input_schema_id: manifest.input_schema_id }),
      instructions,
      output_schema: parsedOutput.value,
      ...(manifest?.output_schema_id === undefined ? {} : { output_schema_id: manifest.output_schema_id }),
      ...(pipelineId.trim() === "" ? {} : { pipeline: { id: pipelineId.trim(), version: pipelineVersion } }),
      ...(manifest?.plan_template === undefined ? {} : { plan_template: manifest.plan_template }),
      ...(scopes.trim() === "" ? {} : { retrieval_scopes: scopes.split(",").map((value) => value.trim()).filter(Boolean) }),
      schema_version: 1,
      version,
    });
  const invalidManifest = parsedManifest === undefined || !parsedManifest.success;
  const canActivate = !invalidManifest &&
    record !== undefined &&
    record.status !== "active" &&
    record.status !== "invalid" &&
    approvalReady &&
    !pendingActivation &&
    serverIssues.length === 0;

  const save = async (): Promise<void> => {
    if (invalidManifest || parsedManifest === undefined || !parsedManifest.success) return;
    let result: Awaited<ReturnType<typeof api.mutate>>;
    try {
      result = await api.mutate({
      expected_revision: expectedRevision,
      operation: "upsert",
      record: {
        kind: "skill",
        manifest: parsedManifest.data,
        scope: scope === "global" ? { kind: "global" } : { kind: "project", project_id: scope.slice(8) },
      },
      record_id: recordId,
      schema_version: 1,
      });
    } catch {
      setServerIssues(["skill.invalid_manifest"]);
      return;
    }
    if (result.status === "conflict") {
      const current = result.current?.kind === "skill" ? result.current : undefined;
      setConflictCurrent(current);
      setConflictRevision(current?.revision ?? 0);
      setExpectedRevision(current?.revision ?? null);
      setRetryChoice(false);
      return;
    }
    if (result.status === "invalid") {
      setConflictCurrent(undefined);
      setConflictRevision(undefined);
      setRetryChoice(false);
      setServerIssues(result.issues);
    }
    if (result.status === "applied") onApplied();
  };

  return (
    <form aria-label={t("skill.details")} className="library-detail-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label>{t("skill.id")}<input className="library-control" disabled={record !== undefined} onChange={(event) => { setRecordId(event.currentTarget.value.startsWith("skill.") ? event.currentTarget.value : `skill.${event.currentTarget.value}`); setSkillId(event.currentTarget.value.replace(/^skill\./u, "")); }} value={record === undefined ? skillId : manifest?.id} /></label>
      <label>{t("skill.version")}<input className="library-control" onChange={(event) => setVersion(event.currentTarget.value)} value={version} /></label>
      <label>{t("skill.instructions")}<textarea onChange={(event) => setInstructions(event.currentTarget.value)} rows={5} value={instructions} /></label>
      <label>{t("skill.pipelineId")}<input className="library-control" onChange={(event) => setPipelineId(event.currentTarget.value)} value={pipelineId} /></label>
      <label>{t("skill.pipelineVersion")}<input className="library-control" onChange={(event) => setPipelineVersion(event.currentTarget.value)} value={pipelineVersion} /></label>
      <label>{t("skill.tools")}<textarea onChange={(event) => setToolsJson(event.currentTarget.value)} rows={5} value={toolsJson} /></label>
      <label>{t("skill.executionPolicy")}<textarea onChange={(event) => setExecutionJson(event.currentTarget.value)} rows={8} value={executionJson} /></label>
      <label>{t("skill.scopes")}<input className="library-control" onChange={(event) => setScopes(event.currentTarget.value)} value={scopes} /></label>
      <label>{t("skill.inputSchema")}<textarea onChange={(event) => setInputJson(event.currentTarget.value)} rows={8} value={inputJson} /></label>
      <label>{t("skill.outputSchema")}<textarea onChange={(event) => setOutputJson(event.currentTarget.value)} rows={8} value={outputJson} /></label>
      <label>{t("library.scope")}<select className="library-control" onChange={(event) => setScope(event.currentTarget.value)} value={scope}>
        <option value="global">{t("library.scope.global")}</option>
        {projects.map((project) => <option key={project.project_id} value={`project:${project.project_id}`}>{project.display_name}</option>)}
      </select></label>
      {invalidJson
        ? <p className="library-error" role="alert">{t("skill.invalidJson")}</p>
        : invalidManifest
        ? <p className="library-error" role="alert">{t("library.status.invalid")}</p>
        : null}
      {serverIssues.length === 0 ? null : <ul className="library-validation-issues">{serverIssues.map((issue) => <li key={issue}>{issueLabel(issue, t)}</li>)}</ul>}
      {conflictRevision === undefined ? null : (
        <div className="library-conflict" role="alert">
          <p>{t("memory.conflict", { revision: conflictRevision })}</p>
          <div className="library-dialog-actions">
            <button className="secondary-button library-control" onClick={() => setRetryChoice(true)} type="button">{t("memory.keepDraft")}</button>
            <button className="secondary-button library-control" onClick={() => {
              if (conflictCurrent?.definition.kind === "manifest-v1") {
                const current = conflictCurrent.definition.manifest;
                setSkillId(current.id);
                setVersion(current.version);
                setInstructions(current.instructions);
                setPipelineId(current.pipeline?.id ?? "");
                setPipelineVersion(current.pipeline?.version ?? "1.0.0");
                setToolsJson(JSON.stringify(current.allowed_tools, null, 2));
                setExecutionJson(JSON.stringify(current.execution, null, 2));
                setScopes(current.retrieval_scopes?.join(", ") ?? "");
                setInputJson(JSON.stringify(current.input_schema, null, 2));
                setOutputJson(JSON.stringify(current.output_schema, null, 2));
                setScope(conflictCurrent.scope.kind === "project" ? `project:${conflictCurrent.scope.project_id}` : "global");
                setServerIssues(conflictCurrent.validation_issues);
              }
              setRetryChoice(true);
            }} type="button">{t("memory.useCurrent")}</button>
          </div>
        </div>
      )}
      <div className="library-dialog-actions">
        <button className="action-button library-control" disabled={invalidManifest || (conflictRevision !== undefined && !retryChoice)} type="submit">{conflictRevision === undefined ? t("skill.saveDraft") : t("memory.retrySave")}</button>
        <button className="secondary-button library-control" disabled={!canActivate} onClick={() => {
          if (record !== undefined) void api.mutate({ expected_revision: record.revision, operation: "activate", record_id: record.id, schema_version: 1 }).then((result) => { if (result.status === "invalid") setServerIssues(result.issues); else onApplied(); });
        }} type="button">{t("skill.activate")}</button>
      </div>
    </form>
  );
}

function parseJson(value: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try { return { ok: true, value: JSON.parse(value) as unknown }; } catch { return { ok: false }; }
}

function statusLabel(status: "active" | "disabled" | "draft" | "invalid", t: ReturnType<typeof useI18n>["t"]): string {
  return t(`library.status.${status}`);
}

function issueLabel(issue: string, t: ReturnType<typeof useI18n>["t"]): string {
  switch (issue) {
    case "skill.unknown_tool": return t("library.validation.unknownTool");
    case "skill.unknown_pipeline": return t("library.validation.unknownPipeline");
    case "skill.invalid_retrieval_scope": return t("library.validation.invalidScope");
    case "skill.active_duplicate_identity": return t("library.validation.duplicate");
    default: return t("library.validation.invalidManifest");
  }
}

function approvalAction(operation: RendererPendingLibraryApprovalV1["operation"], t: ReturnType<typeof useI18n>["t"]): string {
  return t(`approval.action.${operation}`);
}
