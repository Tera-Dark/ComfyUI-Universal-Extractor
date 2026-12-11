import { confirmedBatchRetry } from "../../utils/batchRetry";
import { galleryDensityMetrics, type InterfaceDensity } from "./galleryDensity";
import type { CSSProperties } from "react";
import { useVariantRequests } from "../../hooks/useVariantRequests";
import { useGallerySelection } from "./useGallerySelection";
import { useGalleryBoxSelection } from "./useGalleryBoxSelection";
import { preferredScrollBehavior } from "../../utils/imageLoading";
import { readStorageItem, writeStorageItem } from "../../utils/safeStorage";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ChevronUp,
  CheckSquare,
} from "lucide-react";

import { useI18n } from "../../i18n/I18nProvider";
import { ErrorBoundary } from "../shared/ErrorBoundary";
import { useConfirm } from "../shared/ConfirmDialog";
import { parseFolderRef } from "../shared/folderTree";
import { useToast } from "../shared/ToastViewport";
import { useOperationStatus } from "../shared/OperationStatusCenter";
import type {
  BoardMutationResult,
  BoardSummary,
  ColorIndexStatus,
  DeleteImagesResult,
  FingerprintIndexStatus,
  GalleryContext,
  ImageRecord,
  MoveImagesResult,
  TrashItem,
  VariantGroup,
  VariantGroupType,
} from "../../types/universal-gallery";
import { PAGE_SIZE } from "../../utils/formatters";
import { describeFailedPaths, getDeleteOutcome } from "../../utils/galleryOperationResults";
import { getPositivePromptText } from "../../utils/metadata";
import { ApiRequestError, galleryApi } from "../../services/galleryApi";
import { BoardPickerModal } from "./BoardPickerModal";
import { CategoryPickerModal } from "./CategoryPickerModal";
import {
  GalleryContextMenu,
} from "./GalleryContextMenu";
import { GalleryMainContent } from "./GalleryMainContent";
import { GalleryToolbar } from "./GalleryToolbar";
import { prefetchGalleryImage } from "./galleryImagePrefetch";
import { getActiveFilterControlCount, getStoredViewMode, type ContentViewMode } from "./galleryWorkspaceModel";
import { selectRedundantPaths, type VariantKeepReason, type VariantKeepStrategy } from "./variantSelectionModel";
import { TrashWorkspaceView } from "./TrashWorkspaceView";
import { useVirtualMasonry } from "./useVirtualMasonry";
import { isEditableTarget, placeMenuForEvent, useDismissableLayer } from "../../utils/interaction";
// Keep the first Gallery screen immediate; organizer, variants, sharing and
// metadata are downloaded only when someone opens those optional surfaces.
const DualFolderWorkspace = lazy(() => import("./DualFolderWorkspace").then((m) => ({ default: m.DualFolderWorkspace })));
const VariantGroupsView = lazy(() => import("./VariantGroupsView").then((m) => ({ default: m.VariantGroupsView })));
const BoardShareModal = lazy(() => import("./BoardShareModal").then((m) => ({ default: m.BoardShareModal })));
const MetadataViewerModal = lazy(() => import("./MetadataViewerModal").then((m) => ({ default: m.MetadataViewerModal })));
const ImageSearchModal = lazy(() => import("./ImageSearchModal").then((m) => ({ default: m.ImageSearchModal })));

const GALLERY_VIEW_MODE_STORAGE_KEY = "universal-extractor:gallery-view-mode";
const MOBILE_DENSITY_STORAGE_KEY = "universal-extractor:mobile-density";

interface GalleryWorkspaceProps {
  interfaceDensity?: InterfaceDensity;
  imageDetailOpen?: boolean;
  pendingSimilarImage?: ImageRecord | null;
  onConsumePendingSimilarImage?: () => void;
  images: ImageRecord[];
  context: GalleryContext | null;
  total: number;
  page: number;
  totalPages: number;
  selectedCategory: string;
  selectedSubfolder: string;
  selectedBoardId: string;
  dateFrom: string;
  dateTo: string;
  favoritesOnly: boolean;
  selectedColorFamily: string;
  colorIndexStatus: ColorIndexStatus | null;
  sortBy: string;
  sortOrder: string;
  gridColumns: number;
  selectedImagePaths: string[];
  trashItems: TrashItem[];
  isTrashView: boolean;
  importMessage: string;
  importFolderRef?: string;
  onOpenImportFolder?: (folderRef: string) => void;
  isLoading: boolean;
  isRefreshing: boolean;
  hasPendingLiveRefresh: boolean;
  error: string | null;
  boards: BoardSummary[];
  defaultSelectionMode: boolean;
  enableImagePrefetch: boolean;
  onSelectionDragChange?: (active: boolean) => void;
  onSelectionModeActiveChange?: (active: boolean) => void;
  onOpenDetail: (image: ImageRecord, scope?: ImageRecord[]) => void;
  onVisibleImagesChange?: (images: ImageRecord[]) => void;
  inspectorClearSignal?: number;
  onPageChange: (page: number) => void;
  onCategoryChange: (category: string) => void;
  onBoardChange: (boardId: string) => void;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  onFavoritesOnlyChange: (value: boolean) => void;
  onColorFamilyChange: (value: string) => void;
  onSortByChange: (value: string) => void;
  onSortOrderChange: (value: string) => void;
  onGridColumnsChange: (value: number) => void;
  onOpenWorkflow: (image: ImageRecord) => Promise<void>;
  onApplyLoraStack: (image: ImageRecord) => Promise<void>;
  onSelectionChange: (relativePaths: string[]) => void;
  onUpdateImageState: (relativePath: string, updates: Record<string, unknown>) => Promise<void>;
  onCreateBoard: (name: string, description?: string) => Promise<BoardMutationResult>;
  onUpdateBoardPins: (boardId: string, relativePaths: string[], pinned?: boolean) => Promise<unknown>;
  onDeleteBoard: (boardId: string) => Promise<unknown>;
  onDeleteImages: (relativePaths: string[]) => Promise<DeleteImagesResult>;
  onMoveImages: (relativePaths: string[], targetSubfolder: string, targetSourceId?: string) => Promise<MoveImagesResult>;
  onImportFiles: (files: File[], targetSourceId?: string) => Promise<unknown>;
  onApplyPendingLiveRefresh: () => void;
  onOpenSettings?: () => void;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  onRestoreTrashItem: (id: string) => Promise<void>;
  onRestoreTrashItems: (ids: string[]) => Promise<void | { completed: string[] }>;
  onPurgeTrashItem: (id: string) => Promise<void>;
  onPurgeTrashItems: (ids: string[]) => Promise<void | { completed: string[] }>;
  trashBusy?: boolean;
}

interface ImageContextMenuState {
  image: ImageRecord;
  x: number;
  y: number;
}

interface TrashContextMenuState {
  item: TrashItem;
  x: number;
  y: number;
}

export const GalleryWorkspace = ({
  images,
  context,
  total,
  page,
  totalPages,
  selectedCategory,
  selectedSubfolder,
  selectedBoardId,
  dateFrom,
  dateTo,
  favoritesOnly,
  selectedColorFamily,
  colorIndexStatus,
  sortBy,
  sortOrder,
  gridColumns,
  selectedImagePaths,
  trashItems,
  isTrashView,
  pendingSimilarImage,
  onConsumePendingSimilarImage,
  importMessage,
  importFolderRef,
  onOpenImportFolder,
  isLoading,
  isRefreshing,
  hasPendingLiveRefresh,
  error,
  boards,
  defaultSelectionMode,
  enableImagePrefetch,
  interfaceDensity = "standard",
  imageDetailOpen = false,
  onSelectionDragChange,
  onSelectionModeActiveChange,
  onOpenDetail,
  onVisibleImagesChange,
  inspectorClearSignal,
  onPageChange,
  onCategoryChange,
  onBoardChange,
  onDateFromChange,
  onDateToChange,
  onFavoritesOnlyChange,
  onColorFamilyChange,
  onSortByChange,
  onSortOrderChange,
  onGridColumnsChange,
  onOpenWorkflow,
  onApplyLoraStack,
  onSelectionChange,
  onUpdateImageState,
  onCreateBoard,
  onUpdateBoardPins,
  onDeleteBoard,
  onDeleteImages,
  onMoveImages,
  onImportFiles,
  onApplyPendingLiveRefresh,
  onOpenSettings,
  searchValue,
  onSearchChange,
  onRestoreTrashItem,
  onRestoreTrashItems,
  onPurgeTrashItem,
  onPurgeTrashItems,
  trashBusy = false,
}: GalleryWorkspaceProps) => {
  const { t } = useI18n();
  const densityMetrics = galleryDensityMetrics(interfaceDensity);
  const masonryGap = densityMetrics.gap;
  const { confirm } = useConfirm();
  const { pushToast } = useToast();
  const { runOperation, notify } = useOperationStatus();
  const [dragActive, setDragActive] = useState(false);
  const [importTargetSourceId, setImportTargetSourceId] = useState("");
  const [boardPickerPaths, setBoardPickerPaths] = useState<string[]>([]);
  const [shareBoardId, setShareBoardId] = useState("");
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [contextMenu, setContextMenu] = useState<ImageContextMenuState | null>(null);
  const [trashContextMenu, setTrashContextMenu] = useState<TrashContextMenuState | null>(null);
  const [showColumnsMenu, setShowColumnsMenu] = useState(false);
  const [showFiltersMenu, setShowFiltersMenu] = useState(false);
  const [metadataViewerImage, setMetadataViewerImage] = useState<ImageRecord | null>(null);
  const [selectionMode, setSelectionMode] = useState(defaultSelectionMode);
  const [galleryViewMode, setGalleryViewMode] = useState<ContentViewMode>(() =>
    getStoredViewMode(GALLERY_VIEW_MODE_STORAGE_KEY, "grid"),
  );
  const [mobileDensity, setMobileDensity] = useState<"single" | "double">(() =>
    readStorageItem(MOBILE_DENSITY_STORAGE_KEY) === "double" ? "double" : "single",
  );
  const [dualFolderMode, setDualFolderMode] = useState(false);
  const [variantMode, setVariantMode] = useState(false);
  const [showImageSearch, setShowImageSearch] = useState(false);
  const [imageSearchFile, setImageSearchFile] = useState<File | null>(null);
  const [imageSearchSource, setImageSearchSource] = useState<ImageRecord | null>(null);
  const [searchLocated, setSearchLocated] = useState(false);
  const [locateTarget, setLocateTarget] = useState<{ path: string; index: number } | null>(null);
  const [returnScroll, setReturnScroll] = useState<{ folder: string; page: number; query: string; top: number } | null>(null);
  const returnFromLocate = useRef<(() => void) | null>(null);
  const locateController = useRef<AbortController | null>(null);
  const closeImageSearch = useCallback(() => {
    locateController.current?.abort(); setShowImageSearch(false); setImageSearchFile(null); setImageSearchSource(null); setSearchLocated(false); returnFromLocate.current = null;
  }, []);
  useEffect(() => {
    if (!pendingSimilarImage || isTrashView) return;
    setImageSearchFile(null);
    setImageSearchSource(pendingSimilarImage);
    setSearchLocated(false);
    setShowImageSearch(true);
    onConsumePendingSimilarImage?.();
  }, [pendingSimilarImage, isTrashView, onConsumePendingSimilarImage]);
  useEffect(() => () => locateController.current?.abort(), []);
  useEffect(() => {
    if (isTrashView) return;
    const paste = (event: ClipboardEvent) => {
      if (isEditableTarget(event.target) || document.querySelector('[aria-modal="true"]')) return;
      const file = [...(event.clipboardData?.files ?? [])].find((item) => item.type.startsWith("image/"));
      if (file) { event.preventDefault(); setImageSearchFile(file); setImageSearchSource(null); setSearchLocated(false); setShowImageSearch(true); }
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  }, [isTrashView]);
  const [variantType, setVariantType] = useState<VariantGroupType | "">("");
  const [variantKeepStrategy, setVariantKeepStrategy] = useState<VariantKeepStrategy>("smart");
  const { begin: beginVariantRequest, invalidate: invalidateVariantRequest } = useVariantRequests();

  const [variantGroups, setVariantGroups] = useState<VariantGroup[]>([]);
  const [variantStatus, setVariantStatus] = useState<FingerprintIndexStatus | null>(null);
  const [variantLoading, setVariantLoading] = useState(false);
  const [variantError, setVariantError] = useState("");
  const [selectedVariantGroup, setSelectedVariantGroup] = useState<VariantGroup | null>(null);
  const [variantImages, setVariantImages] = useState<ImageRecord[]>([]);
  const [variantTotal, setVariantTotal] = useState(0);
  const [variantPage, setVariantPage] = useState(1);
  const variantSelectionPlan = useMemo(
    () => selectRedundantPaths(variantImages, variantKeepStrategy, true),
    [variantImages, variantKeepStrategy],
  );
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [gridWidth, setGridWidth] = useState(0);
  const [gridScrollMargin, setGridScrollMargin] = useState(0);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const dragDepthRef = useRef(0);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const galleryWorkspaceRef = useRef<HTMLElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});
  const scrollContainerRef = useRef<HTMLElement | null>(null);

  const activeImages = variantMode && selectedVariantGroup ? variantImages : images;
  useEffect(() => {
    if (!dualFolderMode) onVisibleImagesChange?.(isTrashView || (variantMode && !selectedVariantGroup) ? [] : activeImages);
  }, [activeImages, dualFolderMode, isTrashView, onVisibleImagesChange, selectedVariantGroup, variantMode]);
  const openActiveDetail = useCallback((image: ImageRecord) => onOpenDetail(image, activeImages), [activeImages, onOpenDetail]);
  const activePage = variantMode && selectedVariantGroup ? variantPage : page;
  const activeTotal = variantMode && selectedVariantGroup ? variantTotal : total;
  const activeTotalPages = variantMode && selectedVariantGroup ? Math.max(1, Math.ceil(variantTotal / 60)) : totalPages;
  const visibleImagePaths = useMemo(
    () => variantMode && !selectedVariantGroup ? [] : activeImages.map((image) => image.relative_path),
    [activeImages, selectedVariantGroup, variantMode],
  );
  const imageIndexByPath = useMemo(
    () => new Map(activeImages.map((image, index) => [image.relative_path, index])),
    [activeImages],
  );
  const visibleSelectionPaths = useMemo(
    () => (isTrashView ? trashItems.map((item) => item.id) : visibleImagePaths),
    [isTrashView, trashItems, visibleImagePaths],
  );
  const selectedImagePathSet = useMemo(() => new Set(selectedImagePaths), [selectedImagePaths]);
  const pageSelectedPaths = useMemo(
    () => visibleSelectionPaths.filter((path) => selectedImagePathSet.has(path)),
    [selectedImagePathSet, visibleSelectionPaths],
  );
  const selectedCount = pageSelectedPaths.length;
  const hasSelection = selectedCount > 0;
  const selectionEnabled = !dualFolderMode;
  const getMasonryItemLayoutRef = useRef<(index: number) => { left: number; top: number; width: number; height: number } | null>(() => null);

  const { setSelection, handleImageSelectionClick, selectAllVisible, clearSelection, lastSelectedPathRef } = useGallerySelection({
    visibleSelectionPaths, pageSelectedPaths, onSelectionChange,
  });

  const {
    selectionBox,
    selectionFrozenGridWidth,
    isDraggingSelectionRef,
    handleSelectionPointerDown,
    handleSelectionPointerMove,
    handleSelectionPointerEnd,
  } = useGalleryBoxSelection({
    selectionEnabled,
    isTrashView,
    galleryViewMode,
    activeImages,
    trashItems,
    visibleSelectionPaths,
    pageSelectedPaths,
    imageIndexByPath,
    gridWidth,
    scrollElement,
    gridRef,
    galleryWorkspaceRef,
    scrollContainerRef,
    cardRefs,
    getMasonryItemLayoutRef,
    setSelection,
  });
  const selectionLayoutLocked = Boolean(selectionBox);
  useEffect(() => {
    onSelectionDragChange?.(selectionLayoutLocked);
    return () => onSelectionDragChange?.(false);
  }, [selectionLayoutLocked, onSelectionDragChange]);
  const inspectorSelectionActive = !isTrashView && (dualFolderMode ? selectedImagePaths.length > 0 : selectionMode || selectedCount > 0);
  const selectedTrashItems = useMemo(
    () => (isTrashView ? trashItems.filter((item) => selectedImagePathSet.has(item.id)) : []),
    [isTrashView, selectedImagePathSet, trashItems],
  );
  const activeFilterControlCount = getActiveFilterControlCount({
    selectedCategory,
    dateFrom,
    dateTo,
    favoritesOnly,
    selectedColorFamily,
    sortBy,
    sortOrder,
  });
  const selectedBoard = useMemo(
    () => boards.find((board) => board.id === selectedBoardId) ?? null,
    [boards, selectedBoardId],
  );
  const shareBoard = useMemo(
    () => boards.find((board) => board.id === shareBoardId) ?? null,
    [boards, shareBoardId],
  );
  const writableSources = useMemo(
    () => (context?.sources ?? []).filter((source) => source.enabled && source.exists && source.writable),
    [context?.sources],
  );
  const activeImportSourceId = (writableSources.some((source) => source.id === importTargetSourceId) && importTargetSourceId) ||
    writableSources.find((source) => source.import_target)?.id || writableSources[0]?.id || "";

  useEffect(() => {
    if (activeImportSourceId && activeImportSourceId !== importTargetSourceId) {
      setImportTargetSourceId(activeImportSourceId);
    }
  }, [activeImportSourceId, importTargetSourceId]);

  useEffect(() => {
    const handleResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    writeStorageItem(GALLERY_VIEW_MODE_STORAGE_KEY, galleryViewMode);
  }, [galleryViewMode]);
  useEffect(() => {
    writeStorageItem(MOBILE_DENSITY_STORAGE_KEY, mobileDensity);
  }, [mobileDensity]);

  const closeContextMenus = useCallback(() => {
    setContextMenu(null);
    setTrashContextMenu(null);
  }, []);
  useDismissableLayer(Boolean(contextMenu || trashContextMenu), closeContextMenus, {
    closeOnContextMenu: true,
    closeOnScroll: true,
  });

  useEffect(() => {
    if (!showFiltersMenu) {
      return;
    }

    const closeMenu = () => setShowFiltersMenu(false);
    window.addEventListener("click", closeMenu);
    window.addEventListener("resize", closeMenu);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("resize", closeMenu);
    };
  }, [showFiltersMenu]);

  useEffect(() => {
    onSelectionModeActiveChange?.(inspectorSelectionActive);
  }, [inspectorSelectionActive, onSelectionModeActiveChange]);

  useEffect(() => {
    if (dualFolderMode) return; // Each pane reports its own selection.
    if (
      selectedImagePaths.length === pageSelectedPaths.length &&
      selectedImagePaths.every((path) => pageSelectedPaths.includes(path))
    ) {
      return;
    }
    onSelectionChange(pageSelectedPaths);
  }, [dualFolderMode, onSelectionChange, pageSelectedPaths, selectedImagePaths]);

  useLayoutEffect(() => {
    const scrollContainer = gridRef.current?.closest(".ue-main-shell") as HTMLElement | null;
    scrollContainerRef.current = scrollContainer;
    setScrollElement(scrollContainer);
    if (!scrollContainer) {
      return;
    }

    const handleScroll = () => {
      setShowBackToTop(scrollContainer.scrollTop > 320);
    };

    handleScroll();
    scrollContainer.addEventListener("scroll", handleScroll, { passive: true });
    return () => scrollContainer.removeEventListener("scroll", handleScroll);
  }, [dualFolderMode, galleryViewMode, activeImages.length, isTrashView, trashItems.length]);

  const hasActiveImages = activeImages.length > 0;
  const hasTrashItems = trashItems.length > 0;
  useLayoutEffect(() => {
    const gridElement = gridRef.current;
    if (dualFolderMode || !gridElement) {
      setGridWidth(0);
      return;
    }
    let lastObservedWidth = -1;
    const updateMetrics = () => {
      const gridRect = gridElement.getBoundingClientRect();
      const roundedWidth = Math.round(gridRect.width * 2) / 2;
      lastObservedWidth = roundedWidth;
      setGridWidth((previous) => Math.abs(previous - roundedWidth) >= 1 ? roundedWidth : previous);
      const viewport = gridElement.closest<HTMLElement>(".ue-main-shell");
      const rawMargin = viewport ? gridRect.top - viewport.getBoundingClientRect().top + viewport.scrollTop - viewport.clientTop : 0;
      const roundedMargin = Math.max(0, Math.round(rawMargin));
      setGridScrollMargin((previous) => Math.abs(previous - roundedMargin) >= 2 ? roundedMargin : previous);
    };
    updateMetrics();
    if (typeof ResizeObserver === "undefined") return;
    // Observe the virtual grid directly for width changes (and dual-folder re-mount),
    // but short-circuit height-only notifications so scrolling never triggers reflow loops.
    const observer = new ResizeObserver((entries) => {
      if (entries.length > 0) {
        const entryWidth = Math.round(entries[entries.length - 1].contentRect.width * 2) / 2;
        if (lastObservedWidth >= 0 && Math.abs(entryWidth - lastObservedWidth) < 1) {
          return;
        }
      }
      updateMetrics();
    });
    observer.observe(gridElement);
    return () => observer.disconnect();
  }, [dualFolderMode, galleryViewMode, hasActiveImages, isTrashView, hasTrashItems]);
  const masonryLayout = useVirtualMasonry({
    images: activeImages,
    requestedColumns: viewportWidth <= 560 ? (mobileDensity === "double" ? 2 : 1) : gridColumns,
    gridWidth: selectionLayoutLocked && selectionFrozenGridWidth > 0 ? selectionFrozenGridWidth : gridWidth,
    viewportWidth,
    scrollElement,
    gap: masonryGap,
    density: interfaceDensity,
    scrollMargin: gridScrollMargin,
  });
  const scrollToLocatedIndex = masonryLayout.scrollToIndex;
  useEffect(() => {
    if (!locateTarget || isLoading || !images.some((image) => image.relative_path === locateTarget.path)) return;
    scrollToLocatedIndex(locateTarget.index, { align: "center" });
    const frame = window.requestAnimationFrame(() => cardRefs.current[locateTarget.path]?.scrollIntoView?.({ block: "center" }));
    return () => window.cancelAnimationFrame(frame);
  }, [locateTarget, isLoading, images, scrollToLocatedIndex]);
  useEffect(() => {
    if (!locateTarget) return;
    const timer = window.setTimeout(() => setLocateTarget(null), 5000);
    return () => window.clearTimeout(timer);
  }, [locateTarget]);
  useEffect(() => {
    if (!returnScroll || isLoading || selectedSubfolder !== returnScroll.folder || page !== returnScroll.page || (searchValue || "") !== returnScroll.query) return;
    const frame = window.requestAnimationFrame(() => {
      const shell = document.querySelector<HTMLElement>(".ue-main-shell");
      if (shell) shell.scrollTop = returnScroll.top;
      setReturnScroll(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [returnScroll, isLoading, selectedSubfolder, page, searchValue, images]);
  const effectiveColumns = masonryLayout.columnCount;
  useLayoutEffect(() => {
    getMasonryItemLayoutRef.current = masonryLayout.getItemLayout;
  }, [masonryLayout.getItemLayout]);

  useEffect(() => {
    if (!enableImagePrefetch || !activeImages.length || isTrashView || typeof IntersectionObserver === "undefined") {
      return;
    }

    const indexByPath = new Map(activeImages.map((image, index) => [image.relative_path, index]));
    const prefetchSpan = Math.max(effectiveColumns * 2, 6);
    const root = gridRef.current?.closest(".ue-main-shell") as HTMLElement | null;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) {
            return;
          }

          const relativePath = (entry.target as HTMLElement).dataset.imagePath;
          const startIndex = relativePath ? indexByPath.get(relativePath) : undefined;
          if (startIndex === undefined) {
            return;
          }

          const endIndex = Math.min(activeImages.length, startIndex + prefetchSpan);
          for (let index = startIndex; index < endIndex; index += 1) {
            prefetchGalleryImage(activeImages[index]);
          }
          observer.unobserve(entry.target);
        });
      },
      { root, rootMargin: "520px 0px", threshold: 0.01 },
    );

    activeImages.forEach((image) => {
      const element = cardRefs.current[image.relative_path];
      if (!element) {
        return;
      }
      element.dataset.imagePath = image.relative_path;
      observer.observe(element);
    });

    return () => observer.disconnect();
  }, [effectiveColumns, enableImagePrefetch, activeImages, isTrashView]);

  useEffect(() => {
    setSelectionMode(defaultSelectionMode);
    if (!defaultSelectionMode && !isTrashView) {
      onSelectionChange([]);
    }
  }, [defaultSelectionMode, isTrashView, onSelectionChange]);

  const hasDraggedFiles = (event: React.DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer.types ?? []);
    return types.includes("Files") && (event.dataTransfer.files?.length ?? 0) > 0;
  };

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current -= 1;
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setDragActive(false);
    }
  };

  const handleDrop = async (event: React.DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(event)) {
      return;
    }
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const files = Array.from(event.dataTransfer.files ?? []);
    if (files.length) {
      await onImportFiles(files, activeImportSourceId);
    }
  };

  const variantQuery = useMemo(
    () => ({
      search: "",
      category: selectedCategory,
      subfolder: selectedSubfolder,
      boardId: selectedBoardId,
      dateFrom,
      dateTo,
      favoritesOnly,
      colorFamily: selectedColorFamily,
      sortBy,
      sortOrder,
    }),
    [dateFrom, dateTo, favoritesOnly, selectedBoardId, selectedCategory, selectedColorFamily, selectedSubfolder, sortBy, sortOrder],
  );

  const loadVariantGroups = useCallback(
    async (forceRefresh = false) => {
      const request = beginVariantRequest();
      setVariantLoading(true);
      setVariantError("");
      try {
        const response = await galleryApi.listVariantGroups({
          ...variantQuery,
          type: variantType,
          limit: 120,
          forceRefresh,
        }, request.signal);
        if(!request.isCurrent())return;
        setVariantGroups(response.groups);
        setVariantStatus(response.fingerprint_status);
      } catch (error) {
        if(request.isCurrent())setVariantError(error instanceof Error ? error.message : t("variantEmptyText"));
      } finally {
        if(request.isCurrent())setVariantLoading(false);
      }
    },
    [t, variantQuery, variantType, beginVariantRequest],
  );

  const openVariantGroup = useCallback(
    async (group: VariantGroup, nextPage = 1) => {
      const request = beginVariantRequest();
      setVariantLoading(true);
      setVariantImages([]);
      clearSelection();
      setVariantError("");
      try {
        const response = await galleryApi.getVariantGroupImages({
          ...variantQuery,
          groupId: group.id,
          type: group.type,
          page: nextPage,
          limit: 60,
        }, request.signal);
        if(!request.isCurrent())return;
        setSelectedVariantGroup(response.group ?? group);
        setVariantImages(response.images);
        setVariantTotal(response.total);
        setVariantPage(response.page);
        clearSelection();
      } catch (error) {
        if(request.isCurrent())setVariantError(error instanceof Error ? error.message : t("variantEmptyText"));
      } finally {
        if(request.isCurrent())setVariantLoading(false);
      }
    },
    [clearSelection, t, variantQuery, beginVariantRequest],
  );

  useEffect(() => {
    if (!variantMode || selectedVariantGroup || isTrashView) {
      return;
    }
    void loadVariantGroups();
  }, [isTrashView, loadVariantGroups, selectedVariantGroup, variantMode]);

  useEffect(() => {
    if (!variantMode) {
      invalidateVariantRequest();
      setVariantLoading(false);
      setSelectedVariantGroup(null);
      setVariantImages([]);
      return;
    }
    setSelectedVariantGroup(null);
    setVariantImages([]);
    clearSelection();
    if (!isTrashView) {
      void loadVariantGroups();
    }
  }, [clearSelection, isTrashView, loadVariantGroups, variantMode, variantQuery, variantType, invalidateVariantRequest]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[aria-modal="true"]') || isEditableTarget(event.target)) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        selectAllVisible();
      }
      if (event.key === "Escape" && selectedImagePaths.length) {
        event.preventDefault();
        clearSelection();
      }
      if (event.key === "Enter" && selectionMode && selectedImagePaths.length && !isTrashView) {
        const targetPath =
          lastSelectedPathRef.current && selectedImagePaths.includes(lastSelectedPathRef.current)
            ? lastSelectedPathRef.current
            : selectedImagePaths[selectedImagePaths.length - 1];
        const targetImage = activeImages.find((image) => image.relative_path === targetPath);
        if (targetImage) {
          event.preventDefault();
          openActiveDetail(targetImage);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeImages, clearSelection, isTrashView, openActiveDetail, selectedImagePaths, selectAllVisible, selectionMode, lastSelectedPathRef]);

  const handleBatchDelete = async () => {
    if (!hasSelection) {
      return;
    }

    const approved = await confirm({
      title: t("bulkDelete"),
      message:
        selectedCount >= 20
          ? t("bulkDeleteHeavyConfirm", { count: selectedCount })
          : t("bulkDeleteConfirm", { count: selectedCount }),
      tone: selectedCount >= 20 ? "danger" : "warning",
      confirmLabel: t("commonDelete"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }

    try {
      await runOperation(() => onDeleteImages(pageSelectedPaths), {
        pending: t("operationDeleteImages"),
        success: (result) => t("operationDeleteImagesResult", {
          count: result.deleted.length,
          missing: getDeleteOutcome(pageSelectedPaths, result).failedPaths.length,
        }),
        successTone: (result) => getDeleteOutcome(pageSelectedPaths, result).complete ? "success" : "error",
        successRetry: (result) => confirmedBatchRetry({
          paths: getDeleteOutcome(pageSelectedPaths, result).failedPaths, confirm,
          confirmation: (count) => ({ title: t("bulkDelete"), message: t("bulkDeleteConfirm", { count }), tone: "warning", confirmLabel: t("commonDelete"), cancelLabel: t("libraryCancel") }),
          execute: onDeleteImages, failed: (paths, value) => getDeleteOutcome(paths, value).failedPaths,
          summary: (paths, value) => t("operationDeleteImagesResult", { count: value.deleted.length, missing: getDeleteOutcome(paths, value).failedPaths.length }),
          run: runOperation, pending: t("operationDeleteImages"),
        }),
        successDetail: (result) => {
          const { failedPaths } = getDeleteOutcome(pageSelectedPaths, result);
          return failedPaths.length ? t("operationUnprocessedPaths", { target: describeFailedPaths(failedPaths) }) : "";
        },
        error: (error) => (error instanceof Error ? error.message : t("imageDeleteError")),
      });
      // The data hook removes only confirmed deletions; failures stay selected.
    } catch {
      // runOperation already displayed the failure; do not clear the selection.
    }
  };

  const handleAddToBoard = async (boardId: string) => {
    if (!boardPickerPaths.length) {
      return;
    }
    const board = boards.find((item) => item.id === boardId);
    const approved = await confirm({
      title: t("bulkAddToBoard"),
      message: t("bulkAddToBoardConfirm", {
        count: boardPickerPaths.length,
        target: board?.name || boardId,
      }),
      tone: "warning",
      confirmLabel: t("boardAddToAction"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }

    await runOperation(() => onUpdateBoardPins(boardId, boardPickerPaths, true), {
      pending: t("operationAddToBoard"),
      success: t("boardAddSuccess", { count: boardPickerPaths.length }),
    });
    setBoardPickerPaths([]);
  };

  const handleTogglePin = async (image: ImageRecord) => {
    const nextPinned = !image.pinned;
    const approved = await confirm({
      title: nextPinned ? t("galleryPin") : t("galleryUnpin"),
      message: nextPinned
        ? t("imagePinConfirm", { name: image.filename })
        : t("imageUnpinConfirm", { name: image.filename }),
      tone: "warning",
      confirmLabel: nextPinned ? t("galleryPin") : t("galleryUnpin"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }
    await onUpdateImageState(image.relative_path, { pinned: nextPinned });
  };

  const handleUpdateImageStateWithConfirm = async (relativePath: string, updates: Record<string, unknown>) => {
    if (
      Object.keys(updates).length === 1 &&
      typeof updates.pinned === "boolean"
    ) {
      const image = activeImages.find((item) => item.relative_path === relativePath);
      if (image) {
        await handleTogglePin(image);
        return;
      }
    }
    await onUpdateImageState(relativePath, updates);
  };

  const handleDeleteSelectedBoard = async () => {
    if (!selectedBoard) {
      return;
    }
    const approved = await confirm({
      title: t("boardDeleteTitle"),
      message: t("boardDeleteConfirm", { name: selectedBoard.name }),
      tone: "warning",
      confirmLabel: t("commonDelete"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }
    await runOperation(() => onDeleteBoard(selectedBoard.id), {
      pending: t("operationDeleteBoard"),
      success: t("boardDeleteSuccess"),
    });
    onBoardChange("");
  };

  const handleRestoreSelectedTrash = async () => {
    if (!selectedTrashItems.length) {
      return;
    }

    const approved = await confirm({
      title: t("trashRestoreSelected"),
      message: t("trashRestoreSelectedConfirm", { count: selectedTrashItems.length }),
      tone: "warning",
      confirmLabel: t("trashRestore"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }

    const result = await onRestoreTrashItems(selectedTrashItems.map((item) => item.id));
    if (!result) clearSelection();
  };

  const handlePurgeSelectedTrash = async () => {
    if (!selectedTrashItems.length) {
      return;
    }

    const approved = await confirm({
      title: t("trashDeleteSelectedForever"),
      message: t("trashDeleteSelectedConfirm", { count: selectedTrashItems.length }),
      tone: "danger",
      confirmLabel: t("trashDeleteForever"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }

    const result = await onPurgeTrashItems(selectedTrashItems.map((item) => item.id));
    if (!result) clearSelection();
  };

  const changePage = (nextPage: number) => {
    if (nextPage === page) return;
    onPageChange(nextPage);
    const viewport = scrollContainerRef.current || galleryWorkspaceRef.current?.closest<HTMLElement>(".ue-main-shell");
    viewport?.scrollTo?.({ top: 0, behavior: "instant" });
  };

  const handlePageJump = (formData: FormData) => {
    const requestedPage = Number(formData.get("page"));
    if (!Number.isFinite(requestedPage)) {
      return;
    }

    const nextPage = Math.min(Math.max(1, Math.trunc(requestedPage)), totalPages);
    changePage(nextPage);
  };

  const getAbsoluteImageUrl = (image: ImageRecord) =>
    new URL(image.original_url || image.url, window.location.origin).toString();

  const copyText = async (value: string, successMessage: string) => {
    try {
      await navigator.clipboard.writeText(value);
      pushToast(successMessage, "success");
    } catch (error) {
      pushToast(error instanceof Error ? error.message : t("contextCopyError"), "error");
    }
  };

  const copyImageFile = async (image: ImageRecord) => {
    try {
      if (!("clipboard" in navigator) || typeof ClipboardItem === "undefined") {
        await copyText(getAbsoluteImageUrl(image), t("contextCopyImageLinkSuccess"));
        return;
      }

      const response = await fetch(getAbsoluteImageUrl(image));
      const blob = await response.blob();
      if (!blob.type.startsWith("image/")) {
        throw new Error(t("contextCopyImageError"));
      }

      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
      pushToast(t("contextCopyImageSuccess"), "success");
    } catch (error) {
      pushToast(error instanceof Error ? error.message : t("contextCopyImageError"), "error");
    }
  };

  const copyPositivePrompt = async (image: ImageRecord) => {
    try {
      const metadata = await galleryApi.getImageMetadata(image.relative_path);
      const prompt = getPositivePromptText(metadata);
      if (!prompt) {
        pushToast(t("metadataNoPositivePrompt"), "info");
        return;
      }
      await copyText(prompt, t("metadataCopyPositiveSuccess"));
    } catch (error) {
      pushToast(error instanceof Error ? error.message : t("metadataLoadError"), "error");
    }
  };

  const handleContextDelete = async (image: ImageRecord) => {
    const approved = await confirm({
      title: t("modalDeleteFile"),
      message: t("imageDeleteConfirm", { name: image.filename }),
      tone: "warning",
      confirmLabel: t("commonDelete"),
      cancelLabel: t("libraryCancel"),
    });
    if (!approved) {
      return;
    }

    await runOperation(() => onDeleteImages([image.relative_path]), {
      pending: t("operationDeleteImage"),
      success: (result) => getDeleteOutcome([image.relative_path], result).complete ? t("imageDelete") : t("imageDeleteMissing"),
      successTone: (result) => getDeleteOutcome([image.relative_path], result).complete ? "success" : "error",
      error: (error) => (error instanceof Error ? error.message : t("imageDeleteError")),
    }).catch(() => undefined);
  };

  const handleOpenContextMenu = (event: React.MouseEvent, image: ImageRecord) => {
    event.preventDefault();
    event.stopPropagation();

    const position = placeMenuForEvent(event, { width: 292, height: 356 }, "pointer");
    setContextMenu({
      image,
      x: position.x,
      y: position.y,
    });
  };

  const handleTrashContextMenu = (event: React.MouseEvent, item: TrashItem) => {
    event.preventDefault();
    event.stopPropagation();

    const position = placeMenuForEvent(event, { width: 220, height: 220 }, "pointer");
    setTrashContextMenu({
      item,
      x: position.x,
      y: position.y,
    });
  };

  const handleScrollToTop = () => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: preferredScrollBehavior() });
  };

  const resetEmptyFilters = () => {
    onSearchChange?.("");
    onCategoryChange("");
    onColorFamilyChange("");
    onDateFromChange("");
    onDateToChange("");
    onFavoritesOnlyChange(false);
    changePage(1);
  };
  const scopeSourceId = selectedSubfolder ? parseFolderRef(selectedSubfolder).sourceId : "";
  const configuredSources = (context?.sources ?? []).filter((source) => source.enabled && source.exists);
  const sourceConfigured = scopeSourceId
    ? configuredSources.some((source) => source.id === scopeSourceId)
    : configuredSources.length > 0;
  const activeSearchFilters = Boolean(searchValue?.trim() || selectedCategory || selectedColorFamily || dateFrom || dateTo || favoritesOnly);
  const emptyState = error ? {
    title: t("galleryEmptyErrorTitle"), description: error,
    actionLabel: t("navRefresh"), onAction: onApplyPendingLiveRefresh,
  } : !sourceConfigured ? {
    title: t("galleryEmptyNoSourceTitle"), description: t("galleryEmptyNoSourceText"),
    actionLabel: onOpenSettings ? t("navSettings") : undefined, onAction: onOpenSettings,
  } : activeSearchFilters ? {
    title: t("galleryEmptyFilteredTitle"), description: t("galleryEmptyFilteredText"),
    actionLabel: t("filterReset"), onAction: resetEmptyFilters,
  } : {
    title: t("galleryEmptySourceTitle"), description: t("galleryEmptySourceText"),
  };

  return (
    <div
      className={`ue-drop-shell ${dragActive ? "is-dragging" : ""}`}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={(event) => event.preventDefault()}
      onDrop={handleDrop}
    >
      <section
        ref={galleryWorkspaceRef}
        data-gallery-interacting={selectionLayoutLocked ? "true" : undefined}
        style={{ "--ue-gallery-gap": `${densityMetrics.gap}px`, "--ue-card-body-height": `${densityMetrics.bodyHeight}px`, "--ue-card-body-padding": `${densityMetrics.padding}px` } as CSSProperties}
        className="ue-workspace ue-workspace--gallery ue-animate-in"
        onPointerDown={handleSelectionPointerDown}
        onPointerMove={handleSelectionPointerMove}
        onPointerUp={handleSelectionPointerEnd}
        onPointerCancel={handleSelectionPointerEnd}
      >
        {searchLocated && <button className="ue-secondary-action ue-search-return" onClick={(event) => {
          event.stopPropagation();
          returnFromLocate.current?.(); returnFromLocate.current = null; setSearchLocated(false); setLocateTarget(null);
        }}>{t("imageSearchReturn")}</button>}
        <GalleryToolbar
          onFolderNavigate={onOpenImportFolder}
          isTrashView={isTrashView}
          selectedBoard={selectedBoard}
          selectedSubfolder={selectedSubfolder}
          total={total}
          trashCount={trashItems.length}
          favoritesOnly={favoritesOnly}
          isRefreshing={isRefreshing}
          hasPendingLiveRefresh={hasPendingLiveRefresh}
          activeFilterControlCount={activeFilterControlCount}
          showFiltersMenu={showFiltersMenu}
          showColumnsMenu={showColumnsMenu}
          galleryViewMode={galleryViewMode}
          gridColumns={gridColumns}
          effectiveColumns={effectiveColumns}
          isMobile={viewportWidth <= 560}
          mobileDensity={mobileDensity}
          onMobileDensityChange={setMobileDensity}
          dualFolderMode={dualFolderMode}
          variantMode={variantMode}
          selectionMode={selectionMode}
          writableSources={writableSources}
          sources={context?.sources ?? []}
          importSubfolder={context?.import_image_subfolder || "universal_gallery_imports"}
          activeImportSourceId={activeImportSourceId}
          categories={context?.categories ?? []}
          selectedCategory={selectedCategory}
          dateFrom={dateFrom}
          dateTo={dateTo}
          selectedColorFamily={selectedColorFamily}
          colorIndexStatus={colorIndexStatus}
          sortBy={sortBy}
          sortOrder={sortOrder}
          searchValue={searchValue}
          onSearchChange={onSearchChange}
          onImageSearch={() => { setImageSearchFile(null); setImageSearchSource(null); setSearchLocated(false); setShowImageSearch(true); }}
          onApplyPendingLiveRefresh={onApplyPendingLiveRefresh}
          onToggleFiltersMenu={() => setShowFiltersMenu((current) => !current)}
          onCloseFiltersMenu={() => setShowFiltersMenu(false)}
          onToggleColumnsMenu={() => setShowColumnsMenu((current) => !current)}
          onCloseColumnsMenu={() => setShowColumnsMenu(false)}
          onOpenCategoryPicker={() => setShowCategoryPicker(true)}
          onGalleryViewModeChange={setGalleryViewMode}
          onGridColumnsChange={onGridColumnsChange}
          onDualFolderModeChange={setDualFolderMode}
          onVariantModeChange={setVariantMode}
          onSelectionModeChange={setSelectionMode}
          onImportTargetSourceIdChange={setImportTargetSourceId}
          onShareBoard={setShareBoardId}
          onDeleteBoard={() => void handleDeleteSelectedBoard()}
          onClearSelection={clearSelection}
          onCategoryChange={onCategoryChange}
          onDateFromChange={onDateFromChange}
          onDateToChange={onDateToChange}
          onFavoritesOnlyChange={onFavoritesOnlyChange}
          onColorFamilyChange={onColorFamilyChange}
          onSortByChange={onSortByChange}
          onSortOrderChange={onSortOrderChange}
          onPageChange={changePage}
        />

        {importMessage ? (
          <div className="ue-inline-success" role="status">
            <span>{importMessage}</span>
            {importFolderRef && onOpenImportFolder ? (
              <button type="button" className="ue-secondary-action" onClick={() => {
                setDualFolderMode(false);
                setVariantMode(false);
                clearSelection();
                onOpenImportFolder(importFolderRef);
              }}>{t("galleryOpenImportFolder")}</button>
            ) : null}
          </div>
        ) : null}
        {error && (images.length > 0 || isTrashView || dualFolderMode || variantMode) ? <div className="ue-inline-error">{error}</div> : null}

        <ErrorBoundary name="GalleryMainStage">
        <Suspense fallback={<div className="ue-gallery-state"><div className="ue-loading-orb" /><p>{t("galleryLoading")}</p></div>}>
        {dualFolderMode && !isTrashView ? (
          <DualFolderWorkspace
            onExit={()=>{setDualFolderMode(false);clearSelection();}}
            context={context}
            initialFolder={selectedSubfolder}
            sortBy={sortBy}
            sortOrder={sortOrder}
            boards={boards}
            onOpenDetail={onOpenDetail}
            onSelectionChange={onSelectionChange}
            onVisibleImagesChange={onVisibleImagesChange}
            inspectorClearSignal={inspectorClearSignal}
            onOpenWorkflow={onOpenWorkflow}
            onMoveImages={onMoveImages}
            onDeleteImages={onDeleteImages}
            onUpdateImageState={handleUpdateImageStateWithConfirm}
            onCreateBoard={onCreateBoard}
            onUpdateBoardPins={onUpdateBoardPins}
          />
        ) : variantMode && !isTrashView && !selectedVariantGroup ? (
          <VariantGroupsView
            onExit={()=>{setVariantMode(false);clearSelection();}}
            groups={variantGroups}
            selectedType={variantType}
            status={variantStatus}
            loading={variantLoading}
            error={variantError}
            onTypeChange={setVariantType}
            onRefresh={() => void loadVariantGroups(true)}
            onOpenGroup={(group) => void openVariantGroup(group)}
          />
        ) : variantMode && !isTrashView && selectedVariantGroup ? (
          <>
            <div className="ue-variant-detail-head">
              <button
                className="ue-secondary-action"
                type="button"
                onClick={() => {
                  setSelectedVariantGroup(null);
                  setVariantImages([]);
                  clearSelection();
                  void loadVariantGroups();
                }}
              >
                <ChevronUp size={15} />
                <span>{t("variantBackToGroups")}</span>
              </button>
              <div className="ue-variant-detail-info">
                <span>{t(`variantType_${selectedVariantGroup.type}`)}</span>
                <strong>{selectedVariantGroup.title}</strong>
                {variantSelectionPlan.keeper ? (
                  <span className="ue-variant-keep-pill" title={variantSelectionPlan.keeper.filename}>
                    {t("variantRecommendedKeep", {
                      name: variantSelectionPlan.keeper.filename,
                      target: t(
                        (
                          {
                            pinned: "variantReasonPinned",
                            highest_res: "variantReasonHighestRes",
                            largest_file: "variantReasonLargestFile",
                            newest: "variantReasonNewest",
                          } satisfies Record<VariantKeepReason, string>
                        )[variantSelectionPlan.reason],
                      ),
                    })}
                  </span>
                ) : null}
              </div>
              <div className="ue-variant-detail-actions">
                <select
                  className="ue-variant-strategy-select"
                  aria-label={t("variantKeepStrategy")}
                  value={variantKeepStrategy}
                  onChange={(event) => setVariantKeepStrategy(event.target.value as VariantKeepStrategy)}
                >
                  <option value="smart">{t("variantKeepSmart")}</option>
                  <option value="largest">{t("variantKeepLargest")}</option>
                  <option value="newest">{t("variantKeepNewest")}</option>
                </select>
                <button
                  className="ue-secondary-action"
                  type="button"
                  disabled={variantSelectionPlan.redundantPaths.length === 0}
                  onClick={() => {
                    onSelectionChange(variantSelectionPlan.redundantPaths);
                    setSelectionMode(true);
                    if (variantSelectionPlan.protectedPinnedCount > 0) {
                      notify(t("variantPinnedProtected", { count: variantSelectionPlan.protectedPinnedCount }), "info");
                    }
                  }}
                >
                  <CheckSquare size={15} />
                  <span>{t("variantSelectRedundantCount", { count: variantSelectionPlan.redundantPaths.length })}</span>
                </button>
              </div>
            </div>
            {variantLoading && variantImages.length === 0 ? (
              <div className="ue-gallery-state">
                <div className="ue-loading-orb" />
                <p>{t("variantAnalyzing")}</p>
              </div>
            ) : (
              <GalleryMainContent
                images={activeImages}
                galleryViewMode={galleryViewMode}
                selectionMode={selectionMode}
                selectionEnabled={selectionEnabled}
                selectionBox={selectionBox}
                pageSelectedPaths={pageSelectedPaths}
                page={activePage}
                totalPages={activeTotalPages}
                total={activeTotal}
                effectiveColumns={effectiveColumns}
                highlightPath={locateTarget?.path}
                masonryLayout={masonryLayout}
                gridRef={gridRef}
                cardRefs={cardRefs}
                isDraggingSelectionRef={isDraggingSelectionRef}
                onOpenDetail={openActiveDetail}
                onOpenWorkflow={onOpenWorkflow}
                onUpdateImageState={handleUpdateImageStateWithConfirm}
                onBoardPickerPathsChange={setBoardPickerPaths}
                onImageSelectionClick={handleImageSelectionClick}
                onOpenContextMenu={handleOpenContextMenu}
                onSelectAllVisible={selectAllVisible}
                onPageChange={(nextPage) => void openVariantGroup(selectedVariantGroup, nextPage)}
                onPageJump={(formData) => {
                  const value = Number(formData.get("page") || 1);
                  void openVariantGroup(selectedVariantGroup, Number.isFinite(value) ? value : 1);
                }}
              />
            )}
          </>
        ) : isLoading && images.length === 0 ? (
          <div className="ue-gallery-state">
            <div className="ue-loading-orb" />
            <p>{t("galleryLoading")}</p>
          </div>
        ) : isTrashView ? (
          <TrashWorkspaceView
            busy={trashBusy}
            trashItems={trashItems}
            selectedCount={selectedCount}
            selectedTrashCount={selectedTrashItems.length}
            hasSelection={hasSelection}
            pageSelectedPaths={pageSelectedPaths}
            galleryViewMode={galleryViewMode}
            selectionEnabled={selectionEnabled}
            selectionBox={selectionBox}
            isDraggingSelectionRef={isDraggingSelectionRef}
            cardRefs={cardRefs}
            gridRef={gridRef}
            onSelectAllVisible={selectAllVisible}
            onClearSelection={clearSelection}
            onRestoreSelectedTrash={() => void handleRestoreSelectedTrash()}
            onPurgeSelectedTrash={() => void handlePurgeSelectedTrash()}
            onRestoreTrashItem={(id) => void onRestoreTrashItem(id)}
            onPurgeTrashItem={(id) => void onPurgeTrashItem(id)}
            onTrashContextMenu={handleTrashContextMenu}
            onImageSelectionClick={handleImageSelectionClick}
            onSelectionPointerDown={handleSelectionPointerDown}
            onSelectionPointerMove={handleSelectionPointerMove}
            onSelectionPointerEnd={handleSelectionPointerEnd}
          />
        ) : (
          <GalleryMainContent
            images={activeImages}
            emptyState={emptyState}
            galleryViewMode={galleryViewMode}
            selectionMode={selectionMode}
            selectionEnabled={selectionEnabled}
            selectionBox={selectionBox}
            pageSelectedPaths={pageSelectedPaths}
            page={activePage}
            totalPages={activeTotalPages}
            total={activeTotal}
            effectiveColumns={effectiveColumns}
            highlightPath={locateTarget?.path}
            masonryLayout={masonryLayout}
            gridRef={gridRef}
            cardRefs={cardRefs}
            isDraggingSelectionRef={isDraggingSelectionRef}
            onOpenDetail={openActiveDetail}
            onOpenWorkflow={onOpenWorkflow}
            onUpdateImageState={handleUpdateImageStateWithConfirm}
            onBoardPickerPathsChange={setBoardPickerPaths}
            onImageSelectionClick={handleImageSelectionClick}
            onOpenContextMenu={handleOpenContextMenu}
            onSelectAllVisible={selectAllVisible}
            onPageChange={changePage}
            onPageJump={handlePageJump}
          />
        )}
        </Suspense>
        </ErrorBoundary>

      </section>

      {dragActive ? (
        <div className="ue-drop-overlay">
          <div className="ue-drop-overlay-card">
            <h3>{t("galleryDropTitle")}</h3>
            <p>{t("galleryDropText")}</p>
          </div>
        </div>
      ) : null}

      <CategoryPickerModal
        open={showCategoryPicker}
        categories={context?.categories ?? []}
        selectedCategory={selectedCategory}
        onClose={() => setShowCategoryPicker(false)}
        onSelect={(category) => {
          onCategoryChange(category);
          changePage(1);
        }}
      />

      <BoardPickerModal
        open={boardPickerPaths.length > 0}
        boards={boards}
        selectedCount={boardPickerPaths.length}
        onClose={() => setBoardPickerPaths([])}
        onCreateBoard={onCreateBoard}
        onAddToBoard={handleAddToBoard}
      />

      {shareBoard ? <Suspense fallback={null}>
        <BoardShareModal open board={shareBoard} onClose={() => setShareBoardId("")} />
      </Suspense> : null}

      <GalleryContextMenu
        contextMenu={contextMenu}
        trashContextMenu={trashContextMenu}
        pageSelectedPaths={pageSelectedPaths}
        onCloseImageMenu={() => setContextMenu(null)}
        onCloseTrashMenu={() => setTrashContextMenu(null)}
        onInspectImage={openActiveDetail}
        onToggleSelect={(key) => handleImageSelectionClick(key, { ctrlKey: true, metaKey: false, shiftKey: false })}
        onTogglePin={handleTogglePin}
        onAddToBoard={setBoardPickerPaths}
        onOpenWorkflow={onOpenWorkflow}
        onApplyLoraStack={onApplyLoraStack}
        onOpenMetadata={setMetadataViewerImage}
        onCopyPositivePrompt={copyPositivePrompt}
        onCopyImageFile={copyImageFile}
        onCopyText={copyText}
        getAbsoluteImageUrl={getAbsoluteImageUrl}
        onDeleteImage={handleContextDelete}
        onBatchDelete={handleBatchDelete}
        onRestoreTrashItem={onRestoreTrashItem}
        onRestoreSelectedTrash={handleRestoreSelectedTrash}
        onPurgeTrashItem={onPurgeTrashItem}
        onPurgeSelectedTrash={handlePurgeSelectedTrash}
      />

      {metadataViewerImage ? (
        <ErrorBoundary name="MetadataViewerModal" onReset={() => setMetadataViewerImage(null)}>
          <Suspense fallback={null}>
            <MetadataViewerModal image={metadataViewerImage} onClose={() => setMetadataViewerImage(null)} />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {showImageSearch && !isTrashView ? <ErrorBoundary name="ImageSearchModal" onReset={closeImageSearch}><Suspense fallback={null}><ImageSearchModal initialFile={imageSearchFile} initialImage={imageSearchSource} onClose={closeImageSearch} onOpenDetail={onOpenDetail}
        suspended={imageDetailOpen || searchLocated}
        onLocate={(image) => {
          locateController.current?.abort();
          const controller = new AbortController(); locateController.current = controller;
          void (async () => {
            try {
              let target;
              let legacy = false;
              try { target = await galleryApi.locateImage(image, PAGE_SIZE, sortBy, sortOrder, controller.signal); }
              catch (error) {
                if (!(error instanceof ApiRequestError) || ![404, 405].includes(error.status)) throw error;
                // A missing route has no JSON gallery error. An unavailable
                // resource on a new server must not be disguised as success.
                if (error.details && typeof error.details === "object") throw error;
                const relative = image.source_relative_path || image.relative_path.replace(/^[^:]+::/, "");
                target = { subfolder: `${image.source_id || "default_output"}::${relative.includes("/") ? relative.slice(0, relative.lastIndexOf("/")) : ""}`, page: 1, index: 0, relative_path: image.relative_path };
                legacy = true;
                notify(t("imageSearchLegacyLocate"), "info");
              }
              if (controller.signal.aborted) return;
              const previousScroll = document.querySelector<HTMLElement>(".ue-main-shell")?.scrollTop ?? 0;
              returnFromLocate.current = () => {
                onOpenImportFolder?.(selectedSubfolder); onPageChange(page);
                onCategoryChange(selectedCategory); onBoardChange(selectedBoardId); onFavoritesOnlyChange(favoritesOnly);
                onDateFromChange(dateFrom); onDateToChange(dateTo); onColorFamilyChange(selectedColorFamily); onSearchChange?.(searchValue || "");
                onSortByChange(sortBy); onSortOrderChange(sortOrder); setDualFolderMode(dualFolderMode); setVariantMode(variantMode);
                setReturnScroll({ folder: selectedSubfolder, page, query: searchValue || "", top: previousScroll });
              };
              setDualFolderMode(false); setVariantMode(false); clearSelection();
              onCategoryChange(""); onBoardChange(""); onFavoritesOnlyChange(false);
              onDateFromChange(""); onDateToChange(""); onColorFamilyChange(""); onSearchChange?.(legacy ? image.filename : "");
              onOpenImportFolder?.(target.subfolder); onPageChange(target.page);
              setLocateTarget({ path: target.relative_path, index: target.index }); setSearchLocated(true);
            } catch (error) { if (!controller.signal.aborted) notify(error instanceof Error ? error.message : t("imageSearchLocateFailed"), "error"); }
          })();
        }} /></Suspense></ErrorBoundary> : null}
      {showBackToTop ? (
        <button
          className="ue-scrolltop-btn"
          onClick={handleScrollToTop}
          aria-label={t("galleryBackToTop")}
          title={t("galleryBackToTop")}
        >
          <ChevronUp size={18} />
        </button>
      ) : null}
    </div>
  );
};
