import "../../styles/metadata.css";
import { DisclosureMenu } from "../shared/DisclosureMenu";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeftRight,
  BookOpen,
  Boxes,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Columns2,
  Copy,
  Cpu,
  Expand,
  ExternalLink,
  FileJson,
  Film,
  ImageOff,
  Layers,
  Palette,
  PencilLine,
  Pin,
  RotateCcw,
  Save,
  Search,
  Send,
  Shrink,
  Sliders,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

import { useI18n } from "../../i18n/I18nProvider";
import { galleryApi } from "../../services/galleryApi";
import { useConfirm } from "../shared/ConfirmDialog";
import { useToast } from "../shared/ToastViewport";
import type { DetailNavigationState, ImageMetadata, ImageRecord, VariantGroup } from "../../types/universal-gallery";
import { formatFileSize, formatLongDateTime } from "../../utils/formatters";
import { isEditableTarget } from "../../utils/interaction";
import { isDecodedImageCached, loadDecodedImage, preferredScrollBehavior } from "../../utils/imageLoading";
import { getPositivePromptText } from "../../utils/metadata";
import "../../styles/detail.css";

const isCachedFullImage = (src: string) => isDecodedImageCached(src);

const copyTextWithFallback = async (value: string) => {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall back to execCommand when clipboard API is blocked in non-HTTPS / embedded views.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "true");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  if (!ok) {
    throw new Error("Clipboard copy failed");
  }
};

interface ImageDetailModalProps {
  image: ImageRecord;
  onClose: () => void;
  onSaveState: (relativePath: string, updates: Record<string, unknown>) => Promise<void>;
  onRenameFile: (relativePath: string, newFilename: string) => Promise<void>;
  onDeleteFile: (relativePath: string) => Promise<void>;
  onOpenWorkflow: (image: ImageRecord) => Promise<void>;
  onApplyLoraStack: (image: ImageRecord) => Promise<void>;
  navigation: DetailNavigationState | null;
  onNavigate: (index: number) => void;
  onRegisterLeave?: (guard: (() => Promise<boolean>) | null) => void;
}

interface PanPosition {
  x: number;
  y: number;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

interface DetailDraft {
  title: string;
  category: string;
  notes: string;
  pinned: boolean;
  filename: string;
}

type DetailDraftField = keyof DetailDraft;

interface DetailEditor {
  imagePath: string;
  draft: DetailDraft;
  saved: DetailDraft;
  touched: Partial<Record<DetailDraftField, boolean>>;
}

const draftFromImage = (image: ImageRecord): DetailDraft => ({
  title: image.title || "",
  category: image.category || "",
  notes: image.notes || "",
  pinned: image.pinned || image.favorite || false,
  filename: image.filename || "",
});

const editorForImage = (image: ImageRecord): DetailEditor => {
  const draft = draftFromImage(image);
  return { imagePath: image.relative_path, draft, saved: draft, touched: {} };
};

interface LightboxVisual {
  key: string;
  src: string;
  bg: string;
  alt: string;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 5;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const clampPan = (value: number, scale: number, viewportSize: number) => {
  if (scale <= MIN_ZOOM) {
    return 0;
  }

  const limit = ((scale - 1) * viewportSize) / 2 + 48;
  return clamp(value, -limit, limit);
};

const makeLightboxVisual = (image: ImageRecord): LightboxVisual => ({
  key: image.relative_path,
  src: image.original_url || image.url,
  bg: image.thumb_url || image.original_url || image.url,
  alt: image.title || image.filename,
});


export const ImageDetailModal = ({
  image,
  onClose,
  onSaveState,
  onRenameFile,
  onDeleteFile,
  onOpenWorkflow,
  onApplyLoraStack,
  navigation,
  onNavigate,
  onRegisterLeave,
}: ImageDetailModalProps) => {
  const { t, locale } = useI18n();
  const { confirm, choose } = useConfirm();
  const { pushToast } = useToast();
  const [metadata, setMetadata] = useState<ImageMetadata | null>(null);
  const [relatedVariantGroups, setRelatedVariantGroups] = useState<VariantGroup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editor, setEditor] = useState<DetailEditor>(() => editorForImage(image));
  const { title: draftTitle, category: draftCategory, notes: draftNotes, pinned: draftPinned, filename: draftFilename } = editor.draft;
  const savedStateSnapshot = editor.saved;
  const [isExpandedView, setIsExpandedView] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [isSavingState, setIsSavingState] = useState(false);
  const [isRenamingFile, setIsRenamingFile] = useState(false);
  const [isLeaving, setIsLeaving] = useState(false);
  const [stateSaveError, setStateSaveError] = useState<string | null>(null);
  const [fileActionError, setFileActionError] = useState<string | null>(null);
  const leavingRef = useRef(false);
  const workspaceLeaveRef = useRef<() => Promise<boolean>>(async () => false);
  const isEditorBusy = isLeaving || isSavingState || isRenamingFile;
  const setDraftField = <K extends DetailDraftField>(field: K, value: DetailDraft[K]) => {
    // A late edit while "save and continue" is in flight must not be silently lost.
    if (leavingRef.current || isEditorBusy) return;
    setEditor((current) => ({
      ...current,
      draft: { ...current.draft, [field]: value },
      touched: { ...current.touched, [field]: true },
    }));
  };
  const [zoomScale, setZoomScale] = useState(MIN_ZOOM);
  const [pan, setPan] = useState<PanPosition>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const mediaRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<DragState | null>(null);
  const previousOverflowRef = useRef<string>("");
  const [activeVisual, setActiveVisual] = useState<LightboxVisual>(() => {
    const full = makeLightboxVisual(image);
    return isCachedFullImage(full.src)
      ? full
      : { ...full, src: image.thumb_url || image.original_url || image.url };
  });
  const [visualLoading, setVisualLoading] = useState(() => !isCachedFullImage(image.original_url || image.url));
  const [showLoadingPill, setShowLoadingPill] = useState(false);
  const [zoomAnimating, setZoomAnimating] = useState(false);
  useEffect(() => {
    if (!zoomAnimating) return;
    const timer = window.setTimeout(() => setZoomAnimating(false), 180);
    return () => window.clearTimeout(timer);
  }, [zoomAnimating]);
  const lightboxRef = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const [showFilmstrip, setShowFilmstrip] = useState(true);
  const [compareMode, setCompareMode] = useState(false);
  const [compareImagePath, setCompareImagePath] = useState<string | null>(null);
  const [showComparePicker, setShowComparePicker] = useState(false);
  const [compareSearch, setCompareSearch] = useState("");
  const [compareVisual, setCompareVisual] = useState<LightboxVisual | null>(null);
  const [imageLoadFailed, setImageLoadFailed] = useState(false);
  const [detailRetryKey, setDetailRetryKey] = useState(0);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const activeThumbRef = useRef<HTMLButtonElement | null>(null);
  const [trackedImagePath, setTrackedImagePath] = useState(image.relative_path);

  // Keep the lightbox portal mounted across prev/next navigation so the backdrop
  // never flashes. Synchronize per-image draft, viewport, and cached frame inline.
  if (trackedImagePath !== image.relative_path) {
    setTrackedImagePath(image.relative_path);
    setEditor(editorForImage(image));
    setZoomScale(MIN_ZOOM);
    setPan({ x: 0, y: 0 });
    setIsExpandedView(false);
    setIsDragging(false);
    setStateSaveError(null);
    setFileActionError(null);
    setCopiedField(null);
    setDetailRetryKey(0);
    setImageLoadFailed(false);
    setShowLoadingPill(false);
    const nextVisual = makeLightboxVisual(image);
    if (isCachedFullImage(nextVisual.src)) {
      setActiveVisual(nextVisual);
      setVisualLoading(false);
    } else {
      setVisualLoading(true);
    }
  }

  useEffect(() => {
    if (!visualLoading) {
      setShowLoadingPill(false);
      return;
    }
    const timer = window.setTimeout(() => setShowLoadingPill(true), 220);
    return () => window.clearTimeout(timer);
  }, [visualLoading, image.relative_path]);

  useEffect(() => {
    const controller = new AbortController();
    const desired = { key: image.relative_path, src: image.original_url || image.url, bg: image.thumb_url || image.url, alt: image.title || image.filename };
    if (detailRetryKey) desired.src += `${desired.src.includes("?") ? "&" : "?"}_retry=${detailRetryKey}`;
    if (!detailRetryKey && isCachedFullImage(desired.src)) {
      setActiveVisual(desired);
      setImageLoadFailed(false);
      setVisualLoading(false);
      return () => controller.abort();
    }
    setVisualLoading(true);
    setImageLoadFailed(false);
    void loadDecodedImage(desired.src, controller.signal).then(loaded => {
      if (controller.signal.aborted) return;
      if (loaded) setActiveVisual(desired);
      setImageLoadFailed(!loaded);
      setVisualLoading(false);
    });
    return () => controller.abort();
  }, [image.relative_path, image.original_url, image.url, image.thumb_url, image.title, image.filename, detailRetryKey]);

  useEffect(() => {
    if (showFilmstrip && activeThumbRef.current) {
      activeThumbRef.current.scrollIntoView({
        behavior: preferredScrollBehavior(),
        block: "nearest",
        inline: "center",
      });
    }
  }, [navigation?.currentIndex, showFilmstrip]);

  useEffect(() => {
    const controller = new AbortController();
    const items = navigation?.items ?? [];
    const index = navigation?.currentIndex ?? -1;
    // Preload immediate neighbors first (+1/-1), then ±2 so rapid stepping stays instant.
    const neighbors = [items[index + 1], items[index - 1], items[index + 2], items[index - 2]]
      .filter((item): item is ImageRecord => Boolean(item));
    neighbors.forEach(item => {
      const targetSrc = makeLightboxVisual(item).src;
      if (!isCachedFullImage(targetSrc)) {
        void loadDecodedImage(targetSrc, controller.signal);
      }
    });
    return () => controller.abort();
  }, [navigation]);

  const compareItems = navigation?.items ?? [];
  const canCompare = compareItems.length > 1;
  const compareImage = compareMode
    ? compareItems.find((item) => item.relative_path === compareImagePath) ??
      compareItems[(navigation?.currentIndex ?? 0) + 1] ??
      compareItems[(navigation?.currentIndex ?? 0) - 1] ??
      null
    : null;

  useEffect(() => {
    if (!compareMode || !compareImage) {
      return;
    }
    const controller = new AbortController();
    const desired = makeLightboxVisual(compareImage);
    if (isCachedFullImage(desired.src)) {
      setCompareVisual(desired);
      return () => controller.abort();
    }
    setCompareVisual((previous) => previous ?? { ...desired, src: desired.bg });
    void loadDecodedImage(desired.src, controller.signal).then((loaded) => {
      if (controller.signal.aborted) return;
      if (loaded) setCompareVisual(desired);
    });
    return () => controller.abort();
  }, [compareMode, compareImage]);

  const filteredCompareItems = compareItems.filter((item) => {
    const query = compareSearch.trim().toLowerCase();
    if (!query) return true;
    return (
      item.filename.toLowerCase().includes(query) ||
      (item.title || "").toLowerCase().includes(query) ||
      item.relative_path.toLowerCase().includes(query)
    );
  });

  const handleToggleCompareMode = () => {
    if (!canCompare) return;
    if (compareMode) {
      setCompareMode(false);
      setShowComparePicker(false);
      return;
    }
    const items = navigation?.items ?? [];
    const idx = navigation?.currentIndex ?? 0;
    const defaultTarget = items[idx + 1] ?? items[idx - 1] ?? null;
    if (defaultTarget && (!compareImagePath || compareImagePath === image.relative_path)) {
      setCompareImagePath(defaultTarget.relative_path);
    }
    setCompareSearch("");
    setCompareMode(true);
  };

  const handleSwapCompareImages = () => {
    if (!compareMode || !compareImage || !navigation) return;
    const targetIndex = navigation.items.findIndex((item) => item.relative_path === compareImage.relative_path);
    if (targetIndex < 0 || targetIndex === currentIndex) return;
    const previousLeftPath = image.relative_path;
    void requestLeave(() => {
      setCompareImagePath(previousLeftPath);
      onNavigate(targetIndex);
    });
  };

  useEffect(() => {
    let cancelled = false;

    const loadMetadata = async () => {
      setIsLoading(true);
      setError(null);
      setMetadata(null);
      try {
        const response = await galleryApi.getImageMetadata(image.relative_path);
        if (cancelled) {
          return;
        }

        setMetadata(response);
        const saved: DetailDraft = {
          title: response.state.title ?? image.title ?? "",
          category: response.state.category ?? image.category ?? "",
          notes: response.state.notes ?? image.notes ?? "",
          pinned: response.state.pinned ?? response.state.favorite ?? image.pinned ?? image.favorite ?? false,
          filename: response.filename || image.filename || "",
        };
        setEditor((current) => current.imagePath !== image.relative_path ? current : ({
          ...current,
          saved,
          // The metadata request may finish after the user has started typing.
          draft: {
            title: current.touched.title ? current.draft.title : saved.title,
            category: current.touched.category ? current.draft.category : saved.category,
            notes: current.touched.notes ? current.draft.notes : saved.notes,
            pinned: current.touched.pinned ? current.draft.pinned : saved.pinned,
            filename: current.touched.filename ? current.draft.filename : saved.filename,
          },
        }));
      } catch (fetchError) {
        if (!cancelled) {
          setError(fetchError instanceof Error ? fetchError.message : t("modalLoading"));
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void loadMetadata();

    return () => {
      cancelled = true;
    };
  }, [image, t]);

  useEffect(() => {
    if (!showInspector) {
      setRelatedVariantGroups([]);
      return;
    }
    let cancelled = false;
    galleryApi
      .listVariantGroups({ subfolder: image.subfolder, limit: 80 })
      .then((response) => {
        if (cancelled) {
          return;
        }
        const related = response.groups.filter((group) =>
          group.images_preview.some((preview) => preview.relative_path === image.relative_path),
        );
        setRelatedVariantGroups(related.slice(0, 4));
      })
      .catch(() => {
        if (!cancelled) {
          setRelatedVariantGroups([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [image.relative_path, image.subfolder, showInspector]);

  useEffect(() => {
    previousOverflowRef.current = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.body.style.overflow = previousOverflowRef.current;
    };
  }, []);

  useEffect(() => {
    // Render outside #root, so the gallery can be truly inert while the
    // detail (and any confirmation portal stacked above it) remains usable.
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const appRoot = document.getElementById("root");
    const wasInert = appRoot?.inert ?? false;
    if (appRoot) appRoot.inert = true;
    const dialog = lightboxRef.current;
    dialog?.querySelector<HTMLButtonElement>(".ue-lightbox-close")?.focus({ preventScroll: true });
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ) ?? []).filter((element) => !element.closest("[inert], [hidden], [aria-hidden='true']"));
    const hasStackedDialog = () => Boolean(document.querySelector(".ue-confirm-backdrop, .ue-onboarding-layer"));
    const onTab = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || hasStackedDialog()) return;
      const items = focusable();
      if (!items.length) { event.preventDefault(); dialog?.focus({ preventScroll: true }); return; }
      const first = items[0], last = items[items.length - 1];
      if (!dialog?.contains(document.activeElement) || document.activeElement === dialog) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    };
    const onFocus = (event: FocusEvent) => {
      if (!hasStackedDialog() && !dialog?.contains(event.target as Node)) {
        dialog?.querySelector<HTMLButtonElement>(".ue-lightbox-close")?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("keydown", onTab, true);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("keydown", onTab, true);
      document.removeEventListener("focusin", onFocus);
      if (appRoot) appRoot.inert = wasInert;
      if (previous?.isConnected && !previous.closest("[inert]")) previous.focus({ preventScroll: true });
    };
  }, []);

  const metadataKeys = metadata?.metadata ? Object.keys(metadata.metadata) : [];
  const canOpenWorkflow = Boolean(
    metadata?.workflow ||
      (metadata?.metadata && typeof metadata.metadata === "object" && "prompt" in metadata.metadata),
  );

  const currentIndex = navigation?.currentIndex ?? 0;
  const totalItems = navigation?.items.length ?? 1;
  const isZoomed = zoomScale > MIN_ZOOM + 0.01;
  const zoomPercentage = Math.round(zoomScale * 100);
  const pinLabel = draftPinned ? t("galleryUnpin") : t("galleryPin");
  const getTooltipProps = (label: string) => ({
    title: label,
    "data-tooltip": label,
  });

  const detailStats = [formatFileSize(image.size), formatLongDateTime(image.created_at, locale)];
  const isStateDirty =
    draftTitle !== savedStateSnapshot.title ||
    draftCategory !== savedStateSnapshot.category ||
    draftNotes !== savedStateSnapshot.notes ||
    draftPinned !== savedStateSnapshot.pinned;
  const isFilenameDirty = draftFilename !== savedStateSnapshot.filename;
  const hasUnsavedEdits = isStateDirty || isFilenameDirty;

  const resetViewport = () => {
    dragStateRef.current = null;
    setPan({ x: 0, y: 0 });
    setZoomScale(MIN_ZOOM);
    setIsExpandedView(false);
    setIsDragging(false);
  };

  const updateZoom = (nextScale: number, clientX?: number, clientY?: number) => {
    const media = mediaRef.current;
    const boundedScale = clamp(nextScale, MIN_ZOOM, MAX_ZOOM);

    if (!media || clientX === undefined || clientY === undefined || zoomScale === MIN_ZOOM && boundedScale === MIN_ZOOM) {
      if (boundedScale === MIN_ZOOM) {
        resetViewport();
        return;
      }

      setZoomScale(boundedScale);
      setPan({ x: 0, y: 0 });
      setIsExpandedView(boundedScale > MIN_ZOOM);
      return;
    }

    const rect = media.getBoundingClientRect();
    const pointerX = clientX - rect.left - rect.width / 2;
    const pointerY = clientY - rect.top - rect.height / 2;
    const factor = boundedScale / zoomScale;

    setPan((current) => ({
      x:
        boundedScale === MIN_ZOOM
          ? 0
          : clampPan(current.x + (pointerX - current.x) * (1 - factor), boundedScale, rect.width),
      y:
        boundedScale === MIN_ZOOM
          ? 0
          : clampPan(current.y + (pointerY - current.y) * (1 - factor), boundedScale, rect.height),
    }));
    setZoomScale(boundedScale);
    setIsExpandedView(boundedScale > MIN_ZOOM);
    if (boundedScale === MIN_ZOOM) {
      setIsDragging(false);
    }
  };

  const handleWheelZoom = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (visualLoading) return;
    setZoomAnimating(false);

    const multiplier = event.deltaY < 0 ? 1.16 : 0.86;
    const nextScale = Number((zoomScale * multiplier).toFixed(3));
    updateZoom(nextScale, event.clientX, event.clientY);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !isZoomed) {
      return;
    }

    event.preventDefault();
    setZoomAnimating(false);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current;
    const media = mediaRef.current;
    if (!dragState || !media || dragState.pointerId !== event.pointerId) {
      return;
    }

    const rect = media.getBoundingClientRect();
    setPan({
      x: clampPan(dragState.originX + event.clientX - dragState.startX, zoomScale, rect.width),
      y: clampPan(dragState.originY + event.clientY - dragState.startY, zoomScale, rect.height),
    });
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current;
    if (!dragState || dragState.pointerId !== event.pointerId) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    dragStateRef.current = null;
    setIsDragging(false);
  };

  const handleDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!(target instanceof HTMLImageElement)) {
      void handleRequestClose();
      return;
    }

    event.stopPropagation();
    if (visualLoading) return;
    setZoomAnimating(true);
    if (isZoomed) {
      resetViewport();
      return;
    }

    updateZoom(2, event.clientX, event.clientY);
  };

  const handleBackgroundDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target || isEditableTarget(target) || target.closest("button, a, .ue-lightbox-inspector, .ue-lightbox-toolbar, .ue-lightbox-topbar, .ue-lightbox-compare-picker, .ue-lightbox-compare-header")) {
      return;
    }
    if (target instanceof HTMLImageElement) {
      return;
    }
    void handleRequestClose();
  };

  const saveState = async (): Promise<boolean> => {
    if (!isStateDirty) return true;
    if (isLoading) {
      setStateSaveError(t("modalWaitForMetadata"));
      return false;
    }
    const updates = { title: draftTitle, category: draftCategory, notes: draftNotes, pinned: draftPinned };
    setIsSavingState(true);
    setStateSaveError(null);
    try {
      await onSaveState(image.relative_path, updates);
      setEditor((current) => current.imagePath !== image.relative_path ? current : ({
        ...current,
        saved: { ...current.saved, ...updates },
      }));
      pushToast(t("modalSaveState"), "success");
      return true;
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : t("imageStateSaveError");
      setStateSaveError(message);
      pushToast(message, "error");
      return false;
    } finally {
      setIsSavingState(false);
    }
  };

  const renameFile = async (): Promise<boolean> => {
    if (!isFilenameDirty) return true;
    if (!draftFilename.trim()) {
      setFileActionError(t("modalFilenameRequired"));
      return false;
    }
    setIsRenamingFile(true);
    setFileActionError(null);
    try {
      await onRenameFile(image.relative_path, draftFilename);
      return true;
    } catch (renameError) {
      setFileActionError(renameError instanceof Error ? renameError.message : t("imageRenameError"));
      return false;
    } finally {
      setIsRenamingFile(false);
    }
  };

  const handleSave = async () => {
    if (!isStateDirty || isSavingState || isLoading) return;
    const approved = await confirm({
      title: t("modalSaveState"),
      message: t("imageStateSaveConfirm", { name: image.filename }),
      tone: "warning",
      confirmLabel: t("librarySave"),
      cancelLabel: t("libraryCancel"),
    });
    if (approved) await saveState();
  };

  const handleRename = async () => {
    if (isSavingState || isRenamingFile || leavingRef.current) return;
    if (!isFilenameDirty) {
      setShowInspector(true);
      return;
    }
    const approved = await confirm({
      title: t("modalRenameFile"),
      message: t(isStateDirty ? "imageRenameWithStateConfirm" : "imageRenameConfirm", { name: image.filename, target: draftFilename }),
      tone: "warning",
      confirmLabel: t("folderRename"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved || (isStateDirty && !await saveState())) return;
    await renameFile();
  };

  const handleDelete = async () => {
    if (isSavingState || isRenamingFile || leavingRef.current) return;
    const approved = await confirm({
      title: t("modalDeleteFile"),
      message: t("imageDeleteConfirm", { name: image.filename }),
      tone: "warning",
      confirmLabel: t("commonDelete"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) return;
    setFileActionError(null);
    try {
      await onDeleteFile(image.relative_path);
      onClose();
    } catch (deleteError) {
      setFileActionError(deleteError instanceof Error ? deleteError.message : t("imageDeleteError"));
    }
  };

  const copyText = async (value: string, successMessage: string, fieldKey?: string) => {
    if (!value || !value.trim()) {
      pushToast(t("metadataNoPositivePrompt"), "info");
      return;
    }

    try {
      await copyTextWithFallback(value);
      if (fieldKey) {
        setCopiedField(fieldKey);
        setTimeout(() => setCopiedField((current) => (current === fieldKey ? null : current)), 1500);
      }
      pushToast(successMessage, "success");
    } catch (copyError) {
      pushToast(copyError instanceof Error ? copyError.message : t("contextCopyError"), "error");
    }
  };

  const handleCopyPositivePrompt = async () => {
    const prompt = getPositivePromptText(metadata);
    await copyText(prompt, t("metadataCopyPositiveSuccess"), "positive");
  };

  const handleCopyNegativePrompt = async () => {
    const neg = metadata?.recipe?.negative_prompt || metadata?.summary?.negative_prompt || "";
    await copyText(neg, t("recipeCopiedSuccess"), "negative");
  };

  const handleCopySeed = async (seedVal: number | string) => {
    await copyText(String(seedVal), t("recipeCopiedSuccess"), "seed");
  };

  const handleCopyFullRecipe = async () => {
    if (!metadata) return;
    const recipe = metadata.recipe;
    const positive = getPositivePromptText(metadata);
    const negative = recipe?.negative_prompt || metadata.summary?.negative_prompt || "";
    const parts: string[] = [];
    if (positive) parts.push(positive);
    if (negative) parts.push(`Negative prompt: ${negative}`);
    const params: string[] = [];
    if (recipe?.steps) params.push(`Steps: ${recipe.steps}`);
    if (recipe?.sampler) params.push(`Sampler: ${recipe.sampler}${recipe.scheduler ? ` ${recipe.scheduler}` : ""}`);
    if (recipe?.cfg) params.push(`CFG scale: ${recipe.cfg}`);
    if (recipe?.seed !== null && recipe?.seed !== undefined) params.push(`Seed: ${recipe.seed}`);
    if (recipe?.width && recipe?.height) params.push(`Size: ${recipe.width}x${recipe.height}`);
    if (recipe?.checkpoint) params.push(`Model: ${recipe.checkpoint}`);
    if (recipe?.denoise !== null && recipe?.denoise !== undefined) params.push(`Denoise: ${recipe.denoise}`);
    if (recipe?.loras?.length) {
      const lorasStr = recipe.loras.map((l) => `<lora:${l.name}:${l.strength_model}>`).join(" ");
      params.push(`Lora: ${lorasStr}`);
    }
    if (params.length) parts.push(params.join(", "));
    await copyText(parts.join("\n\n"), t("recipeCopiedSuccess"), "full");
  };

  const requestLeave = async (leave: () => void | Promise<void>): Promise<boolean> => {
    if (leavingRef.current || closing.current || isSavingState || isRenamingFile) return false;
    leavingRef.current = true;
    setIsLeaving(true);
    try {
      if (hasUnsavedEdits) {
        const choice = await choose({
          title: t("modalUnsavedStateTitle"),
          message: t(isLoading ? "modalUnsavedLoadingText" : isFilenameDirty ? "modalUnsavedFilenameText" : "modalUnsavedStateText", { target: draftFilename }),
          tone: "warning",
          confirmLabel: t("modalSaveAndContinue"),
          alternativeLabel: t("modalDiscardChanges"),
          cancelLabel: t("libraryCancel"),
          confirmDisabled: isLoading,
        });
        if (choice === "cancel") return false;
        if (choice === "confirm" && (!await saveState() || !await renameFile())) return false;
      }
      await leave();
      return true;
    } finally {
      leavingRef.current = false;
      setIsLeaving(false);
    }
  };

  // A workspace change can originate outside this modal (for example via keyboard focus).
  // Register the same leave guard rather than letting App discard an in-progress draft.
  useEffect(() => {
    workspaceLeaveRef.current = () => requestLeave(() => {});
  });
  useEffect(() => {
    if (!onRegisterLeave) return;
    const guard = () => workspaceLeaveRef.current();
    onRegisterLeave(guard);
    return () => onRegisterLeave(null);
  }, [onRegisterLeave]);

  const handleRequestClose = () => requestLeave(async () => {
    closing.current = true;
    const element = lightboxRef.current;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (element?.animate && !reduced) {
      await element.animate([{opacity:1}, {opacity:0}], {duration:100, easing:"ease-out", fill:"forwards"}).finished.catch(() => undefined);
    }
    onClose();
  });

  const handleRequestNavigate = (index: number) => {
    if (!navigation?.items[index] || index === currentIndex) return;
    void requestLeave(() => onNavigate(index));
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void (isFilenameDirty && !isStateDirty ? handleRename() : handleSave());
      }

      if (event.key === "Escape") {
        event.preventDefault();
        if (showComparePicker) {
          setShowComparePicker(false);
          return;
        }
        void handleRequestClose();
      }

      if (!isEditableTarget(event.target) && event.key === "ArrowLeft" && navigation && currentIndex > 0) {
        event.preventDefault();
        handleRequestNavigate(currentIndex - 1);
      }

      if (!isEditableTarget(event.target) && event.key === "ArrowRight" && navigation && currentIndex < totalItems - 1) {
        event.preventDefault();
        handleRequestNavigate(currentIndex + 1);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  return createPortal(
    <div ref={lightboxRef} role="dialog" aria-modal="true" aria-label={image.title || image.filename} tabIndex={-1} className="ue-modal-backdrop ue-modal-backdrop--lightbox" onClick={() => void handleRequestClose()}>
      <div
        className="ue-lightbox-shell"
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={handleBackgroundDoubleClick}
      >
        <div className="ue-lightbox-backdrop-stack">
          <div className="ue-lightbox-backdrop" style={{ backgroundImage: `url(${activeVisual.bg})` }} />
        </div>

        {!compareMode ? (
          <div className="ue-lightbox-topbar" aria-live="polite">
            <div className="ue-lightbox-filename-pill" title={image.relative_path}>
              <span className="ue-lightbox-filename-text">{image.filename}</span>
              {image.width && image.height ? (
                <span className="ue-lightbox-filename-meta">{`${image.width} × ${image.height}`}</span>
              ) : null}
              <span className="ue-lightbox-filename-meta">{formatFileSize(image.size)}</span>
            </div>
          </div>
        ) : null}

        <button
          className="ue-lightbox-close"
          onClick={() => void handleRequestClose()}
          aria-label={t("modalClose")}
          {...getTooltipProps(t("modalClose"))}
        >
          <X size={20} />
        </button>

        <button
          className="ue-lightbox-side-nav ue-lightbox-side-nav--prev"
          disabled={!navigation || currentIndex <= 0}
          onClick={() => handleRequestNavigate(Math.max(0, currentIndex - 1))}
          aria-label={t("galleryPrevious")}
          {...getTooltipProps(t("galleryPrevious"))}
        >
          <ChevronLeft size={28} />
        </button>

        <button
          className="ue-lightbox-side-nav ue-lightbox-side-nav--next"
          disabled={!navigation || currentIndex >= totalItems - 1}
          onClick={() => handleRequestNavigate(Math.min(totalItems - 1, currentIndex + 1))}
          aria-label={t("galleryNext")}
          {...getTooltipProps(t("galleryNext"))}
        >
          <ChevronRight size={28} />
        </button>

        <div className={`ue-lightbox-stage ${showInspector ? "has-inspector" : ""} ${compareMode ? "is-comparing" : ""}`}>
          <div
            ref={mediaRef}
            aria-busy={visualLoading}
            className={`ue-lightbox-media ${compareMode ? "is-comparing" : ""} ${zoomAnimating ? "is-zoom-transition" : ""} ${isExpandedView ? "is-expanded" : "is-fit"} ${isZoomed ? "is-zoomed" : ""} ${isDragging ? "is-dragging" : ""}`}
            onWheel={handleWheelZoom}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
            onDoubleClick={handleDoubleClick}
          >
            {showLoadingPill ? <div className="ue-lightbox-loading" role="status">{t("imageLoading")}</div> : null}
            <div className="ue-lightbox-gesture-hint">{t("modalGestureHint")}</div>
            {imageLoadFailed ? (
              <div className="ue-lightbox-fallback-card">
                <div className="ue-lightbox-fallback-icon">
                  <ImageOff size={44} />
                </div>
                <h3>{image.filename}</h3>
                <p className="ue-lightbox-fallback-path">{image.relative_path}</p>
                <div className="ue-lightbox-fallback-actions">
                  <button
                    type="button"
                    className="ue-lightbox-retry-btn"
                    onClick={() => {
                      setImageLoadFailed(false);
                      setDetailRetryKey((prev) => prev + 1);
                    }}
                  >
                    <RotateCcw size={14} />
                    <span>{t("imageRetryFull")}</span>
                  </button>
                  <a
                    href={image.original_url || image.url}
                    target="_blank"
                    rel="noreferrer"
                    className="ue-lightbox-link-btn"
                  >
                    <ExternalLink size={14} />
                    <span>{t("imageOpenTab")}</span>
                  </a>
                </div>
              </div>
            ) : compareMode ? (
              <div className="ue-lightbox-compare-grid">
                <div className="ue-lightbox-compare-pane">
                  <div className="ue-lightbox-compare-header">
                    <span className="ue-lightbox-compare-badge">{t("detailCompareLeftBadge")}</span>
                    <span className="ue-lightbox-compare-name" title={image.relative_path}>{image.filename}</span>
                    {image.width && image.height ? (
                      <span className="ue-lightbox-compare-dim">{`${image.width}×${image.height}`}</span>
                    ) : null}
                  </div>
                  <div className="ue-lightbox-compare-viewport">
                    <img
                      className="ue-lightbox-image ue-lightbox-image--active"
                      src={activeVisual.src}
                      alt={activeVisual.alt}
                      decoding="sync"
                      draggable={false}
                      onError={() => { if (!visualLoading) setImageLoadFailed(true); }}
                      style={{
                        "--ue-pan-x": `${pan.x}px`,
                        "--ue-pan-y": `${pan.y}px`,
                        "--ue-zoom": zoomScale,
                      } as CSSProperties}
                    />
                  </div>
                </div>

                <div className="ue-lightbox-compare-pane">
                  <div className="ue-lightbox-compare-header">
                    <span className="ue-lightbox-compare-badge ue-lightbox-compare-badge--right">{t("detailCompareRightBadge")}</span>
                    <span className="ue-lightbox-compare-name" title={compareImage?.relative_path || ""}>
                      {compareImage?.filename || t("detailComparePick")}
                    </span>
                    {compareImage?.width && compareImage?.height ? (
                      <span className="ue-lightbox-compare-dim">{`${compareImage.width}×${compareImage.height}`}</span>
                    ) : null}
                    <div className="ue-lightbox-compare-pane-actions">
                      <button
                        type="button"
                        className="ue-lightbox-compare-chip-btn"
                        onClick={() => setShowComparePicker((open) => !open)}
                      >
                        <Search size={12} />
                        <span>{t("detailComparePick")}</span>
                      </button>
                      <button
                        type="button"
                        className="ue-lightbox-compare-icon-btn"
                        onClick={handleSwapCompareImages}
                        disabled={!compareImage || compareImage.relative_path === image.relative_path}
                        aria-label={t("detailCompareSwap")}
                        title={t("detailCompareSwap")}
                      >
                        <ArrowLeftRight size={13} />
                      </button>
                      <button
                        type="button"
                        className="ue-lightbox-compare-icon-btn"
                        onClick={() => { setCompareMode(false); setShowComparePicker(false); }}
                        aria-label={t("detailCompareExit")}
                        title={t("detailCompareExit")}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="ue-lightbox-compare-viewport">
                    {compareImage && compareVisual ? (
                      <img
                        className="ue-lightbox-image ue-lightbox-image--active"
                        src={compareVisual.src}
                        alt={compareVisual.alt}
                        decoding="sync"
                        draggable={false}
                        style={{
                          "--ue-pan-x": `${pan.x}px`,
                          "--ue-pan-y": `${pan.y}px`,
                          "--ue-zoom": zoomScale,
                        } as CSSProperties}
                      />
                    ) : (
                      <button
                        type="button"
                        className="ue-lightbox-compare-empty-btn"
                        onClick={() => setShowComparePicker(true)}
                      >
                        {t("detailCompareSelectPrompt")}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <img
                className="ue-lightbox-image ue-lightbox-image--active"
                src={activeVisual.src}
                alt={activeVisual.alt}
                decoding="sync"
                draggable={false}
                onError={() => { if (!visualLoading) setImageLoadFailed(true); }}
                style={{
                  "--ue-pan-x": `${pan.x}px`,
                  "--ue-pan-y": `${pan.y}px`,
                  "--ue-zoom": zoomScale,
                } as CSSProperties}
              />
            )}
            {compareMode && showComparePicker ? (
              <div
                className="ue-lightbox-compare-picker"
                role="dialog"
                aria-label={t("detailComparePick")}
                onClick={(event) => event.stopPropagation()}
                onWheel={(event) => event.stopPropagation()}
              >
                <div className="ue-lightbox-compare-picker-head">
                  <label className="ue-lightbox-compare-search">
                    <Search size={14} />
                    <input
                      type="search"
                      value={compareSearch}
                      onChange={(event) => setCompareSearch(event.target.value)}
                      placeholder={t("detailCompareSearchPlaceholder")}
                      autoFocus
                    />
                  </label>
                  <button
                    type="button"
                    className="ue-lightbox-compare-icon-btn"
                    onClick={() => setShowComparePicker(false)}
                    aria-label={t("modalClose")}
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="ue-lightbox-compare-picker-grid">
                  {filteredCompareItems.length ? filteredCompareItems.map((candidate) => {
                    const isLeft = candidate.relative_path === image.relative_path;
                    const isRight = candidate.relative_path === compareImage?.relative_path;
                    return (
                      <button
                        key={candidate.relative_path}
                        type="button"
                        className={`ue-lightbox-compare-option ${isRight ? "is-selected" : ""} ${isLeft ? "is-left" : ""}`}
                        onClick={() => {
                          setCompareImagePath(candidate.relative_path);
                          setShowComparePicker(false);
                        }}
                        title={candidate.filename}
                      >
                        <div className="ue-lightbox-compare-option-thumb">
                          <img src={candidate.thumb_url || candidate.url} alt={candidate.filename} loading="lazy" />
                          {isLeft ? <span className="ue-lightbox-compare-option-tag">{t("detailCompareLeftBadge")}</span> : null}
                          {isRight ? <span className="ue-lightbox-compare-option-tag is-right">{t("detailCompareRightBadge")}</span> : null}
                        </div>
                        <span className="ue-lightbox-compare-option-name">{candidate.filename}</span>
                      </button>
                    );
                  }) : (
                    <p className="ue-lightbox-compare-picker-empty">{t("detailCompareEmpty")}</p>
                  )}
                </div>
              </div>
            ) : null}
          </div>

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
                    onChange={(event) => setDraftField("title", event.target.value)}
                    placeholder={t("galleryTitlePlaceholder")}
                  />
                </label>
                <label>
                  <span>{t("modalFilenameField")}</span>
                  <input value={draftFilename} disabled={isEditorBusy} onChange={(event) => { setDraftField("filename", event.target.value); setFileActionError(null); }} />
                </label>
                <label>
                  <span>{t("modalCategory")}</span>
                  <input
                    value={draftCategory}
                    disabled={isEditorBusy}
                    onChange={(event) => setDraftField("category", event.target.value)}
                    placeholder={t("galleryCategoryPlaceholder")}
                  />
                </label>
                <label>
                  <span>{t("modalNotesField")}</span>
                  <textarea
                    value={draftNotes}
                    disabled={isEditorBusy}
                    onChange={(event) => setDraftField("notes", event.target.value)}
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
                  onClick={() => void handleSave()}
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
                {/* Positive Prompt Card */}
                {getPositivePromptText(metadata) ? (
                  <div className="ue-recipe-card ue-recipe-card--positive">
                    <div className="ue-recipe-card-head">
                      <div className="ue-recipe-card-title">
                        <span className="ue-recipe-indicator ue-recipe-indicator--positive" />
                        <span>{t("metadataPositivePrompt")}</span>
                      </div>
                      <button
                        className={`ue-recipe-copy-btn ${copiedField === "positive" ? "is-copied" : ""}`}
                        onClick={() => void handleCopyPositivePrompt()}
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

                {/* Negative Prompt Card */}
                {(metadata?.recipe?.negative_prompt || metadata?.summary?.negative_prompt) ? (
                  <div className="ue-recipe-card ue-recipe-card--negative">
                    <div className="ue-recipe-card-head">
                      <div className="ue-recipe-card-title">
                        <span className="ue-recipe-indicator ue-recipe-indicator--negative" />
                        <span>{t("metadataNegativePrompt")}</span>
                      </div>
                      <button
                        className={`ue-recipe-copy-btn ${copiedField === "negative" ? "is-copied" : ""}`}
                        onClick={() => void handleCopyNegativePrompt()}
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

                {/* Checkpoint Model & LoRAs */}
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

                {/* Generation Parameters Grid */}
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
                        onClick={() => void handleCopyFullRecipe()}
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
                              onClick={() => void handleCopySeed(metadata.recipe!.seed!)}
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

                {/* Artist Prompt Library Tokens (if any) */}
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

                {/* Image Edit & Notes Section */}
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
                        onChange={(event) => setDraftField("title", event.target.value)}
                        placeholder={t("galleryTitlePlaceholder")}
                      />
                    </label>
                    <label>
                      <span>{t("modalFilenameField")}</span>
                      <input value={draftFilename} disabled={isEditorBusy} onChange={(event) => { setDraftField("filename", event.target.value); setFileActionError(null); }} />
                    </label>
                    <label>
                      <span>{t("modalCategory")}</span>
                      <input
                        value={draftCategory}
                        disabled={isEditorBusy}
                        onChange={(event) => setDraftField("category", event.target.value)}
                        placeholder={t("galleryCategoryPlaceholder")}
                      />
                    </label>
                    <label>
                      <span>{t("modalNotesField")}</span>
                      <textarea
                        value={draftNotes}
                        disabled={isEditorBusy}
                        onChange={(event) => setDraftField("notes", event.target.value)}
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
                      onClick={() => void handleSave()}
                      disabled={!isStateDirty || isSavingState || isLoading}
                      aria-label={isSavingState ? t("commonLoading") : t("modalSaveState")}
                      title={isSavingState ? t("commonLoading") : t("modalSaveState")}
                    >
                      <Save size={14} />
                    </button>
                  </div>
                  {stateSaveError ? <div className="ue-inline-error">{stateSaveError}</div> : null}
                </details>

                {/* Raw Metadata */}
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

                {/* Related Variants */}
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

          {navigation && navigation.items.length > 1 && showFilmstrip ? (
            <div className="ue-lightbox-filmstrip" role="region" aria-label={t("imageFilmstrip")}>
              <div className="ue-lightbox-filmstrip-track">
                {navigation.items.map((navItem, idx) => {
                  const isCurrent = idx === currentIndex;
                  const thumb = navItem.thumb_url || navItem.url;
                  return (
                    <button
                      key={navItem.relative_path || idx}
                      ref={isCurrent ? activeThumbRef : undefined}
                      type="button"
                      className={`ue-lightbox-filmstrip-item ${isCurrent ? "is-active" : ""}`}
                      onClick={() => handleRequestNavigate(idx)}
                      title={navItem.title || navItem.filename}
                      aria-label={navItem.title || navItem.filename}
                    >
                      <img src={thumb} alt={navItem.filename} loading="lazy" />
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <div className="ue-lightbox-toolbar">
          {fileActionError ? <div className="ue-inline-error ue-lightbox-action-error" role="alert">{fileActionError}</div> : null}
          <div className="ue-detail-action-group" role="group" aria-label={t("detailBrowse")}>
            <button
            className="ue-toolbar-btn"
            disabled={!navigation || currentIndex <= 0}
            onClick={() => handleRequestNavigate(Math.max(0, currentIndex - 1))}
            aria-label={t("galleryPrevious")}
            {...getTooltipProps(t("galleryPrevious"))}
          >
            <ChevronLeft size={17} />
          </button><span className="ue-lightbox-page-indicator">{currentIndex + 1}/{totalItems}</span><button
            className="ue-toolbar-btn"
            disabled={!navigation || currentIndex >= totalItems - 1}
            onClick={() => handleRequestNavigate(Math.min(totalItems - 1, currentIndex + 1))}
            aria-label={t("galleryNext")}
            {...getTooltipProps(t("galleryNext"))}
          >
            <ChevronRight size={17} />
          </button><button
            className={`ue-toolbar-btn ${showInspector ? "is-active" : ""}`}
            onClick={() => setShowInspector((current) => !current)}
            aria-label={t("modalToggleInspector")}
            {...getTooltipProps(t("modalToggleInspector"))}
          >
            <BookOpen size={17} />
          </button><button
            className={`ue-toolbar-btn ue-toolbar-btn--label ${compareMode ? "is-active" : ""}`}
            disabled={!canCompare}
            aria-pressed={compareMode}
            onClick={handleToggleCompareMode}
            aria-label={t("detailCompareToggle")}
            {...getTooltipProps(canCompare ? t(compareMode ? "detailCompareExit" : "detailCompareToggle") : t("detailCompareNeedMore"))}
          >
            <Columns2 size={16} />
            <span>{t("detailCompareToggle")}</span>
          </button>
          </div>
          <div className="ue-detail-action-group" role="group" aria-label={t("detailReuse")}>
            <button
            className={`ue-toolbar-btn ue-toolbar-btn--label ${copiedField === "positive" ? "is-copied" : ""}`}
            onClick={() => void handleCopyPositivePrompt()}
            aria-label={t("metadataCopyPositive")}
            {...getTooltipProps(t("metadataCopyPositive"))}
          >
            {copiedField === "positive" ? <Check size={17} /> : <ClipboardCopy size={17} />}
            <span>{t("metadataCopyPositive")}</span>
          </button><button
              className="ue-toolbar-btn ue-toolbar-btn--label"
              disabled={!canOpenWorkflow}
              title={!canOpenWorkflow ? t("detailNoWorkflow") : t("modalOpenWorkflow")}
              onClick={() => void onOpenWorkflow(image)}
              aria-label={t("modalOpenWorkflow")}

            >
              <Boxes size={17} /><span>{t("modalOpenWorkflow")}</span>
            </button>
          </div>
          <div className="ue-detail-action-group" role="group" aria-label={t("detailManage")}>
            <button
            className="ue-toolbar-btn ue-toolbar-btn--filled"
            onClick={() => void handleSave()}
            aria-label={t("modalSaveState")}
            {...getTooltipProps(t("modalSaveState"))}
            disabled={!isStateDirty || isSavingState || isLoading}
          >
            <Save size={17} />
          </button><button
            className="ue-toolbar-btn"
            onClick={() => setDraftField("pinned", !draftPinned)}
            disabled={isEditorBusy}
            aria-label={pinLabel}
            {...getTooltipProps(pinLabel)}
          >
            <Pin size={17} fill={draftPinned ? "currentColor" : "none"} />
          </button>
          </div>
          <DisclosureMenu label={t("moreActions")} icon={<span>{t("moreActions")}</span>} className="ue-detail-more">
            <span className="ue-lightbox-zoom-indicator">{zoomPercentage}%</span>
            {navigation && navigation.items.length > 1 ? (<button
              className={`ue-toolbar-btn ${showFilmstrip ? "is-active" : ""}`}
              onClick={() => setShowFilmstrip((current) => !current)}
              aria-label={t("imageFilmstripToggle")}
              title={t("imageFilmstripToggle")}
            >
              <Film size={17} />
            </button>) : null}
<button
            className="ue-toolbar-btn"
            onClick={() => setShowInspector(true)}
            aria-label={t("metadataView")}
            {...getTooltipProps(t("metadataView"))}
          >
            <FileJson size={17} />
          <span>{t("metadataView")}</span></button>
<button
            className="ue-toolbar-btn"
            onClick={resetViewport}
            aria-label={t("modalFitImage")}
            {...getTooltipProps(t("modalFitImage"))}
          >
            <Shrink size={17} />
          <span>{t("modalFitImage")}</span></button>
<button
            className="ue-toolbar-btn"
            onClick={() => updateZoom(Math.max(zoomScale, 2))}
            aria-label={t("modalExpandImage")}
            {...getTooltipProps(t("modalExpandImage"))}
          >
            <Expand size={17} />
          <span>{t("modalExpandImage")}</span></button>
{metadata ? (<button
              className="ue-toolbar-btn"
              onClick={() => void onApplyLoraStack(image)}
              aria-label={t("loraStackApply")}
              {...getTooltipProps(t("loraStackApply"))}
            >
              <Layers size={17} />
            <span>{t("loraStackApply")}</span></button>) : null}
<button
            className="ue-toolbar-btn"
            onClick={() => void handleRename()}
            aria-label={t("modalRenameFile")}
            {...getTooltipProps(t("modalRenameFile"))}
          >
            <PencilLine size={17} />
          <span>{t("modalRenameFile")}</span></button>
<button
            className="ue-toolbar-btn ue-toolbar-btn--danger"
            onClick={() => void handleDelete()}
            aria-label={t("modalDeleteFile")}
            {...getTooltipProps(t("modalDeleteFile"))}
          >
            <Trash2 size={17} />
          <span>{t("modalDeleteFile")}</span></button><a
            href={image.url}
            target="_blank"
            rel="noreferrer"
            className="ue-toolbar-btn"
            aria-label={t("modalOpenFull")}
            {...getTooltipProps(t("modalOpenFull"))}
          >
            <ExternalLink size={17} />
          <span>{t("modalOpenFull")}</span></a>
          </DisclosureMenu>
        </div>
      </div>
    </div>,
    document.body,
  );
};
