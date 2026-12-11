import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  ExternalLink,
  FileJson,
  Layers,
  Palette,
  Save,
  Search,
  Send,
  Sliders,
  Sparkles,
} from "lucide-react";
import { useI18n } from "../../../i18n/I18nProvider";
import type { ImageMetadata, ImageRecipeLora, ImageRecipeLoraManagerItem, ImageRecord, VariantGroup } from "../../../types/universal-gallery";
import { getPositivePromptText } from "../../../utils/metadata";
import type { DetailDraft, DetailDraftField } from "./detailHelpers";

interface EditableLoraEntry {
  key: string;
  source: ImageRecipeLora;
  checked: boolean;
  strengthModel: string;
  strengthClip: string;
}

const formatLoraStrength = (value: number | string | null | undefined, fallback = "1"): string => {
  if (value === null || value === undefined || value === "") return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? String(num) : String(value);
};

interface DetailInspectorSidebarProps {
  image: ImageRecord;
  showInspector: boolean;
  detailStats: string[];
  draft: DetailDraft;
  isEditorBusy: boolean;
  hasUnsavedEdits: boolean;
  isFilenameDirty: boolean;
  isStateDirty: boolean;
  isSavingState: boolean;
  isLoading: boolean;
  error: string | null;
  stateSaveError: string | null;
  metadata: ImageMetadata | null;
  metadataKeys: string[];
  relatedVariantGroups: VariantGroup[];
  copiedField: string | null;
  canOpenWorkflow: boolean;
  onSetDraftField: <K extends DetailDraftField>(field: K, value: DetailDraft[K]) => void;
  onClearFileActionError: () => void;
  onSave: () => Promise<void>;
  onCopyPositivePrompt: () => Promise<void>;
  onCopyNegativePrompt: () => Promise<void>;
  onCopyFullRecipe: () => Promise<void>;
  onCopySeed: (seedVal: number | string) => Promise<void>;
  onOpenWorkflow: (image: ImageRecord) => Promise<void>;
  onApplyLoraStack: (image: ImageRecord, selectedLoras?: ImageRecipeLoraManagerItem[]) => Promise<void>;
  onSearchByColor?: (hex: string) => void;
  onFindSimilar?: (image: ImageRecord) => void;
}

export function DetailInspectorSidebar({
  image,
  showInspector,
  detailStats,
  draft,
  isEditorBusy,
  hasUnsavedEdits,
  isFilenameDirty,
  isStateDirty,
  isSavingState,
  isLoading,
  error,
  stateSaveError,
  metadata,
  metadataKeys,
  relatedVariantGroups,
  copiedField,
  canOpenWorkflow,
  onSetDraftField,
  onClearFileActionError,
  onSave,
  onCopyPositivePrompt,
  onCopyNegativePrompt,
  onCopyFullRecipe,
  onCopySeed,
  onOpenWorkflow,
  onApplyLoraStack,
  onSearchByColor,
  onFindSimilar,
}: DetailInspectorSidebarProps) {
  const { t } = useI18n();
  const { title: draftTitle, category: draftCategory, notes: draftNotes, filename: draftFilename } = draft;

  const recipeLoras = useMemo(() => metadata?.recipe?.loras ?? [], [metadata?.recipe?.loras]);
  const [loraEntries, setLoraEntries] = useState<EditableLoraEntry[]>([]);

  useEffect(() => {
    setLoraEntries(
      recipeLoras.map((lora, idx) => {
        const modelStr = formatLoraStrength(lora.strength_model, "1");
        const clipStr = formatLoraStrength(lora.strength_clip, modelStr);
        return {
          key: `${lora.name}-${idx}`,
          source: lora,
          checked: true,
          strengthModel: modelStr,
          strengthClip: clipStr,
        };
      }),
    );
  }, [image.relative_path, recipeLoras]);

  const selectedLoraItems = useMemo<ImageRecipeLoraManagerItem[]>(
    () =>
      loraEntries
        .filter((entry) => entry.checked)
        .map((entry) => {
          const parsedModel = Number(entry.strengthModel);
          const parsedClip = Number(entry.strengthClip);
          const modelVal = Number.isFinite(parsedModel) ? parsedModel : entry.source.strength_model ?? 1;
          const clipVal = Number.isFinite(parsedClip) ? parsedClip : modelVal;
          return {
            name: entry.source.name,
            strength_model: modelVal,
            strength_clip: clipVal,
            enabled: true,
            local_status: entry.source.local_status,
            local_path: entry.source.local_path,
            local_name: entry.source.local_name,
          };
        }),
    [loraEntries],
  );

  const paletteSwatches = useMemo(() => {
    const raw = Array.isArray(image.palette) ? image.palette : [];
    const list = raw.filter((item): item is string => typeof item === "string" && /^#[0-9a-f]{6}$/i.test(item.trim()));
    if (!list.length && image.dominant_color && /^#[0-9a-f]{6}$/i.test(image.dominant_color.trim())) {
      return [image.dominant_color.trim().toLowerCase()];
    }
    return list.slice(0, 5);
  }, [image.dominant_color, image.palette]);

  return (
    <aside className={`ue-lightbox-inspector ${showInspector ? "is-open" : ""}`} inert={!showInspector} aria-hidden={!showInspector}>
      <div className="ue-lightbox-inspector-head">
        <div>
          <h3>{draftFilename || image.filename}</h3>
          <p>{detailStats.join(" · ")}</p>
        </div>
        <div className="ue-detail-head-actions">
          <a
            href={image.url}
            target="_blank"
            rel="noreferrer"
            className="ue-detail-link ue-detail-link--icon"
            aria-label={t("modalOpenFull")}
            title={t("modalOpenFull")}
          >
            <ExternalLink size={14} />
          </a>
          {onFindSimilar ? (
            <button
              type="button"
              className="ue-detail-link ue-detail-find-similar-btn"
              onClick={() => onFindSimilar(image)}
            >
              <Search size={14} />
              <span>{t("imageSearchFindSimilar")}</span>
            </button>
          ) : null}
        </div>
      </div>

      <section className="ue-detail-section">
        <div className="ue-detail-section-title">
          <Palette size={15} />
          <span>{t("modalEditSection")}</span>
        </div>

        <div className="ue-detail-form">
          <label>
            <span>{t("modalTitleField")}</span>
            <input
              value={draftTitle}
              disabled={isEditorBusy}
              onChange={(event) => onSetDraftField("title", event.target.value)}
              placeholder={t("galleryTitlePlaceholder")}
            />
          </label>
          <label>
            <span>{t("modalFilenameField")}</span>
            <input value={draftFilename} disabled={isEditorBusy} onChange={(event) => { onSetDraftField("filename", event.target.value); onClearFileActionError(); }} />
          </label>
          <label>
            <span>{t("modalCategory")}</span>
            <input
              value={draftCategory}
              disabled={isEditorBusy}
              onChange={(event) => onSetDraftField("category", event.target.value)}
              placeholder={t("galleryCategoryPlaceholder")}
            />
          </label>
          <label>
            <span>{t("modalNotesField")}</span>
            <textarea
              value={draftNotes}
              disabled={isEditorBusy}
              onChange={(event) => onSetDraftField("notes", event.target.value)}
              placeholder={t("galleryNotesPlaceholder")}
            />
          </label>
        </div>

        <div className="ue-detail-savebar">
          <div className="ue-detail-savecopy">
            <strong>{hasUnsavedEdits ? t("modalUnsavedStateBadge") : t("modalSavedStateBadge")}</strong>
            <span>{t(isFilenameDirty ? "modalFilenameRenameHint" : "modalSaveHint")}</span>
          </div>
          <button
            className="ue-icon-action ue-icon-action--filled"
            onClick={() => void onSave()}
            disabled={!isStateDirty || isSavingState || isLoading}
            aria-label={isSavingState ? t("commonLoading") : t("modalSaveState")}
            title={isSavingState ? t("commonLoading") : t("modalSaveState")}
          >
            <Save size={14} />
          </button>
        </div>
        {stateSaveError ? <div className="ue-inline-error">{stateSaveError}</div> : null}
      </section>

      {isLoading ? (
        <div className="ue-detail-state">
          <div className="ue-loading-orb" />
          <p>{t("modalLoading")}</p>
        </div>
      ) : error ? (
        <div className="ue-inline-error">{error}</div>
      ) : (
        <div className="ue-recipe-container">
          {getPositivePromptText(metadata) ? (
            <div className="ue-recipe-card ue-recipe-card--positive">
              <div className="ue-recipe-card-head">
                <div className="ue-recipe-card-title">
                  <span className="ue-recipe-indicator ue-recipe-indicator--positive" />
                  <span>{t("metadataPositivePrompt")}</span>
                </div>
                <button
                  className={`ue-recipe-copy-btn ${copiedField === "positive" ? "is-copied" : ""}`}
                  onClick={() => void onCopyPositivePrompt()}
                  type="button"
                  aria-label={t("metadataCopyPositive")}
                >
                  {copiedField === "positive" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedField === "positive" ? t("recipeCopiedSuccess") : t("recipeCopyPositive")}</span>
                </button>
              </div>
              <div className="ue-recipe-prompt-body">{getPositivePromptText(metadata)}</div>
            </div>
          ) : null}

          {(metadata?.recipe?.negative_prompt || metadata?.summary?.negative_prompt) ? (
            <div className="ue-recipe-card ue-recipe-card--negative">
              <div className="ue-recipe-card-head">
                <div className="ue-recipe-card-title">
                  <span className="ue-recipe-indicator ue-recipe-indicator--negative" />
                  <span>{t("metadataNegativePrompt")}</span>
                </div>
                <button
                  className={`ue-recipe-copy-btn ${copiedField === "negative" ? "is-copied" : ""}`}
                  onClick={() => void onCopyNegativePrompt()}
                  type="button"
                  aria-label={t("recipeCopyNegative")}
                >
                  {copiedField === "negative" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedField === "negative" ? t("recipeCopiedSuccess") : t("recipeCopyNegative")}</span>
                </button>
              </div>
              <div className="ue-recipe-prompt-body">
                {metadata.recipe?.negative_prompt || metadata.summary.negative_prompt}
              </div>
            </div>
          ) : null}

          {(metadata?.recipe?.checkpoint || loraEntries.length > 0) ? (
            <div className="ue-recipe-card">
              <div className="ue-recipe-card-head">
                <div className="ue-recipe-card-title">
                  <Cpu size={14} />
                  <span>{t("recipeCheckpoint")} & {t("recipeLoras")}</span>
                </div>
                {loraEntries.length > 0 ? (
                  <button
                    className="ue-recipe-copy-btn ue-recipe-apply-inline-btn"
                    type="button"
                    disabled={selectedLoraItems.length === 0}
                    onClick={() => void onApplyLoraStack(image, selectedLoraItems)}
                    title={selectedLoraItems.length ? t("loraApplySelected", { count: selectedLoraItems.length }) : t("loraSelectNoneHint")}
                  >
                    <Layers size={12} />
                    <span>{t("loraApplySelected", { count: selectedLoraItems.length })}</span>
                  </button>
                ) : null}
              </div>
              {metadata?.recipe?.checkpoint ? (
                <div className="ue-recipe-model-badge" title={metadata.recipe.checkpoint}>
                  <Boxes size={13} />
                  <span>{metadata.recipe.checkpoint}</span>
                </div>
              ) : null}
              {loraEntries.length > 0 ? (
                <div className="ue-recipe-lora-list">
                  {loraEntries.map((entry, idx) => {
                    const status = entry.source.local_status;
                    const hasDistinctClip = entry.strengthClip !== entry.strengthModel;
                    return (
                      <div key={entry.key} className={`ue-recipe-lora-chip ${entry.checked ? "is-checked" : "is-unchecked"}`}>
                        <button
                          type="button"
                          className={`ue-lora-check-btn ${entry.checked ? "active" : ""}`}
                          aria-pressed={entry.checked}
                          aria-label={entry.source.name}
                          onClick={() => {
                            setLoraEntries((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, checked: !item.checked } : item)),
                            );
                          }}
                        >
                          {entry.checked ? <Check size={11} strokeWidth={2.75} /> : null}
                        </button>
                        <div className="ue-recipe-lora-main">
                          <span
                            className="ue-recipe-lora-name"
                            title={entry.source.local_path ? `${entry.source.name} -> ${entry.source.local_path}` : entry.source.name}
                          >
                            {entry.source.name}
                          </span>
                          {status === "installed" ? (
                            <span className="ue-lora-local-status is-installed" title={entry.source.local_path || ""}>
                              <CheckCircle2 size={11} />
                              <span>{t("loraStatusInstalled")}</span>
                            </span>
                          ) : status === "missing" ? (
                            <span className="ue-lora-local-status is-missing">
                              <AlertTriangle size={11} />
                              <span>{t("loraStatusMissing")}</span>
                            </span>
                          ) : null}
                        </div>
                        <div className="ue-recipe-lora-weights">
                          <label className="ue-lora-weight-input" title={t("loraModelWeight")}>
                            <span>M</span>
                            <input
                              type="number"
                              step={0.05}
                              min={-3}
                              max={4}
                              aria-label={`${entry.source.name} ${t("loraModelWeightShort")}`}
                              value={entry.strengthModel}
                              onChange={(event) => {
                                const val = event.target.value;
                                setLoraEntries((prev) =>
                                  prev.map((item, i) => {
                                    if (i !== idx) return item;
                                    const keepSynced = item.strengthClip === item.strengthModel;
                                    return {
                                      ...item,
                                      strengthModel: val,
                                      strengthClip: keepSynced ? val : item.strengthClip,
                                    };
                                  }),
                                );
                              }}
                            />
                          </label>
                          {hasDistinctClip ? (
                            <label className="ue-lora-weight-input" title={t("loraClipWeight")}>
                              <span>C</span>
                              <input
                                type="number"
                                step={0.05}
                                min={-3}
                                max={4}
                                aria-label={`${entry.source.name} ${t("loraClipWeightShort")}`}
                                value={entry.strengthClip}
                                onChange={(event) => {
                                  const val = event.target.value;
                                  setLoraEntries((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, strengthClip: val } : item)),
                                  );
                                }}
                              />
                            </label>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {paletteSwatches.length > 0 ? (
            <div className="ue-recipe-card ue-detail-palette-card">
              <div className="ue-recipe-card-head">
                <div className="ue-recipe-card-title">
                  <Palette size={14} />
                  <span>{t("detailColorPalette")}</span>
                </div>
              </div>
              <div className="ue-detail-palette-strip">
                {paletteSwatches.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className="ue-detail-swatch-btn"
                    title={`${hex} · ${t("gallerySearchByColor")}`}
                    aria-label={`${t("gallerySearchByColor")} ${hex}`}
                    onClick={() => onSearchByColor?.(hex)}
                  >
                    <span className="ue-detail-swatch-dot" style={{ background: hex }} />
                    <code>{hex}</code>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {metadata?.recipe && (
            metadata.recipe.steps ||
            metadata.recipe.cfg ||
            metadata.recipe.sampler ||
            metadata.recipe.seed !== null ||
            metadata.recipe.width
          ) ? (
            <div className="ue-recipe-card">
              <div className="ue-recipe-card-head">
                <div className="ue-recipe-card-title">
                  <Sliders size={14} />
                  <span>{t("recipeParams")}</span>
                </div>
                <button
                  className={`ue-recipe-copy-btn ${copiedField === "full" ? "is-copied" : ""}`}
                  onClick={() => void onCopyFullRecipe()}
                  type="button"
                  aria-label={t("recipeCopyFull")}
                >
                  {copiedField === "full" ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedField === "full" ? t("recipeCopiedSuccess") : t("recipeCopyFull")}</span>
                </button>
              </div>

              <div className="ue-recipe-params-grid">
                {metadata.recipe.seed !== null && metadata.recipe.seed !== undefined ? (
                  <div className="ue-recipe-param-item">
                    <span className="ue-recipe-param-label">{t("recipeSeed")}</span>
                    <div className="ue-recipe-param-value">
                      <span title={String(metadata.recipe.seed)}>{String(metadata.recipe.seed)}</span>
                      <button
                        className="ue-recipe-param-copy-btn"
                        onClick={() => void onCopySeed(metadata.recipe!.seed!)}
                        title={t("recipeCopySeed")}
                        type="button"
                      >
                        <Copy size={11} />
                      </button>
                    </div>
                  </div>
                ) : null}

                {metadata.recipe.steps ? (
                  <div className="ue-recipe-param-item">
                    <span className="ue-recipe-param-label">{t("recipeSteps")}</span>
                    <div className="ue-recipe-param-value">{metadata.recipe.steps}</div>
                  </div>
                ) : null}

                {metadata.recipe.cfg ? (
                  <div className="ue-recipe-param-item">
                    <span className="ue-recipe-param-label">{t("recipeCfg")}</span>
                    <div className="ue-recipe-param-value">{metadata.recipe.cfg}</div>
                  </div>
                ) : null}

                {metadata.recipe.sampler ? (
                  <div className="ue-recipe-param-item">
                    <span className="ue-recipe-param-label">{t("recipeSampler")}</span>
                    <div className="ue-recipe-param-value" title={`${metadata.recipe.sampler} / ${metadata.recipe.scheduler || "normal"}`}>
                      {metadata.recipe.sampler}
                    </div>
                  </div>
                ) : null}

                {metadata.recipe.width && metadata.recipe.height ? (
                  <div className="ue-recipe-param-item">
                    <span className="ue-recipe-param-label">{t("recipeSize")}</span>
                    <div className="ue-recipe-param-value">{`${metadata.recipe.width} × ${metadata.recipe.height}`}</div>
                  </div>
                ) : null}

                {metadata.recipe.denoise !== null && metadata.recipe.denoise !== undefined ? (
                  <div className="ue-recipe-param-item">
                    <span className="ue-recipe-param-label">{t("recipeDenoise")}</span>
                    <div className="ue-recipe-param-value">{metadata.recipe.denoise}</div>
                  </div>
                ) : null}
              </div>

              <div className="ue-recipe-bottom-actions">
                {canOpenWorkflow ? (
                  <button
                    className="ue-secondary-btn"
                    type="button"
                    onClick={() => void onOpenWorkflow(image)}
                  >
                    <Send size={13} />
                    <span>{t("recipeSendWorkflow")}</span>
                  </button>
                ) : null}

                {loraEntries.length > 0 ? (
                  <button
                    className="ue-secondary-btn"
                    type="button"
                    disabled={selectedLoraItems.length === 0}
                    onClick={() => void onApplyLoraStack(image, selectedLoraItems)}
                  >
                    <Layers size={13} />
                    <span>{t("recipeApplyLoraStack")}</span>
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {metadata?.artist_prompts?.length ? (
            <details className="ue-detail-disclosure">
              <summary>
                <Sparkles size={14} />
                <span>{t("modalPromptSection")}</span>
                <strong>{metadata.artist_prompts.length}</strong>
              </summary>
              <div className="ue-detail-pill-list">
                {metadata.artist_prompts.map((prompt, index) => (
                  <div key={`${prompt}-${index}`} className="ue-detail-pill">
                    {prompt}
                  </div>
                ))}
              </div>
            </details>
          ) : null}

          <details className="ue-detail-disclosure">
            <summary>
              <Palette size={14} />
              <span>{t("modalEditSection")}</span>
            </summary>

            <div className="ue-detail-form" style={{ marginTop: "12px" }}>
              <label>
                <span>{t("modalTitleField")}</span>
                <input
                  value={draftTitle}
                  disabled={isEditorBusy}
                  onChange={(event) => onSetDraftField("title", event.target.value)}
                  placeholder={t("galleryTitlePlaceholder")}
                />
              </label>
              <label>
                <span>{t("modalFilenameField")}</span>
                <input value={draftFilename} disabled={isEditorBusy} onChange={(event) => { onSetDraftField("filename", event.target.value); onClearFileActionError(); }} />
              </label>
              <label>
                <span>{t("modalCategory")}</span>
                <input
                  value={draftCategory}
                  disabled={isEditorBusy}
                  onChange={(event) => onSetDraftField("category", event.target.value)}
                  placeholder={t("galleryCategoryPlaceholder")}
                />
              </label>
              <label>
                <span>{t("modalNotesField")}</span>
                <textarea
                  value={draftNotes}
                  disabled={isEditorBusy}
                  onChange={(event) => onSetDraftField("notes", event.target.value)}
                  placeholder={t("galleryNotesPlaceholder")}
                />
              </label>
            </div>

            <div className="ue-detail-savebar">
              <div className="ue-detail-savecopy">
                <strong>{hasUnsavedEdits ? t("modalUnsavedStateBadge") : t("modalSavedStateBadge")}</strong>
                <span>{t(isFilenameDirty ? "modalFilenameRenameHint" : "modalSaveHint")}</span>
              </div>
              <button
                className="ue-icon-action ue-icon-action--filled"
                onClick={() => void onSave()}
                disabled={!isStateDirty || isSavingState || isLoading}
                aria-label={isSavingState ? t("commonLoading") : t("modalSaveState")}
                title={isSavingState ? t("commonLoading") : t("modalSaveState")}
              >
                <Save size={14} />
              </button>
            </div>
            {stateSaveError ? <div className="ue-inline-error">{stateSaveError}</div> : null}
          </details>

          {metadata?.metadata && metadataKeys.length ? (
            <details className="ue-detail-disclosure">
              <summary>
                <FileJson size={14} />
                <span>{t("modalMetadataSection")}</span>
                <strong>{metadataKeys.length}</strong>
              </summary>
              <pre className="ue-meta-raw">{JSON.stringify(metadata.metadata, null, 2)}</pre>
            </details>
          ) : !getPositivePromptText(metadata) && !metadata?.recipe ? (
            <div className="ue-detail-state ue-detail-state--empty">
              <p>{t("modalNoMetadata")}</p>
            </div>
          ) : null}

          {relatedVariantGroups.length ? (
            <details className="ue-detail-disclosure">
              <summary>
                <Boxes size={14} />
                <span>{t("variantRelated")}</span>
                <strong>{relatedVariantGroups.length}</strong>
              </summary>
              <div className="ue-detail-variant-list">
                {relatedVariantGroups.map((group) => (
                  <div key={group.id} className="ue-detail-variant-item">
                    <img src={group.cover_image.thumb_url} alt={group.cover_image.filename} loading="lazy" decoding="async" />
                    <span>
                      <strong>{t(`variantType_${group.type}`)}</strong>
                      <small>{t("variantImageCount", { count: group.count })}</small>
                    </span>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </div>
      )}
    </aside>
  );
}
