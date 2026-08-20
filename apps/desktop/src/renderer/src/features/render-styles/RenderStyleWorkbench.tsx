import type { TemplateSummary } from "@onepix/contracts";
import {
  templateBundleRefSchema,
  type RenderStyleIntentV2,
  type RenderStyleRecordV2,
  type RenderStyleSpecV2,
} from "@onepix/domain";
import {
  Copy,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OnePixApi } from "../../../../preload/api.js";
import { useI18n } from "../../localization/LocaleProvider.js";
import { RenderStylePreview } from "./RenderStylePreview.js";
import {
  createRenderStyleCatalog,
  filterRenderStyleCatalog,
  renderStyleCanvasKey,
  renderStyleDefaultsFromTemplateMetadata,
  type RenderStyleCatalogItem,
} from "./render-style-catalog.js";

interface RenderStyleWorkbenchProps {
  readonly active: boolean;
  readonly api: OnePixApi;
  readonly onUseTemplate: (template: TemplateSummary) => void;
  readonly useDisabled: boolean;
  readonly utilityReady: boolean;
}

type EditorState =
  | {
    readonly base?: TemplateSummary;
    readonly description?: string;
    readonly intent?: RenderStyleIntentV2;
    readonly mode: "create";
    readonly name?: string;
    readonly spec?: RenderStyleSpecV2;
  }
  | { readonly mode: "edit"; readonly record: RenderStyleRecordV2 };

type SourceFilter = "all" | "custom" | "system";
type CategoryFilter = "all" | TemplateSummary["category"];

export function RenderStyleWorkbench({
  active,
  api,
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
  const [deleteTarget, setDeleteTarget] = useState<RenderStyleRecordV2>();
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<SourceFilter>("all");
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [canvas, setCanvas] = useState("all");
  const [selectedKey, setSelectedKey] = useState("");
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

  const items = useMemo(
    () => createRenderStyleCatalog(catalog?.builtins ?? [], catalog?.managed ?? []),
    [catalog],
  );
  const canvases = useMemo(() => [...new Set(items.flatMap(({ template }) =>
    template === undefined ? [] : [renderStyleCanvasKey(template)]
  ))].sort(), [items]);
  const filtered = useMemo(
    () => filterRenderStyleCatalog(items, query, source, category, canvas),
    [canvas, category, items, query, source],
  );
  const selected = filtered.find(({ key }) => key === selectedKey) ?? filtered[0];

  useEffect(() => {
    if (items.length === 0) {
      setSelectedKey("");
      return;
    }
    setSelectedKey((current) => items.some(({ key }) => key === current)
      ? current
      : items[0]!.key);
  }, [items]);

  const changed = (): void => {
    setEditor(undefined);
    setDeleteTarget(undefined);
    setRevision((value) => value + 1);
  };

  const useItem = (item: RenderStyleCatalogItem): void => {
    if (item.template !== undefined) onUseTemplate(item.template);
  };

  return (
    <section
      aria-labelledby="render-styles-heading"
      className="render-style-workbench workbench-band"
      data-testid="render-style-workbench"
      id="styles"
    >
      <div className="band-content render-style-content">
        <header className="render-style-heading">
          <div>
            <p className="section-kicker">{t("renderStyles.kicker")}</p>
            <h2 id="render-styles-heading">{t("renderStyles.heading")}</h2>
            <p>{t("renderStyles.description")}</p>
          </div>
          <button
            className="action-button"
            disabled={(catalog?.builtins.length ?? 0) === 0}
            onClick={() => setEditor({ mode: "create" })}
            type="button"
          >
            <Plus aria-hidden="true" size={16} />
            {t("renderStyles.create")}
          </button>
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
          <>
            <div className="render-style-toolbar">
              <label>
                <span>{t("renderStyles.search")}</span>
                <input
                  aria-label={t("renderStyles.search")}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                  placeholder={t("renderStyles.searchPlaceholder")}
                  type="search"
                  value={query}
                />
              </label>
              <label>
                <span>{t("renderStyles.source.label")}</span>
                <select
                  aria-label={t("renderStyles.source.label")}
                  onChange={(event) => setSource(event.currentTarget.value as SourceFilter)}
                  value={source}
                >
                  <option value="all">{t("renderStyles.source.all")}</option>
                  <option value="system">{t("renderStyles.source.system")}</option>
                  <option value="custom">{t("renderStyles.source.custom")}</option>
                </select>
              </label>
              <label>
                <span>{t("renderStyles.category.label")}</span>
                <select
                  aria-label={t("renderStyles.category.label")}
                  onChange={(event) => setCategory(event.currentTarget.value as CategoryFilter)}
                  value={category}
                >
                  <option value="all">{t("renderStyles.category.all")}</option>
                  <option value="static">{t("renderStyles.category.static")}</option>
                  <option value="image">{t("renderStyles.category.image")}</option>
                  <option value="video">{t("renderStyles.category.video")}</option>
                </select>
              </label>
              <label>
                <span>{t("renderStyles.canvas.label")}</span>
                <select
                  aria-label={t("renderStyles.canvas.label")}
                  onChange={(event) => setCanvas(event.currentTarget.value)}
                  value={canvas}
                >
                  <option value="all">{t("renderStyles.canvas.all")}</option>
                  {canvases.map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
            </div>
            <div className="render-style-master-detail">
              <div
                aria-label={t("renderStyles.catalogLabel")}
                className="render-style-catalog"
                role="list"
              >
                {filtered.length === 0 ? (
                  <p className="render-style-empty">{t("renderStyles.noMatches")}</p>
                ) : filtered.map((item) => (
                  <StyleCard
                    item={item}
                    key={item.key}
                    {...(item.source === "system" ? { onCopy: () => setEditor({
                      base: item.template,
                      description: item.description,
                      intent: item.intent,
                      mode: "create",
                      name: t("renderStyles.copyName", { name: item.name }),
                      spec: item.spec,
                    }) } : {})}
                    {...(item.source === "custom" ? {
                      onDelete: () => setDeleteTarget(item.record),
                      onEdit: () => setEditor({ mode: "edit", record: item.record }),
                    } : {})}
                    onSelect={() => setSelectedKey(item.key)}
                    onUse={() => useItem(item)}
                    selected={selected?.key === item.key}
                    useDisabled={active || useDisabled || item.template === undefined}
                  />
                ))}
              </div>
              {selected === undefined ? (
                <div className="render-style-detail render-style-empty">
                  {t("renderStyles.empty")}
                </div>
              ) : (
                <StyleDetail
                  api={api}
                  item={selected}
                  {...(selected.source === "system" ? { onCopy: () => setEditor({
                    base: selected.template,
                    description: selected.description,
                    intent: selected.intent,
                    mode: "create",
                    name: t("renderStyles.copyName", { name: selected.name }),
                    spec: selected.spec,
                  }) } : {})}
                  {...(selected.source === "custom" ? {
                    onDelete: () => setDeleteTarget(selected.record),
                    onEdit: () => setEditor({ mode: "edit", record: selected.record }),
                  } : {})}
                  onUse={() => useItem(selected)}
                  useDisabled={active || useDisabled || selected.template === undefined}
                  utilityReady={utilityReady}
                />
              )}
            </div>
          </>
        )}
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
    </section>
  );
}

function StyleCard({
  item,
  onCopy,
  onDelete,
  onEdit,
  onSelect,
  onUse,
  selected,
  useDisabled,
}: {
  readonly item: RenderStyleCatalogItem;
  readonly onCopy?: () => void;
  readonly onDelete?: () => void;
  readonly onEdit?: () => void;
  readonly onSelect: () => void;
  readonly onUse: () => void;
  readonly selected: boolean;
  readonly useDisabled: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <article className={`render-style-card${selected ? " is-selected" : ""}`} role="listitem">
      <button
        aria-label={t("renderStyles.selectNamed", { name: item.name })}
        aria-pressed={selected}
        className="render-style-card-main"
        onClick={onSelect}
        type="button"
      >
        <ColorStrip spec={item.spec} />
        <span className="render-style-title-line">
          <strong>{item.name}</strong>
          <span>{t(`renderStyles.source.${item.source}`)}</span>
        </span>
        <span className="render-style-card-summary">
          {item.description || t("renderStyles.noDescription")}
        </span>
        {item.template === undefined ? null : (
          <span className="render-style-card-meta">
            {item.template.canvas.width}×{item.template.canvas.height} · {item.template.category}
          </span>
        )}
      </button>
      <div className="render-style-card-actions">
        <IconAction label={t("renderStyles.useNamed", { name: item.name })} disabled={useDisabled} onClick={onUse}><Play aria-hidden="true" size={15} /></IconAction>
        {onCopy === undefined ? null : <IconAction label={t("renderStyles.copyNamed", { name: item.name })} onClick={onCopy}><Copy aria-hidden="true" size={15} /></IconAction>}
        {onEdit === undefined ? null : <IconAction label={t("renderStyles.editNamed", { name: item.name })} onClick={onEdit}><Pencil aria-hidden="true" size={15} /></IconAction>}
        {onDelete === undefined ? null : <IconAction danger label={t("renderStyles.deleteNamed", { name: item.name })} onClick={onDelete}><Trash2 aria-hidden="true" size={15} /></IconAction>}
      </div>
    </article>
  );
}

function StyleDetail({
  api,
  item,
  onCopy,
  onDelete,
  onEdit,
  onUse,
  useDisabled,
  utilityReady,
}: {
  readonly api: OnePixApi;
  readonly item: RenderStyleCatalogItem;
  readonly onCopy?: () => void;
  readonly onDelete?: () => void;
  readonly onEdit?: () => void;
  readonly onUse: () => void;
  readonly useDisabled: boolean;
  readonly utilityReady: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  const semantics = item.source === "system"
    ? [...item.template.agentMetadata.tags, ...item.template.agentMetadata.visualTraits]
    : [...item.intent.moods, ...item.intent.use_cases];
  return (
    <section
      aria-label={t("renderStyles.detailLabel")}
      className="render-style-detail"
    >
      <div className="render-style-detail-heading">
        <div>
          <span className="render-style-source-badge">{t(`renderStyles.source.${item.source}`)}</span>
          <h3>{item.name}</h3>
          <p>{item.description || t("renderStyles.noDescription")}</p>
        </div>
        <div className="render-style-detail-actions">
          <button className="action-button" disabled={useDisabled} onClick={onUse} type="button">
            <Play aria-hidden="true" size={15} />
            {t("renderStyles.use")}
          </button>
          {onCopy === undefined ? null : <button className="secondary-button" onClick={onCopy} type="button"><Copy aria-hidden="true" size={15} />{t("renderStyles.copy")}</button>}
          {onEdit === undefined ? null : <button className="secondary-button" onClick={onEdit} type="button"><Pencil aria-hidden="true" size={15} />{t("renderStyles.edit")}</button>}
          {onDelete === undefined ? null : <button className="danger-button" onClick={onDelete} type="button"><Trash2 aria-hidden="true" size={15} />{t("common.delete")}</button>}
        </div>
      </div>
      {item.template === undefined ? (
        <p className="render-style-preview-unavailable">{t("renderStyles.previewUnavailable")}</p>
      ) : (
        <RenderStylePreview
          api={api.templates}
          template={item.template}
          utilityReady={utilityReady}
        />
      )}
      <div className="render-style-detail-meta">
        <ColorStrip spec={item.spec} />
        <dl className="render-style-spec-grid">
          <div><dt>{t("renderStyles.field.titleSize")}</dt><dd>{`${item.spec.typography.title_size_px}px`}</dd></div>
          <div><dt>{t("renderStyles.field.titleWeight")}</dt><dd>{item.spec.typography.title_weight}</dd></div>
          <div><dt>{t("renderStyles.field.density")}</dt><dd>{item.spec.composition.density}</dd></div>
          <div><dt>{t("renderStyles.field.mediaFit")}</dt><dd>{item.spec.media.fit}</dd></div>
        </dl>
        <div className="render-style-chips">
          {semantics.map((value, index) => <span key={`${value}:${index}`}>{value}</span>)}
        </div>
      </div>
    </section>
  );
}

function ColorStrip({ spec }: { readonly spec: RenderStyleSpecV2 }): React.JSX.Element {
  return (
    <span aria-hidden="true" className="render-style-color-strip">
      {Object.entries(spec.colors).map(([name, color]) => (
        <i key={name} style={{ backgroundColor: color }} />
      ))}
    </span>
  );
}

function IconAction({
  children,
  danger = false,
  disabled = false,
  label,
  onClick,
}: {
  readonly children: React.ReactNode;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly label: string;
  readonly onClick: () => void;
}): React.JSX.Element {
  return <button aria-label={label} className={`icon-button${danger ? " danger-icon-button" : ""}`} disabled={disabled} onClick={onClick} type="button">{children}</button>;
}

const MOODS: readonly RenderStyleIntentV2["moods"][number][] = [
  "calm", "energetic", "editorial", "natural", "playful",
  "premium", "technical", "warm", "bold", "minimal",
];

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
  const resolvedInitialBase = initialBase ?? builtins.find(({ id, version, digest }) =>
      editing?.base_bundle.id === id && editing.base_bundle.version === version &&
      editing.base_bundle.digest === digest
    ) ?? builtins[0]!;
  const initialDefaults = renderStyleDefaultsFromTemplateMetadata(resolvedInitialBase);
  const [baseKey, setBaseKey] = useState(() => bundleKey(resolvedInitialBase));
  const [name, setName] = useState(
    editing?.display_name ?? (editor.mode === "create" ? editor.name ?? "" : ""),
  );
  const [description, setDescription] = useState(
    editing?.description ?? (editor.mode === "create" ? editor.description ?? "" : ""),
  );
  const [spec, setSpec] = useState<RenderStyleSpecV2>(
    editing?.spec ?? (editor.mode === "create" ? editor.spec : undefined) ??
      initialDefaults.spec,
  );
  const [intent, setIntent] = useState<RenderStyleIntentV2>(
    editing?.intent ?? (editor.mode === "create" ? editor.intent : undefined) ??
      initialDefaults.intent,
  );
  const [useCases, setUseCases] = useState((
    editing?.intent.use_cases ??
    (editor.mode === "create" ? editor.intent?.use_cases : undefined) ??
    initialDefaults.intent.use_cases
  ).join(", "));
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [headRevision, setHeadRevision] = useState(editing?.revision ?? 0);
  const [failed, setFailed] = useState<"conflict" | "other">();
  const selectedBase = builtins.find((style) => bundleKey(style) === baseKey);

  const save = async (): Promise<void> => {
    if (saving || name.trim() === "" || selectedBase === undefined) return;
    setSaving(true);
    setFailed(undefined);
    const normalizedIntent = {
      ...intent,
      use_cases: normalizeUseCases(useCases),
    };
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
          intent: normalizedIntent,
          spec,
        });
      } else {
        await api.update({
          description,
          display_name: name,
          expected_revision: headRevision,
          intent: normalizedIntent,
          render_style_id: editing.render_style_id,
          spec,
        });
      }
      onSaved();
    } catch (error) {
      setFailed(isConflict(error) ? "conflict" : "other");
    } finally {
      setSaving(false);
    }
  };

  const refreshRevision = async (): Promise<void> => {
    if (editing === undefined || saving || refreshing) return;
    setRefreshing(true);
    try {
      const catalog = await api.list();
      const current = catalog.managed.find(({ render_style_id }) =>
        render_style_id === editing.render_style_id
      );
      if (current === undefined) throw new Error("render_style_missing");
      setHeadRevision(current.revision);
      setFailed(undefined);
    } catch {
      setFailed("other");
    } finally {
      setRefreshing(false);
    }
  };

  const setTypography = <Key extends keyof RenderStyleSpecV2["typography"]>(
    key: Key,
    value: RenderStyleSpecV2["typography"][Key],
  ): void => setSpec((current) => ({
    ...current,
    typography: { ...current.typography, [key]: value },
  }));

  return (
    <div aria-label={editing === undefined ? t("renderStyles.editor.create") : t("renderStyles.editor.edit")} aria-modal="true" className="compact-dialog render-style-dialog" role="dialog">
      <h2>{editing === undefined ? t("renderStyles.editor.create") : t("renderStyles.editor.edit")}</h2>
      <div className="render-style-editor-scroll">
        <fieldset className="render-style-editor-group">
          <legend>{t("renderStyles.group.identity")}</legend>
          <div className="render-style-editor-grid">
            <LabeledText label={t("renderStyles.field.name")} maxLength={128} onChange={setName} value={name} />
            <label><span>{t("renderStyles.field.base")}</span><select aria-label={t("renderStyles.field.base")} disabled={editing !== undefined} onChange={(event) => {
              const nextKey = event.currentTarget.value;
              setBaseKey(nextKey);
              const nextBase = builtins.find((style) => bundleKey(style) === nextKey);
              if (editor.mode === "create" && nextBase !== undefined) {
                const defaults = renderStyleDefaultsFromTemplateMetadata(nextBase);
                setSpec(defaults.spec);
                setIntent(defaults.intent);
                setUseCases(defaults.intent.use_cases.join(", "));
              }
            }} value={baseKey}>{builtins.map((style) => <option key={bundleKey(style)} value={bundleKey(style)}>{style.displayName}</option>)}</select></label>
            <label className="render-style-wide-field"><span>{t("renderStyles.field.description")}</span><textarea aria-label={t("renderStyles.field.description")} maxLength={500} onChange={(event) => setDescription(event.currentTarget.value)} rows={3} value={description} /></label>
          </div>
        </fieldset>
        <fieldset className="render-style-editor-group">
          <legend>{t("renderStyles.group.colors")}</legend>
          <div className="render-style-editor-grid">
            {(["accent", "ink", "muted", "surface"] as const).map((key) => (
              <label key={key}><span>{t(`renderStyles.field.${key}`)}</span><div className="render-style-color-field"><input aria-label={t(`renderStyles.field.${key}`)} onChange={(event) => setSpec((current) => ({ ...current, colors: { ...current.colors, [key]: event.currentTarget.value.toUpperCase() } }))} type="color" value={spec.colors[key]} /><code>{spec.colors[key]}</code></div></label>
            ))}
          </div>
        </fieldset>
        <fieldset className="render-style-editor-group">
          <legend>{t("renderStyles.group.typography")}</legend>
          <div className="render-style-editor-grid">
            <NumberField label={t("renderStyles.field.titleSize")} max={160} min={24} onChange={(value) => setTypography("title_size_px", value)} step={1} value={spec.typography.title_size_px} />
            <NumberField label={t("renderStyles.field.titleWeight")} max={900} min={300} onChange={(value) => setTypography("title_weight", value)} step={50} value={spec.typography.title_weight} />
            <NumberField label={t("renderStyles.field.titleLineHeight")} max={1.5} min={0.9} onChange={(value) => setTypography("title_line_height", value)} step={0.01} value={spec.typography.title_line_height} />
            <NumberField label={t("renderStyles.field.bodySize")} max={48} min={18} onChange={(value) => setTypography("body_size_px", value)} step={1} value={spec.typography.body_size_px} />
            <NumberField label={t("renderStyles.field.bodyLineHeight")} max={2} min={1.1} onChange={(value) => setTypography("body_line_height", value)} step={0.01} value={spec.typography.body_line_height} />
            <NumberField label={t("renderStyles.field.letterSpacing")} max={0.12} min={-0.04} onChange={(value) => setTypography("letter_spacing_em", value)} step={0.01} value={spec.typography.letter_spacing_em} />
          </div>
        </fieldset>
        <fieldset className="render-style-editor-group">
          <legend>{t("renderStyles.group.layout")}</legend>
          <div className="render-style-editor-grid">
            <EnumField label={t("renderStyles.field.density")} onChange={(density) => setSpec((current) => ({ ...current, composition: { ...current.composition, density: density as RenderStyleSpecV2["composition"]["density"] } }))} options={["compact", "balanced", "spacious"]} value={spec.composition.density} />
            <EnumField label={t("renderStyles.field.textAlign")} onChange={(text_align) => setSpec((current) => ({ ...current, composition: { ...current.composition, text_align: text_align as RenderStyleSpecV2["composition"]["text_align"] } }))} options={["left", "center", "right"]} value={spec.composition.text_align} />
            <NumberField label={t("renderStyles.field.cornerRadius")} max={64} min={0} onChange={(corner_radius_px) => setSpec((current) => ({ ...current, media: { ...current.media, corner_radius_px } }))} step={1} value={spec.media.corner_radius_px} />
            <EnumField label={t("renderStyles.field.mediaFit")} onChange={(fit) => setSpec((current) => ({ ...current, media: { ...current.media, fit: fit as RenderStyleSpecV2["media"]["fit"] } }))} options={["cover", "contain"]} value={spec.media.fit} />
            <EnumField label={t("renderStyles.field.mediaPosition")} onChange={(position) => setSpec((current) => ({ ...current, media: { ...current.media, position: position as RenderStyleSpecV2["media"]["position"] } }))} options={["center", "top", "bottom"]} value={spec.media.position} />
          </div>
        </fieldset>
        <fieldset className="render-style-editor-group">
          <legend>{t("renderStyles.group.intent")}</legend>
          <div className="render-style-editor-grid">
            <EnumField label={t("renderStyles.field.contentFocus")} onChange={(content_focus) => setIntent((current) => ({ ...current, content_focus: content_focus as RenderStyleIntentV2["content_focus"] }))} options={["visual", "balanced", "text"]} value={intent.content_focus} />
            <LabeledText label={t("renderStyles.field.useCases")} maxLength={392} onChange={setUseCases} value={useCases} />
            <div className="render-style-moods render-style-wide-field">
              <span>{t("renderStyles.field.moods")}</span>
              <div>{MOODS.map((mood) => <label key={mood}><input checked={intent.moods.includes(mood)} disabled={!intent.moods.includes(mood) && intent.moods.length >= 4} onChange={(event) => setIntent((current) => ({ ...current, moods: event.currentTarget.checked ? [...current.moods, mood] : current.moods.filter((value) => value !== mood) }))} type="checkbox" />{mood}</label>)}</div>
            </div>
          </div>
        </fieldset>
      </div>
      {failed === undefined ? null : (
        <div className="render-style-save-error">
          <p className="inline-error" role="alert">{t(failed === "conflict" ? "renderStyles.saveConflict" : "renderStyles.saveFailed")}</p>
          {failed !== "conflict" ? null : (
            <button className="secondary-button" disabled={refreshing} onClick={() => void refreshRevision()} type="button">
              <RotateCcw aria-hidden="true" size={14} />
              {refreshing ? t("common.loading") : t("renderStyles.refreshRevision")}
            </button>
          )}
        </div>
      )}
      <div className="compact-dialog-actions"><button className="secondary-button" disabled={saving || refreshing} onClick={onCancel} type="button">{t("common.cancel")}</button><button className="action-button" disabled={saving || refreshing || name.trim() === ""} onClick={() => void save()} type="button">{saving ? t("common.loading") : t("renderStyles.save")}</button></div>
    </div>
  );
}

function LabeledText({ label, maxLength, onChange, value }: { readonly label: string; readonly maxLength: number; readonly onChange: (value: string) => void; readonly value: string }): React.JSX.Element {
  return <label><span>{label}</span><input aria-label={label} maxLength={maxLength} onChange={(event) => onChange(event.currentTarget.value)} value={value} /></label>;
}

function NumberField({ label, max, min, onChange, step, value }: { readonly label: string; readonly max: number; readonly min: number; readonly onChange: (value: number) => void; readonly step: number; readonly value: number }): React.JSX.Element {
  return <label><span>{label}</span><input aria-label={label} max={max} min={min} onChange={(event) => onChange(Number(event.currentTarget.value))} step={step} type="number" value={value} /></label>;
}

function EnumField({ label, onChange, options, value }: { readonly label: string; readonly onChange: (value: string) => void; readonly options: readonly string[]; readonly value: string }): React.JSX.Element {
  return <label><span>{label}</span><select aria-label={label} onChange={(event) => onChange(event.currentTarget.value)} value={value}>{options.map((option) => <option key={option} value={option}>{option}</option>)}</select></label>;
}

function DeleteDialog({ api, onCancel, onRemoved, record }: { readonly api: OnePixApi["renderStyles"]; readonly onCancel: () => void; readonly onRemoved: () => void; readonly record: RenderStyleRecordV2 }): React.JSX.Element {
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

function bundleKey(bundle: Pick<TemplateSummary, "digest" | "id" | "version">): string {
  return JSON.stringify([bundle.id, bundle.version, bundle.digest]);
}

function normalizeUseCases(value: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const candidate of value.split(/[,，\n]/u)) {
    const tag = candidate.trim();
    const identity = tag.normalize("NFKC").toLocaleLowerCase("und");
    if (tag !== "" && !seen.has(identity) && result.length < 8) {
      seen.add(identity);
      result.push(tag);
    }
  }
  return result;
}

function isConflict(error: unknown): boolean {
  return error !== null && typeof error === "object" && "code" in error &&
    error.code === "RENDER_STYLE_CONFLICT";
}
