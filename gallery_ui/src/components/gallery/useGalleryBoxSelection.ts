import { useCallback, useEffect, useRef, useState } from "react";
import type { ImageRecord } from "../../types/universal-gallery";
import {
  dedupeVisibleSelection,
  getIntersectingSelectionKeys,
  type RectLike,
  type SelectionBoxState,
} from "./gallerySelectionModel";

const SELECTION_AUTO_SCROLL_EDGE_PX = 72;
const SELECTION_AUTO_SCROLL_MAX_STEP_PX = 30;

interface UseGalleryBoxSelectionOptions {
  selectionEnabled: boolean;
  isTrashView: boolean;
  galleryViewMode: "grid" | "list";
  activeImages: ImageRecord[];
  trashItems: { id: string }[];
  visibleSelectionPaths: string[];
  pageSelectedPaths: string[];
  imageIndexByPath: Map<string, number>;
  gridWidth: number;
  scrollElement: HTMLElement | null;
  gridRef: React.RefObject<HTMLDivElement | null>;
  galleryWorkspaceRef: React.RefObject<HTMLElement | null>;
  scrollContainerRef: React.RefObject<HTMLElement | null>;
  cardRefs: React.RefObject<Record<string, HTMLElement | null>>;
  getMasonryItemLayoutRef: React.RefObject<(index: number) => { left: number; top: number; width: number; height: number } | null>;
  setSelection: (paths: string[]) => void;
}

export function useGalleryBoxSelection({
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
}: UseGalleryBoxSelectionOptions) {
  const [selectionBox, setSelectionBox] = useState<SelectionBoxState | null>(null);
  const [selectionFrozenGridWidth, setSelectionFrozenGridWidth] = useState(0);
  const isDraggingSelectionRef = useRef(false);
  const selectionDragResetTimerRef = useRef<number | null>(null);
  const selectionBoxBasePathsRef = useRef<string[]>([]);
  const selectionBoxAccumulatedPathsRef = useRef<string[]>([]);
  const selectionBoxCardRectsRef = useRef<Record<string, RectLike>>({});
  const selectionBoxStartScrollTopRef = useRef(0);
  const selectionBoxAppendRef = useRef(false);

  const getEstimatedGridCardRect = useCallback((relativePath: string): RectLike | null => {
    if (isTrashView || galleryViewMode !== "grid") {
      return null;
    }
    const index = imageIndexByPath.get(relativePath);
    if (index === undefined || !gridRef.current) {
      return null;
    }

    const layout = getMasonryItemLayoutRef.current(index);
    if (!layout) return null;
    const gridRect = gridRef.current.getBoundingClientRect();
    const left = gridRect.left + layout.left;
    const top = gridRect.top + layout.top;

    return {
      left,
      right: left + layout.width,
      top,
      bottom: top + layout.height,
    };
  }, [galleryViewMode, getMasonryItemLayoutRef, gridRef, imageIndexByPath, isTrashView]);

  const updateSelectionFromBox = useCallback((box: SelectionBoxState) => {
    const selectionKeys = isTrashView
      ? trashItems.map((item) => ({ key: item.id }))
      : activeImages.map((image) => ({ key: image.relative_path }));
    const scrollDelta = (scrollContainerRef.current?.scrollTop ?? 0) - selectionBoxStartScrollTopRef.current;

    const intersectedPaths = getIntersectingSelectionKeys({
      selectionBox: box,
      keys: selectionKeys.map((item) => item.key),
      scrollDelta,
      getRect: (key) =>
        selectionBoxCardRectsRef.current[key] ??
        cardRefs.current[key]?.getBoundingClientRect() ??
        getEstimatedGridCardRect(key),
    });

    setSelectionBox((current) => (current && current.scrollDelta !== scrollDelta ? { ...current, scrollDelta } : current));
    setSelection(
      selectionBoxAppendRef.current
        ? dedupeVisibleSelection([...selectionBoxBasePathsRef.current, ...intersectedPaths], visibleSelectionPaths)
        : intersectedPaths,
    );
  }, [activeImages, cardRefs, getEstimatedGridCardRect, isTrashView, scrollContainerRef, setSelection, trashItems, visibleSelectionPaths]);

  useEffect(() => {
    if (selectionEnabled) {
      return;
    }
    setSelectionBox(null);
    isDraggingSelectionRef.current = false;
    selectionBoxBasePathsRef.current = [];
    selectionBoxAccumulatedPathsRef.current = [];
    selectionBoxCardRectsRef.current = {};
    selectionBoxStartScrollTopRef.current = 0;
    setSelectionFrozenGridWidth(0);
    selectionBoxAppendRef.current = false;
  }, [selectionEnabled]);

  useEffect(() => () => {
    if (selectionDragResetTimerRef.current !== null) {
      window.clearTimeout(selectionDragResetTimerRef.current);
    }
  }, []);

  const handleSelectionPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!selectionEnabled || event.button !== 0 || event.pointerType === "touch") {
      return;
    }

    const target = event.target as HTMLElement;
    if (target.closest("button, input, select, textarea, a, label, .ue-filter-bar")) {
      return;
    }

    isDraggingSelectionRef.current = false;
    if (selectionDragResetTimerRef.current !== null) {
      window.clearTimeout(selectionDragResetTimerRef.current);
      selectionDragResetTimerRef.current = null;
    }
    selectionBoxBasePathsRef.current = pageSelectedPaths;
    selectionBoxAccumulatedPathsRef.current = [];
    selectionBoxCardRectsRef.current = Object.fromEntries(
      visibleSelectionPaths
        .map((path) => {
          const rect = cardRefs.current[path]?.getBoundingClientRect() ?? getEstimatedGridCardRect(path);
          return rect ? [path, rect] : null;
        })
        .filter((entry): entry is [string, RectLike] => entry !== null),
    );
    setSelectionFrozenGridWidth(gridRef.current?.getBoundingClientRect().width || gridWidth);
    selectionBoxStartScrollTopRef.current = scrollContainerRef.current?.scrollTop ?? 0;
    selectionBoxAppendRef.current = event.ctrlKey || event.metaKey;
    setSelectionBox({
      startX: event.clientX,
      startY: event.clientY,
      currentX: event.clientX,
      currentY: event.clientY,
    });
  }, [cardRefs, getEstimatedGridCardRect, gridRef, gridWidth, pageSelectedPaths, scrollContainerRef, selectionEnabled, visibleSelectionPaths]);

  const handleSelectionPointerMove = useCallback((event: React.PointerEvent<HTMLElement>) => {
    if (!selectionEnabled || !selectionBox) {
      return;
    }

    const bounds = scrollContainerRef.current?.getBoundingClientRect();
    const nextBox = {
      ...selectionBox,
      currentX: bounds && bounds.width > 0 ? Math.max(bounds.left, Math.min(event.clientX, bounds.right)) : event.clientX,
      currentY: bounds && bounds.height > 0 ? Math.max(Math.max(60, bounds.top), Math.min(event.clientY, Math.min(window.innerHeight, bounds.bottom))) : event.clientY,
    };
    const shouldStartDrag =
      Math.abs(nextBox.currentX - nextBox.startX) > 6 ||
      Math.abs(nextBox.currentY - nextBox.startY) > 6;

    if (shouldStartDrag && !isDraggingSelectionRef.current) {
      isDraggingSelectionRef.current = true;
      scrollContainerRef.current?.setPointerCapture?.(event.pointerId);
    }
    setSelectionBox(nextBox);
    if (isDraggingSelectionRef.current) {
      updateSelectionFromBox(nextBox);
    }
  }, [scrollContainerRef, selectionBox, selectionEnabled, updateSelectionFromBox]);

  const handleSelectionPointerEnd = useCallback((event?: React.PointerEvent<HTMLElement>) => {
    if (!selectionBox) {
      return;
    }

    if (
      typeof event?.currentTarget.hasPointerCapture === "function" &&
      typeof event.currentTarget.releasePointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (!isDraggingSelectionRef.current) {
      setSelectionBox(null);
      selectionBoxBasePathsRef.current = [];
      selectionBoxAccumulatedPathsRef.current = [];
      selectionBoxCardRectsRef.current = {};
      selectionBoxStartScrollTopRef.current = 0;
      setSelectionFrozenGridWidth(0);
      selectionBoxAppendRef.current = false;
      return;
    }

    setSelectionBox(null);
    selectionBoxBasePathsRef.current = [];
    selectionBoxAccumulatedPathsRef.current = [];
    selectionBoxCardRectsRef.current = {};
    selectionBoxStartScrollTopRef.current = 0;
    setSelectionFrozenGridWidth(0);
    selectionBoxAppendRef.current = false;
    selectionDragResetTimerRef.current = window.setTimeout(() => {
      isDraggingSelectionRef.current = false;
      selectionDragResetTimerRef.current = null;
    }, 160);
  }, [selectionBox]);

  useEffect(() => {
    if (!scrollElement || !selectionBox) {
      return;
    }

    let frame = 0;
    const handleSelectionScroll = () => {
      if (!isDraggingSelectionRef.current) {
        return;
      }
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        updateSelectionFromBox(selectionBox);
      });
    };

    scrollElement.addEventListener("scroll", handleSelectionScroll, { passive: true });
    return () => {
      if (frame) {
        window.cancelAnimationFrame(frame);
      }
      scrollElement.removeEventListener("scroll", handleSelectionScroll);
    };
  }, [scrollElement, selectionBox, updateSelectionFromBox]);

  useEffect(() => {
    if (!scrollElement || !selectionBox) {
      return;
    }

    let frame = 0;
    const tick = () => {
      frame = window.requestAnimationFrame(tick);
      if (!isDraggingSelectionRef.current) {
        return;
      }

      const bounds = scrollElement.getBoundingClientRect();
      const rect = { top: Math.max(60, bounds.top), bottom: Math.min(window.innerHeight, bounds.bottom) };
      const maxScroll = Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight);
      if (maxScroll <= 0) {
        return;
      }

      let delta = 0;
      if (selectionBox.currentY > rect.bottom - SELECTION_AUTO_SCROLL_EDGE_PX) {
        const distanceIntoEdge = SELECTION_AUTO_SCROLL_EDGE_PX - (rect.bottom - selectionBox.currentY);
        delta = Math.ceil(Math.min(1, distanceIntoEdge / SELECTION_AUTO_SCROLL_EDGE_PX) * SELECTION_AUTO_SCROLL_MAX_STEP_PX);
      } else if (selectionBox.currentY < rect.top + SELECTION_AUTO_SCROLL_EDGE_PX) {
        const distanceIntoEdge = SELECTION_AUTO_SCROLL_EDGE_PX - (selectionBox.currentY - rect.top);
        delta = -Math.ceil(Math.min(1, distanceIntoEdge / SELECTION_AUTO_SCROLL_EDGE_PX) * SELECTION_AUTO_SCROLL_MAX_STEP_PX);
      }

      if (delta === 0) {
        return;
      }

      const nextScrollTop = Math.min(maxScroll, Math.max(0, scrollElement.scrollTop + delta));
      if (nextScrollTop === scrollElement.scrollTop) {
        return;
      }
      scrollElement.scrollTop = nextScrollTop;
      updateSelectionFromBox(selectionBox);
    };

    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [scrollElement, selectionBox, updateSelectionFromBox]);

  useEffect(() => {
    if (!selectionEnabled || !scrollElement) {
      return;
    }

    const handleMainPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && galleryWorkspaceRef.current?.contains(target)) {
        return;
      }
      handleSelectionPointerDown(event as unknown as React.PointerEvent<HTMLElement>);
    };

    const handleMainPointerMove = (event: PointerEvent) => {
      handleSelectionPointerMove(event as unknown as React.PointerEvent<HTMLElement>);
    };

    const handleMainPointerEnd = (event: PointerEvent) => {
      handleSelectionPointerEnd(event as unknown as React.PointerEvent<HTMLElement>);
    };

    const cancel = () => {
      isDraggingSelectionRef.current = false;
      setSelectionBox(null);
      setSelectionFrozenGridWidth(0);
      selectionBoxCardRectsRef.current = {};
      selectionBoxBasePathsRef.current = [];
      selectionBoxAccumulatedPathsRef.current = [];
      selectionBoxAppendRef.current = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    window.addEventListener("keydown", escape, true);
    scrollElement.addEventListener("lostpointercapture", cancel);
    scrollElement.addEventListener("pointerdown", handleMainPointerDown);
    scrollElement.addEventListener("pointermove", handleMainPointerMove);
    scrollElement.addEventListener("pointerup", handleMainPointerEnd);
    scrollElement.addEventListener("pointercancel", handleMainPointerEnd);

    return () => {
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      window.removeEventListener("keydown", escape, true);
      scrollElement.removeEventListener("lostpointercapture", cancel);
      scrollElement.removeEventListener("pointerdown", handleMainPointerDown);
      scrollElement.removeEventListener("pointermove", handleMainPointerMove);
      scrollElement.removeEventListener("pointerup", handleMainPointerEnd);
      scrollElement.removeEventListener("pointercancel", handleMainPointerEnd);
    };
  }, [galleryWorkspaceRef, handleSelectionPointerDown, handleSelectionPointerEnd, handleSelectionPointerMove, scrollElement, selectionEnabled]);

  return {
    selectionBox,
    selectionFrozenGridWidth,
    isDraggingSelectionRef,
    handleSelectionPointerDown,
    handleSelectionPointerMove,
    handleSelectionPointerEnd,
  };
}
