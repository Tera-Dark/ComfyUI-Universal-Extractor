import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardCopy, Cpu, FolderSearch, ImagePlus, Loader2, RefreshCw, Search, Sparkles, X } from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider";
import { galleryApi } from "../../services/galleryApi";
import type { ImageRecord, ImageSearchMatchReason, ImageSearchMode, ImageSearchResponse, ImageSearchStatusResponse } from "../../types/universal-gallery";
import { FloatingLayerPortal, useDismissableLayer } from "../../utils/interaction";
import { useOperationStatus } from "../shared/OperationStatusCenter";
import "./imageSearch.css";

interface Props {
  suspended?: boolean;
  initialFile?: File | null;
  initialImage?: ImageRecord | null;
  onClose: () => void;
  onOpenDetail: (image: ImageRecord, scope?: ImageRecord[]) => void;
  onLocate: (image: ImageRecord) => void;
}

const REASON_KEYS: Partial<Record<ImageSearchMatchReason, string>> = {
  visual_mirrored: "imageSearchReasonMirrored",
  visual_cropped: "imageSearchReasonCropped",
  semantic_match: "imageSearchReasonSemantic",
  hybrid_match: "imageSearchReasonHybrid",
};

const MODE_OPTIONS: Array<{ id: ImageSearchMode; labelKey: string; descKey: string }> = [
  { id: "visual", labelKey: "imageSearchModeVisual", descKey: "imageSearchModeVisualDesc" },
  { id: "hybrid", labelKey: "imageSearchModeHybrid", descKey: "imageSearchModeHybridDesc" },
  { id: "semantic", labelKey: "imageSearchModeSemantic", descKey: "imageSearchModeSemanticDesc" },
];

export const ImageSearchModal = ({ initialFile, initialImage, onClose, onOpenDetail, onLocate, suspended = false }: Props) => {
  const { t } = useI18n();
  const { notify } = useOperationStatus();
  const [file, setFile] = useState<File | null>(initialFile ?? null);
  const [sourceImage, setSourceImage] = useState<ImageRecord | null>(initialFile ? null : (initialImage ?? null));
  const [preview, setPreview] = useState("");
  const [mode, setMode] = useState<ImageSearchMode>("visual");
  const [statusInfo, setStatusInfo] = useState<ImageSearchStatusResponse | null>(null);
  const [refreshingStatus, setRefreshingStatus] = useState(false);
  const [buildingSemantic, setBuildingSemantic] = useState(false);
  const [result, setResult] = useState<ImageSearchResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [broad, setBroad] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLElement>(null);
  useDismissableLayer(!suspended, onClose, { closeOnResize: false });

  useEffect(() => {
    if (initialFile) {
      setFile(initialFile);
      setSourceImage(null);
    }
  }, [initialFile]);

  useEffect(() => {
    if (initialImage) {
      setSourceImage(initialImage);
      setFile(null);
    }
  }, [initialImage]);

  const fetchStatus = useCallback(async (forceRefresh = false, signal?: AbortSignal) => {
    if (typeof galleryApi.getImageSearchStatus !== "function") return;
    if (forceRefresh) setRefreshingStatus(true);
    try {
      const next = await galleryApi.getImageSearchStatus(forceRefresh, signal);
      if (!signal?.aborted) setStatusInfo(next);
    } catch {
      // Older servers or test mocks without status route fall back gracefully.
    } finally {
      if (forceRefresh && !signal?.aborted) setRefreshingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (suspended) return;
    const controller = new AbortController();
    void fetchStatus(false, controller.signal);
    return () => controller.abort();
  }, [fetchStatus, suspended]);

  const accept = useCallback((candidate?: File | null) => {
    if (!candidate) return;
    if ((!candidate.type.startsWith("image/") && !/\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(candidate.name)) || candidate.size > 20 * 1024 * 1024) {
      setError(t("imageSearchInvalid"));
      return;
    }
    setFile(candidate);
    setSourceImage(null);
    setAttempt((value) => value + 1);
  }, [t]);

  useEffect(() => {
    if (suspended) return;
    const previous = document.activeElement;
    dialog.current?.focus();
    const paste = (event: ClipboardEvent) => {
      const image = [...(event.clipboardData?.files ?? [])].find((item) => item.type.startsWith("image/"));
      if (image) { event.preventDefault(); accept(image); }
    };
    const focus = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const elements = dialog.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input, a[href]");
      if (!elements?.length) return;
      const first = elements[0], last = elements[elements.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.current)) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener("paste", paste);
    window.addEventListener("keydown", focus);
    return () => {
      window.removeEventListener("paste", paste);
      window.removeEventListener("keydown", focus);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [accept, suspended]);

  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    if (file.size > 20 * 1024 * 1024) { setError(t("imageSearchInvalid")); setBusy(false); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, t]);

  useEffect(() => {
    if ((!file && !sourceImage) || suspended) return;
    if (file && file.size > 20 * 1024 * 1024) return;
    const controller = new AbortController();
    let timer: number | undefined;
    const wait = () => new Promise<void>((resolve, reject) => {
      const abort = () => { window.clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
      controller.signal.addEventListener("abort", abort, { once: true });
      timer = window.setTimeout(() => { controller.signal.removeEventListener("abort", abort); resolve(); }, 2000);
    });
    const minimum = broad ? 55 : 70;
    const executeQuery = async () => {
      if (file) {
        return mode === "visual"
          ? galleryApi.searchByImage(file, minimum, controller.signal)
          : galleryApi.searchByImage(file, minimum, controller.signal, mode);
      }
      return galleryApi.searchByGalleryImage(
        sourceImage!.relative_path,
        minimum,
        controller.signal,
        mode === "visual" ? undefined : mode,
      );
    };
    const run = async () => {
      setBusy(true); setError(""); setProgress(t("imageSearchSearching"));
      try {
        const response = await executeQuery();
        if (controller.signal.aborted) return;
        setResult(response);
        if (response.semantic_status) {
          setStatusInfo((prev) => prev
            ? { ...prev, semantic: response.semantic_status! }
            : {
              visual: { available: true, accelerated: true, indexed: response.indexed, total: response.total, pending: response.pending },
              semantic: response.semantic_status!,
            });
        }
        if (response.job) {
          let job = response.job;
          while (["queued", "running", "cancelling"].includes(job.state)) {
            setProgress(t("imageSearchIndexing", { loaded: job.completed, total: job.total || response.total }));
            await wait();
            while (document.visibilityState === "hidden") await wait();
            job = (await galleryApi.getJob(job.id, controller.signal)).job;
          }
          if (job.state !== "succeeded") throw new Error(job.error || t("imageSearchIndexFailed"));
          const complete = await executeQuery();
          if (!controller.signal.aborted) {
            setResult(complete);
            void fetchStatus(false, controller.signal);
          }
        }
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : t("imageSearchIndexFailed"));
      } finally {
        if (!controller.signal.aborted) { setBusy(false); setProgress(""); }
      }
    };
    void run();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [file, sourceImage, broad, mode, attempt, t, suspended, fetchStatus]);

  const handleBuildSemanticIndex = async () => {
    if (typeof galleryApi.createJob !== "function" || buildingSemantic) return;
    setBuildingSemantic(true);
    try {
      await galleryApi.createJob("semantic_index", {
        whole_library: true,
        model_id: statusInfo?.semantic.model_id ?? "",
      });
      notify(t("imageSearchSemanticIndexing"), "info");
      void fetchStatus(false);
    } catch (failure) {
      notify(failure instanceof Error ? failure.message : t("imageSearchIndexFailed"), "error");
    } finally {
      setBuildingSemantic(false);
    }
  };

  const copy = async (path: string) => {
    try { await navigator.clipboard.writeText(path); notify(t("imageSearchCopied"), "success"); }
    catch { notify(t("contextCopyError"), "error"); }
  };

  const activePreview = preview || (sourceImage ? (sourceImage.thumb_url || sourceImage.url || "") : "");
  const activeFilename = file ? file.name : (sourceImage?.filename ?? "");
  const semanticStatus = statusInfo?.semantic ?? result?.semantic_status ?? null;
  const activeModeMeta = MODE_OPTIONS.find((item) => item.id === mode) ?? MODE_OPTIONS[0];
  const setupDirHint = semanticStatus?.model_dirs?.[0] || "models/clip_vision";

  return <FloatingLayerPortal>
    <div className="ue-modal-backdrop ue-image-search-backdrop" style={suspended ? { display: "none" } : undefined} aria-hidden={suspended || undefined} onClick={(event) => { event.stopPropagation(); onClose(); }}
      onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onDrop={(event) => { event.preventDefault(); event.stopPropagation(); accept(event.dataTransfer.files[0]); }}>
      <section ref={dialog} tabIndex={-1} className="ue-image-search" role="dialog" aria-modal={!suspended || undefined} aria-labelledby="image-search-title"
        onClick={(event) => event.stopPropagation()}>
        <header><div><h2 id="image-search-title"><FolderSearch size={20} />{t("imageSearchTitle")}</h2><p>{t("imageSearchIntro")}</p></div>
          <button type="button" className="ue-icon-action" aria-label={t("imageSearchClose")} onClick={onClose}><X size={18} /></button></header>
        <div className="ue-image-search-body">
          <aside>
            <button type="button" className="ue-image-search-drop" onClick={() => input.current?.click()}>
              {activePreview ? <img src={activePreview} alt={t("imageSearchReference")} /> : <ImagePlus size={32} />}
              <strong>{t(activePreview ? "imageSearchReplace" : "imageSearchChoose")}</strong><span>{t("imageSearchPaste")}</span>
            </button>
            <input ref={input} type="file" accept="image/*" aria-label={t("imageSearchChoose")} hidden onChange={(event) => { accept(event.target.files?.[0]); event.target.value = ""; }} />
            {activeFilename ? <p className="ue-image-search-filename" title={activeFilename}>{activeFilename}</p> : null}

            <div className="ue-image-search-mode-block">
              <span className="ue-image-search-field-label">{t("imageSearchModeLabel")}</span>
              <div className="ue-segmented ue-image-search-segmented" role="group" aria-label={t("imageSearchModeLabel")}>
                {MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={mode === opt.id}
                    className={`ue-segmented-btn${mode === opt.id ? " is-active" : ""}`}
                    onClick={() => setMode(opt.id)}
                  >
                    {t(opt.labelKey)}
                  </button>
                ))}
              </div>
              <p className="ue-image-search-mode-desc">{t(activeModeMeta.descKey)}</p>
            </div>

            {semanticStatus ? (
              <div className={`ue-image-search-engine-card ${semanticStatus.available ? "is-ready" : "is-unconfigured"}`}>
                <div className="ue-image-search-engine-head">
                  <span className="ue-image-search-engine-status">
                    <span className={`ue-image-search-dot ${semanticStatus.available ? "is-ready" : ""}`} aria-hidden="true" />
                    {semanticStatus.available ? <Sparkles size={13} /> : <Cpu size={13} />}
                    <span>
                      {semanticStatus.available
                        ? t("imageSearchSemanticReady", {
                          name: semanticStatus.model_name || semanticStatus.model_id,
                          loaded: semanticStatus.indexed,
                          total: semanticStatus.total,
                        })
                        : t("imageSearchSemanticUnavailable")}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="ue-image-search-mini-btn"
                    disabled={refreshingStatus}
                    onClick={() => void fetchStatus(true)}
                  >
                    <RefreshCw size={12} className={refreshingStatus ? "ue-image-search-spin" : undefined} />
                    <span>{t("imageSearchSemanticRefresh")}</span>
                  </button>
                </div>
                {semanticStatus.available && semanticStatus.pending > 0 ? (
                  <button
                    type="button"
                    className="ue-secondary-action ue-image-search-index-btn"
                    disabled={buildingSemantic}
                    onClick={() => void handleBuildSemanticIndex()}
                  >
                    <Sparkles size={12} />
                    <span>{t("imageSearchSemanticBuildIndex")}</span>
                  </button>
                ) : null}
                {!semanticStatus.available ? (
                  <p className="ue-image-search-setup-hint">
                    {t("imageSearchSemanticSetupHint", { target: setupDirHint })}
                  </p>
                ) : null}
              </div>
            ) : null}

            <label className="ue-image-search-broad"><input type="checkbox" checked={broad} onChange={(event) => setBroad(event.target.checked)} />{t("imageSearchBroader")}</label>
            <p className="ue-image-search-hint">{t("imageSearchPrivacy")}</p>
            <p className="ue-image-search-hint">{t("imageSearchLimits")}</p>
          </aside>
          <main>
            <div role="status" aria-live="polite" className="ue-image-search-status">
              {busy ? <><Loader2 className="ue-image-search-spin" size={16} />{progress}</> : result ? t("imageSearchCoverage", { loaded: result.indexed, total: result.total, count: result.matches.length }) : <><Search size={17} />{t("imageSearchReady")}</>}
            </div>
            {result?.semantic_fallback ? (
              <div className="ue-image-search-notice" role="status">
                {t("imageSearchSemanticFallback")}
              </div>
            ) : null}
            {mode === "semantic" && semanticStatus && !semanticStatus.available ? (
              <div className="ue-image-search-notice is-warning" role="status">
                <strong>{t("imageSearchSemanticUnavailable")}</strong>
                <span>{t("imageSearchSemanticSetupHint", { target: setupDirHint })}</span>
              </div>
            ) : null}
            {result?.failed ? <p className="ue-image-search-hint">{t("imageSearchFailedCount", { count: result.failed })}</p> : null}
            {result?.pending && !busy ? <p className="ue-image-search-hint">{t("imageSearchPartial")}</p> : null}
            {error ? <div role="alert" className="ue-inline-error">{error}<button type="button" className="ue-secondary-action" onClick={() => setAttempt((value) => value + 1)}>{t("imageSearchRetry")}</button></div> : null}
            {result && !busy && !result.matches.length && !(mode === "semantic" && semanticStatus && !semanticStatus.available) ? <p className="ue-image-search-empty">{t("imageSearchEmpty")}</p> : null}
            <div className="ue-image-search-results">
              {result?.matches.map((match) => {
                const reasonKey = match.match_reason ? REASON_KEYS[match.match_reason] : undefined;
                const hasDualScores = typeof match.visual_score === "number" && typeof match.semantic_score === "number";
                return <article key={match.image.relative_path} className="ue-image-search-result">
                  <button type="button" className="ue-image-search-thumb" onClick={() => { onOpenDetail(match.image, result.matches.map((item) => item.image)); }} aria-label={`${t("imageSearchView")} ${match.image.filename}`}>
                    <img src={match.image.thumb_url} alt={match.image.filename} loading="lazy" /></button>
                  <div className="ue-image-search-result-info">
                    <div className="ue-image-search-badges">
                      <span className={`ue-image-search-match ${match.match_type === "exact" ? "is-exact" : ""}`}>
                        {match.match_type === "exact" ? t("imageSearchExact") : t("imageSearchScore", { count: match.score })}
                      </span>
                      {reasonKey && match.match_type !== "exact" ? (
                        <span className="ue-image-search-reason-pill">{t(reasonKey)}</span>
                      ) : null}
                      {hasDualScores && match.match_type !== "exact" ? (
                        <span className="ue-image-search-subscores">
                          {t("imageSearchVisualSubScore", { count: match.visual_score! })} · {t("imageSearchSemanticSubScore", { count: match.semantic_score! })}
                        </span>
                      ) : null}
                    </div>
                    <strong title={match.image.filename}>{match.image.filename}</strong><code title={match.full_path}>{match.full_path}</code>
                    <div className="ue-image-search-actions"><button type="button" className="ue-secondary-action" onClick={() => onLocate(match.image)}><FolderSearch size={13} />{t("imageSearchLocate")}</button>
                      <button type="button" className="ue-secondary-action" onClick={() => void copy(match.full_path)}><ClipboardCopy size={13} />{t("imageSearchCopyPath")}</button></div>
                  </div>
                </article>;
              })}
            </div>
          </main>
        </div>
      </section>
    </div>
  </FloatingLayerPortal>;
};
