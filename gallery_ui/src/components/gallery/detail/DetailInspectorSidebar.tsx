import {
  Boxes,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  FileJson,
  Layers,
  Palette,
  Save,
  Send,
  Sliders,
  Sparkles,
} from "lucide-react";
import { useI18n } from "../../../i18n/I18nProvider";
import type { ImageMetadata, ImageRecord, VariantGroup } from "../../../types/universal-gallery";
import { getPositivePromptText } from "../../../utils/metadata";
import type { DetailDraft, DetailDraftField } from "./detailHelpers";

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
  onApplyLoraStack: (image: ImageRecord) => Promise<void>;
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
}: DetailInspectorSidebarProps) {
  const { t } = useI18n();
  const { title: draftTitle, category: draftCategory, notes: draftNotes, filename: draftFilename } = draft;

  return (
    <aside className={`ue-lightbox-inspector ${showInspector ? "is-open" : ""}`} inert={!showInspector} aria-hidden={!showInspector}>
      <div className="ue-lightbox-inspector-head">
        <div>
          <h3>{draftFilename || image.filename}</h3>
          <p>{detailStats.join(" · ")}</p>
        </div>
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

          {(metadata?.recipe?.checkpoint || (metadata?.recipe?.loras && metadata.recipe.loras.length > 0)) ? (
            <div className="ue-recipe-card">
              <div className="ue-recipe-card-head">
                <div className="ue-recipe-card-title">
                  <Cpu size={14} />
                  <span>{t("recipeCheckpoint")} & {t("recipeLoras")}</span>
                </div>
              </div>
              {metadata.recipe?.checkpoint ? (
                <div className="ue-recipe-model-badge" title={metadata.recipe.checkpoint}>
                  <Boxes size={13} />
                  <span>{metadata.recipe.checkpoint}</span>
                </div>
              ) : null}
              {metadata.recipe?.loras && metadata.recipe.loras.length > 0 ? (
                <div className="ue-recipe-lora-list">
                  {metadata.recipe.loras.map((lora, idx) => (
                    <div key={`${lora.name}-${idx}`} className="ue-recipe-lora-chip">
                      <span className="ue-recipe-lora-name" title={lora.name}>
                        {lora.name}
                      </span>
                      <div className="ue-recipe-lora-weights">
                        <span className="ue-recipe-lora-weight-tag" title={t("loraModelWeight")}>
                          M:{lora.strength_model}
                        </span>
                        {lora.strength_clip !== lora.strength_model ? (
                          <span className="ue-recipe-lora-weight-tag" title={t("loraClipWeight")}>
                            C:{lora.strength_clip}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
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

                {metadata.recipe.loras && metadata.recipe.loras.length > 0 ? (
                  <button
                    className="ue-secondary-btn"
                    type="button"
                    onClick={() => void onApplyLoraStack(image)}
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
