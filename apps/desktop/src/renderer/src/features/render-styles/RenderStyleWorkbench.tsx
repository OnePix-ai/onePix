import type { TemplateSummary } from "@onepix/contracts";
import {
  defaultRenderStyleTokens,
  templateBundleRefSchema,
  type RenderStyleAgentProposalV1,
  type RenderStyleRecordV1,
  type RenderStyleTokensV1,
} from "@onepix/domain";
import {
  Bot,
  Copy,
  Palette,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import {
  TemplatePreview,
  type TemplateContextProjection,
} from "../templates/TemplatePreview.js";

interface RenderStyleWorkbenchProps {
  readonly active: boolean;
  readonly api: OnePixApi;
  readonly onContextChange?: (projection: TemplateContextProjection) => void;
  readonly onUseTemplate: (template: TemplateSummary) => void;
  readonly useDisabled: boolean;
  readonly utilityReady: boolean;
}

type EditorState =
  | { readonly mode: "create"; readonly base?: TemplateSummary; readonly name?: string }
  | { readonly mode: "edit"; readonly record: RenderStyleRecordV1 };

export function RenderStyleWorkbench({
  active,
  api,
  onContextChange,
  onUseTemplate,
  useDisabled,
  utilityReady,
}: RenderStyleWorkbenchProps): React.JSX.Element {
  const { t } = useI18n();
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof api.renderStyles.list>>>();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<EditorState>();
  const [deleteTarget, setDeleteTarget] = useState<RenderStyleRecordV1>();
  const [agentOpen, setAgentOpen] = useState(false);
  const mounted = useRef(false);
  const generation = useRef(0);

  const load = useCallback(() => {
    const request = ++generation.current;
    setLoading(true);
    setLoadFailed(false);
    void api.renderStyles.list().then(
      (value) => {
        if (!mounted.current || generation.current !== request) return;
        setCatalog(value);
        setLoading(false);
      },
      () => {
        if (!mounted.current || generation.current !== request) return;
        setCatalog(undefined);
        setLoading(false);
        setLoadFailed(true);
      },
    );
  }, [api.renderStyles]);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
      generation.current += 1;
    };
  }, [load, revision]);

  const changed = (): void => {
    setEditor(undefined);
    setDeleteTarget(undefined);
    setAgentOpen(false);
    setRevision((value) => value + 1);
  };

  const managedTemplates = useMemo(() => new Map(
    (catalog?.managed ?? []).flatMap((record) => {
      const template = templateForRecord(record, catalog?.builtins ?? []);
      return template === undefined ? [] : [[record.render_style_id, template] as const];
    }),
  ), [catalog]);

  return (
    <section
      aria-labelledby="render-styles-heading"
      className="render-style-workbench workbench-band"
      data-testid="render-style-workbench"
    >
      <div className="band-content render-style-content">
        <header className="render-style-heading">
          <div>
            <p className="section-kicker">{t("renderStyles.kicker")}</p>
            <h2 id="render-styles-heading">{t("renderStyles.heading")}</h2>
            <p>{t("renderStyles.description")}</p>
          </div>
          <div className="render-style-heading-actions">
            <button className="secondary-button" onClick={() => setAgentOpen(true)} type="button">
              <Bot aria-hidden="true" size={16} />
              {t("renderStyles.agent")}
            </button>
            <button
              className="action-button"
              disabled={(catalog?.builtins.length ?? 0) === 0}
              onClick={() => setEditor({ mode: "create" })}
              type="button"
            >
              <Plus aria-hidden="true" size={16} />
              {t("renderStyles.create")}
            </button>
          </div>
        </header>

        {loadFailed ? (
          <div className="render-style-state" role="alert">
            <span>{t("renderStyles.loadFailed")}</span>
            <button className="secondary-button" onClick={load} type="button">
              <RotateCcw aria-hidden="true" size={15} />
              {t("common.retry")}
            </button>
          </div>
        ) : loading ? (
          <p className="render-style-state" role="status">{t("common.loading")}</p>
        ) : (
          <div className="render-style-sections">
            <StyleSection title={t("renderStyles.builtins")}>
              {catalog?.builtins.filter(({ hidden }) => !hidden).map((style) => (
                <StyleRow
                  description={style.agentMetadata.summary}
                  key={`${style.id}:${style.version}:${style.digest}`}
                  name={style.displayName}
                  readonly
                  onCopy={() => setEditor({
                    base: style,
                    mode: "create",
                    name: t("renderStyles.copyName", { name: style.displayName }),
                  })}
                  onUse={() => onUseTemplate(style)}
                  useDisabled={useDisabled}
                />
              ))}
            </StyleSection>
            <StyleSection title={t("renderStyles.managed")}>
              {(catalog?.managed.length ?? 0) === 0 ? (
                <p className="render-style-empty">{t("renderStyles.empty")}</p>
              ) : catalog?.managed.map((record) => (
                <StyleRow
                  description={record.description || t("renderStyles.noDescription")}
                  key={record.render_style_id}
                  name={record.display_name}
                  onDelete={() => setDeleteTarget(record)}
                  onEdit={() => setEditor({ mode: "edit", record })}
                  onUse={() => {
                    const template = managedTemplates.get(record.render_style_id);
                    if (template !== undefined) onUseTemplate(template);
                  }}
                  useDisabled={useDisabled || !managedTemplates.has(record.render_style_id)}
                />
              ))}
            </StyleSection>
          </div>
        )}

        <div className="render-style-preview-section">
          <h3>{t("renderStyles.previewHeading")}</h3>
          <TemplatePreview
            active={active}
            api={api}
            key={revision}
            {...(onContextChange === undefined ? {} : { onContextChange })}
            onUseTemplate={onUseTemplate}
            showPreview={false}
            utilityReady={utilityReady}
          />
        </div>
      </div>

      {editor === undefined || catalog === undefined ? null : (
        <RenderStyleEditor
          api={api.renderStyles}
          builtins={catalog.builtins.filter(({ hidden }) => !hidden)}
          editor={editor}
          onCancel={() => setEditor(undefined)}
          onSaved={changed}
        />
      )}
      {deleteTarget === undefined ? null : (
        <DeleteDialog
          api={api.renderStyles}
          onCancel={() => setDeleteTarget(undefined)}
          onRemoved={changed}
          record={deleteTarget}
        />
      )}
      {!agentOpen || catalog === undefined ? null : (
        <RenderStyleAgentDialog
          api={api.renderStyles}
          catalog={catalog}
          onCancel={() => setAgentOpen(false)}
          onChanged={changed}
        />
      )}
    </section>
  );
}

function StyleSection({
  children,
  title,
}: {
  readonly children: React.ReactNode;
  readonly title: string;
}): React.JSX.Element {
  return (
    <section className="render-style-section">
      <h3>{title}</h3>
      <div className="render-style-list" role="list">{children}</div>
    </section>
  );
}

function StyleRow({
  description,
  name,
  onCopy,
  onDelete,
  onEdit,
  onUse,
  readonly = false,
  useDisabled,
}: {
  readonly description: string;
  readonly name: string;
  readonly onCopy?: () => void;
  readonly onDelete?: () => void;
  readonly onEdit?: () => void;
  readonly onUse: () => void;
  readonly readonly?: boolean;
  readonly useDisabled: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <article className="render-style-row" role="listitem">
      <div className="render-style-swatch"><Palette aria-hidden="true" size={18} /></div>
      <div className="render-style-row-copy">
        <div className="render-style-title-line">
          <strong>{name}</strong>
          {readonly ? <span>{t("renderStyles.readonly")}</span> : null}
        </div>
        <p>{description}</p>
      </div>
      <div className="render-style-row-actions">
        <button aria-label={t("renderStyles.useNamed", { name })} className="primary-icon-button" disabled={useDisabled} onClick={onUse} type="button"><Play aria-hidden="true" size={15} /></button>
        {onCopy === undefined ? null : <button aria-label={t("renderStyles.copyNamed", { name })} className="icon-button" onClick={onCopy} type="button"><Copy aria-hidden="true" size={15} /></button>}
        {onEdit === undefined ? null : <button aria-label={t("renderStyles.editNamed", { name })} className="icon-button" onClick={onEdit} type="button"><Pencil aria-hidden="true" size={15} /></button>}
        {onDelete === undefined ? null : <button aria-label={t("renderStyles.deleteNamed", { name })} className="icon-button danger-icon-button" onClick={onDelete} type="button"><Trash2 aria-hidden="true" size={15} /></button>}
      </div>
    </article>
  );
}

function RenderStyleEditor({
  api,
  builtins,
  editor,
  onCancel,
  onSaved,
}: {
  readonly api: OnePixApi["renderStyles"];
  readonly builtins: readonly TemplateSummary[];
  readonly editor: EditorState;
  readonly onCancel: () => void;
  readonly onSaved: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const editing = editor.mode === "edit" ? editor.record : undefined;
  const initialBase = editor.mode === "create" ? editor.base : undefined;
  const [baseKey, setBaseKey] = useState(() => bundleKey(
    initialBase ?? builtins.find(({ id, version, digest }) =>
      editing?.base_bundle.id === id && editing.base_bundle.version === version &&
      editing.base_bundle.digest === digest
    ) ?? builtins[0]!,
  ));
  const [name, setName] = useState(
    editing?.display_name ?? (editor.mode === "create" ? editor.name ?? "" : ""),
  );
  const [description, setDescription] = useState(editing?.description ?? "");
  const [tokens, setTokens] = useState<RenderStyleTokensV1>(
    editing?.tokens ?? defaultRenderStyleTokens,
  );
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const selectedBase = builtins.find((style) => bundleKey(style) === baseKey);

  const save = async (): Promise<void> => {
    if (saving || name.trim() === "" || selectedBase === undefined) return;
    setSaving(true);
    setFailed(false);
    try {
      if (editing === undefined) {
        await api.create({
          base_bundle: templateBundleRefSchema.parse({
            digest: selectedBase.digest,
            id: selectedBase.id,
            version: selectedBase.version,
          }),
          description,
          display_name: name,
          tokens,
        });
      } else {
        await api.update({
          description,
          display_name: name,
          expected_revision: editing.revision,
          render_style_id: editing.render_style_id,
          tokens,
        });
      }
      onSaved();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div aria-label={editing === undefined ? t("renderStyles.editor.create") : t("renderStyles.editor.edit")} aria-modal="true" className="compact-dialog render-style-dialog" role="dialog">
      <h2>{editing === undefined ? t("renderStyles.editor.create") : t("renderStyles.editor.edit")}</h2>
      <div className="render-style-editor-grid">
        <label><span>{t("renderStyles.field.name")}</span><input aria-label={t("renderStyles.field.name")} maxLength={128} onChange={(event) => setName(event.currentTarget.value)} value={name} /></label>
        <label><span>{t("renderStyles.field.base")}</span><select disabled={editing !== undefined} onChange={(event) => setBaseKey(event.currentTarget.value)} value={baseKey}>{builtins.map((style) => <option key={bundleKey(style)} value={bundleKey(style)}>{style.displayName}</option>)}</select></label>
        <label className="render-style-wide-field"><span>{t("renderStyles.field.description")}</span><textarea maxLength={500} onChange={(event) => setDescription(event.currentTarget.value)} rows={3} value={description} /></label>
        {(["accent", "ink", "muted", "surface"] as const).map((key) => (
          <label key={key}><span>{t(`renderStyles.field.${key}`)}</span><div className="render-style-color-field"><input aria-label={t(`renderStyles.field.${key}`)} onChange={(event) => setTokens({ ...tokens, [key]: event.currentTarget.value.toUpperCase() })} type="color" value={tokens[key]} /><code>{tokens[key]}</code></div></label>
        ))}
        <label><span>{t("renderStyles.field.titleSize")}</span><input aria-label={t("renderStyles.field.titleSize")} max={160} min={24} onChange={(event) => setTokens({ ...tokens, title_size_px: Number(event.currentTarget.value) })} type="number" value={tokens.title_size_px} /></label>
      </div>
      {failed ? <p className="inline-error" role="alert">{t("renderStyles.saveFailed")}</p> : null}
      <div className="compact-dialog-actions"><button className="secondary-button" disabled={saving} onClick={onCancel} type="button">{t("common.cancel")}</button><button className="action-button" disabled={saving || name.trim() === ""} onClick={() => void save()} type="button">{saving ? t("common.loading") : t("renderStyles.save")}</button></div>
    </div>
  );
}

function DeleteDialog({ api, onCancel, onRemoved, record }: { readonly api: OnePixApi["renderStyles"]; readonly onCancel: () => void; readonly onRemoved: () => void; readonly record: RenderStyleRecordV1 }): React.JSX.Element {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const remove = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      await api.remove({ expected_revision: record.revision, render_style_id: record.render_style_id });
      onRemoved();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return <div aria-label={t("renderStyles.deleteDialog", { name: record.display_name })} aria-modal="true" className="compact-dialog render-style-dialog" role="dialog"><h2>{t("renderStyles.deleteTitle")}</h2><p>{t("renderStyles.deleteCopy")}</p>{failed ? <p className="inline-error" role="alert">{t("renderStyles.deleteFailed")}</p> : null}<div className="compact-dialog-actions"><button className="secondary-button" disabled={busy} onClick={onCancel} type="button">{t("common.cancel")}</button><button className="danger-button" disabled={busy} onClick={() => void remove()} type="button">{t("common.delete")}</button></div></div>;
}

function RenderStyleAgentDialog({ api, catalog, onCancel, onChanged }: { readonly api: OnePixApi["renderStyles"]; readonly catalog: Awaited<ReturnType<OnePixApi["renderStyles"]["list"]>>; readonly onCancel: () => void; readonly onChanged: () => void }): React.JSX.Element {
  const { t } = useI18n();
  const [instruction, setInstruction] = useState("");
  const [proposal, setProposal] = useState<RenderStyleAgentProposalV1>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const propose = async (): Promise<void> => {
    if (instruction.trim() === "") return;
    setBusy(true); setFailed(false); setProposal(undefined);
    try { setProposal(await api.propose(instruction)); } catch { setFailed(true); } finally { setBusy(false); }
  };
  const execute = async (): Promise<void> => {
    if (proposal === undefined || proposal.kind === "query") return;
    setBusy(true); setFailed(false);
    try {
      if (proposal.kind === "create") await api.create(proposal.input);
      else if (proposal.kind === "update") await api.update(proposal.input);
      else await api.remove(proposal.input);
      onChanged();
    } catch { setFailed(true); setBusy(false); }
  };
  return (
    <div aria-label={t("renderStyles.agentDialog")} aria-modal="true" className="compact-dialog render-style-dialog" role="dialog">
      <h2>{t("renderStyles.agent")}</h2>
      <p>{t("renderStyles.agentCopy")}</p>
      <label>
        <span>{t("renderStyles.agentInstruction")}</span>
        <textarea aria-label={t("renderStyles.agentInstruction")} maxLength={4000} onChange={(event) => setInstruction(event.currentTarget.value)} rows={4} value={instruction} />
      </label>
      {proposal === undefined ? null : (
        <div className="render-style-proposal">
          <strong>{t(`renderStyles.proposal.${proposal.kind}`)}</strong>
          <p>{proposal.explanation}</p>
          <RenderStyleProposalDetails catalog={catalog} proposal={proposal} />
        </div>
      )}
      {failed ? <p className="inline-error" role="alert">{t("renderStyles.agentFailed")}</p> : null}
      <div className="compact-dialog-actions">
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">{t("common.cancel")}</button>
        {proposal === undefined ? (
          <button className="action-button" disabled={busy || instruction.trim() === ""} onClick={() => void propose()} type="button">{t("renderStyles.generateProposal")}</button>
        ) : proposal.kind === "query" ? null : (
          <button className="action-button" disabled={busy} onClick={() => void execute()} type="button">{t("renderStyles.confirmProposal")}</button>
        )}
      </div>
    </div>
  );
}

function RenderStyleProposalDetails({
  catalog,
  proposal,
}: {
  readonly catalog: Awaited<ReturnType<OnePixApi["renderStyles"]["list"]>>;
  readonly proposal: RenderStyleAgentProposalV1;
}): React.JSX.Element {
  const { t } = useI18n();

  if (proposal.kind === "query") {
    return (
      <ul className="render-style-proposal-query">
        {proposal.render_style_ids.map((id) => {
          const record = catalog.managed.find((style) => style.render_style_id === id);
          return <li key={id}><span>{record?.display_name ?? t("renderStyles.proposal.unknownTarget")}</span><code>{id}</code></li>;
        })}
      </ul>
    );
  }

  const rows: Array<{ readonly label: string; readonly value: React.ReactNode }> = [];
  if (proposal.kind === "create") {
    const base = catalog.builtins.find((style) => bundleKey(style) === bundleKey(proposal.input.base_bundle));
    rows.push(
      {
        label: t("renderStyles.proposal.base"),
        value: <><span>{base?.displayName ?? t("renderStyles.proposal.unknownTarget")}</span><code>{proposal.input.base_bundle.id}@{proposal.input.base_bundle.version}</code></>,
      },
      { label: t("renderStyles.proposal.digest"), value: <code>{proposal.input.base_bundle.digest}</code> },
    );
  } else {
    const target = catalog.managed.find((style) => style.render_style_id === proposal.input.render_style_id);
    rows.push(
      {
        label: t("renderStyles.proposal.target"),
        value: <><span>{target?.display_name ?? t("renderStyles.proposal.unknownTarget")}</span><code>{proposal.input.render_style_id}</code></>,
      },
      { label: t("renderStyles.proposal.revision"), value: <code>{proposal.input.expected_revision}</code> },
    );
  }

  if (proposal.kind === "create" || proposal.kind === "update") {
    rows.push(
      { label: t("renderStyles.field.name"), value: proposal.input.display_name },
      { label: t("renderStyles.field.description"), value: proposal.input.description || t("renderStyles.proposal.noDescription") },
      { label: t("renderStyles.field.accent"), value: <code>{proposal.input.tokens.accent}</code> },
      { label: t("renderStyles.field.ink"), value: <code>{proposal.input.tokens.ink}</code> },
      { label: t("renderStyles.field.muted"), value: <code>{proposal.input.tokens.muted}</code> },
      { label: t("renderStyles.field.surface"), value: <code>{proposal.input.tokens.surface}</code> },
      { label: t("renderStyles.field.titleSize"), value: <code>{proposal.input.tokens.title_size_px}</code> },
    );
  }

  return (
    <dl className="render-style-proposal-details">
      {rows.map((row) => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}
    </dl>
  );
}

function templateForRecord(record: RenderStyleRecordV1, builtins: readonly TemplateSummary[]): TemplateSummary | undefined {
  const base = builtins.find(({ id, version, digest }) => id === record.base_bundle.id && version === record.base_bundle.version && digest === record.base_bundle.digest);
  return base === undefined ? undefined : { ...base, ...record.bundle, displayName: record.display_name, hidden: false };
}

function bundleKey(bundle: Pick<TemplateSummary, "digest" | "id" | "version">): string {
  return JSON.stringify([bundle.id, bundle.version, bundle.digest]);
}
