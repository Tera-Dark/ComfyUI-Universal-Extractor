import { memo, useCallback, type FormEvent, type MouseEvent, type MutableRefObject, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  Eye,
  MoreHorizontal,
  FolderPlus,
  Image as ImageIcon,
  Pin,
  Send,
  Square,
} from "lucide-react";

import { useI18n } from "../../i18n/I18nProvider";
import type { ImageRecord } from "../../types/universal-gallery";
import { formatCompactDate, formatFileSize, formatPreciseDateTime } from "../../utils/formatters";
import { GalleryCardImage } from "./GalleryCardImage";
import { getGalleryImageUrl } from "./galleryImagePrefetch";
import type { SelectionBoxState } from "./gallerySelectionModel";
import type { ContentViewMode } from "./galleryWorkspaceModel";
import { getMasonryImageHeightRatio, type VirtualMasonryItem } from "./useVirtualMasonry";

interface MasonryLayout {
  items: VirtualMasonryItem[];
  totalHeight: number;
  measureElement: (element: HTMLElement | null) => void;
}

interface GalleryMainContentProps {
  highlightPath?: string;
  images: ImageRecord[];
  emptyState?: { title: string; description: string; actionLabel?: string; onAction?: () => void };
  galleryViewMode: ContentViewMode;
  selectionMode: boolean;
  selectionEnabled: boolean;
  selectionBox: SelectionBoxState | null;
  pageSelectedPaths: string[];
  page: number;
  totalPages: number;
  total: number;
  effectiveColumns: number;
  masonryLayout: MasonryLayout;
  gridRef: RefObject<HTMLDivElement | null>;
  cardRefs: MutableRefObject<Record<string, HTMLElement | null>>;
  isDraggingSelectionRef: MutableRefObject<boolean>;
  onOpenDetail: (image: ImageRecord) => void;
  onOpenWorkflow: (image: ImageRecord) => Promise<void>;
  onUpdateImageState: (relativePath: string, updates: Record<string, unknown>) => Promise<void>;
  onBoardPickerPathsChange: (relativePaths: string[]) => void;
  onImageSelectionClick: (
    relativePath: string,
    event?: Pick<MouseEvent, "shiftKey" | "ctrlKey" | "metaKey">,
  ) => void;
  onOpenContextMenu: (event: MouseEvent, image: ImageRecord) => void;
  onSelectAllVisible: () => void;
  onPageChange: (page: number) => void;
  onPageJump: (formData: FormData) => void;
}

const assignCardElement = (
  cardRefs: MutableRefObject<Record<string, HTMLElement | null>>,
  relativePath: string,
  element: HTMLElement | null,
) => {
  cardRefs.current[relativePath] = element;
};

interface VirtualMasonryCardProps {
  image: ImageRecord;
  index: number;
  top: number;
  left: number;
  width: number;
  lane: number;
  height?: number;
  mediaRatio?: number;
  selected: boolean;
  located: boolean;
  priority: boolean;
  selectionMode: boolean;
  locale: string;
  registerCardElement: (relativePath: string, element: HTMLElement | null) => void;
  isDraggingSelectionRef: MutableRefObject<boolean>;
  onOpenDetail: (image: ImageRecord) => void;
  onOpenWorkflow: (image: ImageRecord) => Promise<void>;
  onUpdateImageState: (relativePath: string, updates: Record<string, unknown>) => Promise<void>;
  onImageSelectionClick: (
    relativePath: string,
    event?: Pick<MouseEvent, "shiftKey" | "ctrlKey" | "metaKey">,
  ) => void;
  onOpenContextMenu: (event: MouseEvent, image: ImageRecord) => void;
}

const VirtualMasonryCard = memo(({
  image,
  index,
  top,
  left,
  width,
  lane,
  height,
  mediaRatio,
  selected,
  located,
  priority,
  selectionMode,
  locale,
  registerCardElement,
  isDraggingSelectionRef,
  onOpenDetail,
  onOpenWorkflow,
  onUpdateImageState,
  onImageSelectionClick,
  onOpenContextMenu,
}: VirtualMasonryCardProps) => {
  const { t } = useI18n();

  // Stable ref callback per image path: never detaches/re-measures on scroll frames.
  const bindCardRef = useCallback((element: HTMLElement | null) => {
    registerCardElement(image.relative_path, element);
  }, [image.relative_path, registerCardElement]);

  const handleOpen = useCallback((nextImage: ImageRecord, event: MouseEvent<HTMLElement>) => {
    if (selectionMode) {
      onImageSelectionClick(nextImage.relative_path, event);
      return;
    }
    if (isDraggingSelectionRef.current) {
      return;
    }
    onOpenDetail(nextImage);
  }, [isDraggingSelectionRef, onImageSelectionClick, onOpenDetail, selectionMode]);

  const imgWidth = Number(image.width ?? 0);
  const imgHeight = Number(image.height ?? 0);
  const resolution = imgWidth > 0 && imgHeight > 0 ? `${imgWidth} × ${imgHeight}` : "";
  const mediaAspectStyle = { aspectRatio: `1 / ${mediaRatio ?? getMasonryImageHeightRatio(image)}` };
  const roundedLeft = Math.round(left);
  const roundedTop = Math.round(top);

  return (
    <article
      className={`ue-gallery-card ${selected ? "is-selected" : ""} ${located ? "is-located" : ""}`}
      data-tour-id={index === 0 ? "gallery-card" : undefined}
      data-index={index}
      data-lane={lane}
      style={{
        top: 0,
        left: 0,
        transform: `translate3d(${roundedLeft}px, ${roundedTop}px, 0)`,
        width: `${width}px`,
        height: height === undefined ? undefined : `${height}px`,
      }}
      onContextMenu={(event) => onOpenContextMenu(event, image)}
      ref={bindCardRef}
    >
      <div className="ue-gallery-media" style={mediaAspectStyle}>
        <GalleryCardImage
          image={image}
          priority={priority}
          onOpenDetail={handleOpen}
        />

        <button
          className={`ue-select-btn ${selected ? "active" : ""} ${selectionMode ? "is-selecting" : ""}`}
          onClick={(event) => {
            event.stopPropagation();
            onImageSelectionClick(image.relative_path, event);
          }}
          aria-label={selected ? t("galleryDeselectImage") : t("gallerySelectImage")}
          title={selected ? t("galleryDeselectImage") : t("gallerySelectImage")}
        >
          {selected ? <CheckSquare size={13} /> : <Square size={13} />}
        </button>

        <div className={`ue-gallery-actions ${selectionMode ? "is-selecting" : ""}`}>
          <button
            className="ue-send-btn"
            data-tour-id={index === 0 ? "gallery-workflow" : undefined}
            onClick={(event) => {
              event.stopPropagation();
              void onOpenWorkflow(image);
            }}
            aria-label={t("modalOpenWorkflow")}
            title={t("modalOpenWorkflow")}
          >
            <Send size={13} />
          </button>

          <button
            className="ue-board-btn"
            onClick={(event) => {
              event.stopPropagation();
              onOpenContextMenu(event, image);
            }}
            aria-label={t("moreActions")}
            title={t("moreActions")}
          >
            <MoreHorizontal size={13} />
          </button>

          <button
            className={`ue-pin-btn ${image.pinned ? "active" : ""}`}
            onClick={(event) => {
              event.stopPropagation();
              void onUpdateImageState(image.relative_path, { pinned: !image.pinned });
            }}
            aria-label={image.pinned ? t("galleryUnpin") : t("galleryPin")}
            title={image.pinned ? t("galleryUnpin") : t("galleryPin")}
          >
            <Pin size={13} fill={image.pinned ? "currentColor" : "none"} />
          </button>
        </div>
      </div>

      <button
        className="ue-gallery-body"
        onClick={(event) => handleOpen(image, event)}
      >
        <span className="ue-gallery-title" title={image.title || image.filename}>
          {image.title || image.filename}
        </span>
        <span className="ue-gallery-meta">
          <span>{formatCompactDate(image.created_at, locale)}</span>
          <i aria-hidden="true">·</i>
          <span>{formatFileSize(image.size)}</span>
          {resolution ? (
            <>
              <i aria-hidden="true">·</i>
              <span className="ue-gallery-resolution-chip">{resolution}</span>
            </>
          ) : null}
          {image.category ? <span className="ue-gallery-category-chip" title={image.category}>{image.category}</span> : null}
        </span>
      </button>
    </article>
  );
});

VirtualMasonryCard.displayName = "VirtualMasonryCard";

const SelectionBoxOverlay = ({ selectionEnabled, selectionBox }: { selectionEnabled: boolean; selectionBox: SelectionBoxState | null }) => {
  if (!selectionEnabled || !selectionBox || typeof document === "undefined") {
    return null;
  }

  return createPortal(
    <div
      className="ue-selection-box"
      style={{
        left: Math.min(selectionBox.startX, selectionBox.currentX),
        top: Math.max(56, Math.min(selectionBox.startY - (selectionBox.scrollDelta ?? 0), selectionBox.currentY)),
        width: Math.abs(selectionBox.currentX - selectionBox.startX),
        height: Math.max(0, Math.min(window.innerHeight, Math.max(selectionBox.startY - (selectionBox.scrollDelta ?? 0), selectionBox.currentY)) - Math.max(56, Math.min(selectionBox.startY - (selectionBox.scrollDelta ?? 0), selectionBox.currentY))),
      }}
    />,
    document.body,
  );
};

export const GalleryMainContent = ({
  images,
  highlightPath,
  emptyState,
  galleryViewMode,
  selectionMode,
  selectionEnabled,
  selectionBox,
  pageSelectedPaths,
  page,
  totalPages,
  total,
  effectiveColumns,
  masonryLayout,
  gridRef,
  cardRefs,
  isDraggingSelectionRef,
  onOpenDetail,
  onOpenWorkflow,
  onUpdateImageState,
  onBoardPickerPathsChange,
  onImageSelectionClick,
  onOpenContextMenu,
  onSelectAllVisible,
  onPageChange,
  onPageJump,
}: GalleryMainContentProps) => {
  const { t, locale } = useI18n();

  const registerCardElement = useCallback((relativePath: string, element: HTMLElement | null) => {
    assignCardElement(cardRefs, relativePath, element);
  }, [cardRefs]);

  const openBoardPickerForImage = (image: ImageRecord, selected: boolean) => {
    if (selected && pageSelectedPaths.length > 1) {
      onBoardPickerPathsChange(pageSelectedPaths);
      return;
    }
    onBoardPickerPathsChange([image.relative_path]);
  };

  const handlePageJumpSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onPageJump(new FormData(event.currentTarget));
  };

  if (images.length === 0) {
    return (
      <div className="ue-gallery-state ue-gallery-state--empty">
        <ImageIcon size={44} strokeWidth={1.2} />
        <div>
          <h3>{emptyState?.title || t("galleryEmptyTitle")}</h3>
          <p>{emptyState?.description || t("galleryEmptyText")}</p>
          {emptyState?.onAction && emptyState.actionLabel ? (
            <button className="ue-secondary-action" type="button" onClick={emptyState.onAction}>{emptyState.actionLabel}</button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <>
      {galleryViewMode === "list" ? (
        <div
          className="ue-gallery-selection-surface"
        >
          <div
            ref={gridRef}
            className="ue-gallery-list ue-gallery-list--selectable"
          >
            {images.map((image, index) => {
              const selected = pageSelectedPaths.includes(image.relative_path);

              return (
                <article
                  key={image.relative_path}
                  data-tour-id={index === 0 ? "gallery-card" : undefined}
                  ref={(element) => {
                    cardRefs.current[image.relative_path] = element;
                  }}
                  className={`ue-gallery-list-row ${selected ? "is-selected" : ""} ${highlightPath === image.relative_path ? "is-located" : ""}`}
                  onContextMenu={(event) => onOpenContextMenu(event, image)}
                  onClick={(event) => {
                    if (selectionMode) {
                      onImageSelectionClick(image.relative_path, event);
                      return;
                    }
                    if (isDraggingSelectionRef.current) {
                      return;
                    }
                    onOpenDetail(image);
                  }}
                >
                  <button
                    className={`ue-trash-card-check ${selected ? "active" : ""}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onImageSelectionClick(image.relative_path, event);
                    }}
                    aria-label={selected ? t("galleryDeselectImage") : t("gallerySelectImage")}
                    title={selected ? t("galleryDeselectImage") : t("gallerySelectImage")}
                  >
                    {selected ? <CheckSquare size={14} /> : <Square size={14} />}
                  </button>
                  <button
                    className="ue-gallery-list-thumb"
                    onClick={(event) => {
                      event.stopPropagation();
                      if (selectionMode) {
                        onImageSelectionClick(image.relative_path, event);
                        return;
                      }
                      onOpenDetail(image);
                    }}
                    aria-label={t("galleryInspect")}
                    title={t("galleryInspect")}
                  >
                    <img src={getGalleryImageUrl(image)} alt={image.title || image.filename} loading="lazy" decoding="async" />
                  </button>
                  <div className="ue-gallery-list-main">
                    <div className="ue-gallery-list-heading">
                      <h3 title={image.title || image.filename}>{image.title || image.filename}</h3>
                      {image.category ? <span>{image.category}</span> : null}
                    </div>
                    <p title={image.relative_path}>{image.relative_path}</p>
                    <div className="ue-gallery-list-meta">
                      <span>{formatPreciseDateTime(image.created_at, locale)}</span>
                      <span>{formatFileSize(image.size)}</span>
                      {image.width && image.height ? <span>{`${image.width} x ${image.height}`}</span> : null}
                      {image.pinned ? <span>{t("galleryPin")}</span> : null}
                    </div>
                  </div>
                  <div className="ue-gallery-list-actions">
                    <button
                      className="ue-icon-action"
                      data-tour-id={index === 0 ? "gallery-workflow" : undefined}
                      onClick={(event) => {
                        event.stopPropagation();
                        void onOpenWorkflow(image);
                      }}
                      aria-label={t("modalOpenWorkflow")}
                      title={t("modalOpenWorkflow")}
                    >
                      <Send size={14} />
                    </button>
                    <button
                      className="ue-icon-action"
                      onClick={(event) => {
                        event.stopPropagation();
                        onOpenDetail(image);
                      }}
                      aria-label={t("galleryInspect")}
                      title={t("galleryInspect")}
                    >
                      <Eye size={14} />
                    </button>
                    <button
                      className="ue-icon-action"
                      onClick={(event) => {
                        event.stopPropagation();
                        openBoardPickerForImage(image, selected);
                      }}
                      aria-label={t("bulkAddToBoard")}
                      title={t("bulkAddToBoard")}
                    >
                      <FolderPlus size={14} />
                    </button>
                    <button
                      className={`ue-icon-action ${image.pinned ? "ue-icon-action--accent" : ""}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        void onUpdateImageState(image.relative_path, { pinned: !image.pinned });
                      }}
                      aria-label={image.pinned ? t("galleryUnpin") : t("galleryPin")}
                      title={image.pinned ? t("galleryUnpin") : t("galleryPin")}
                    >
                      <Pin size={14} fill={image.pinned ? "currentColor" : "none"} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
          <SelectionBoxOverlay selectionEnabled={selectionEnabled} selectionBox={selectionBox} />
        </div>
      ) : (
        <div
          className="ue-gallery-selection-surface"
        >
          <div
            ref={gridRef}
            className="ue-gallery-grid ue-gallery-grid--virtual"
            style={{ height: `${masonryLayout.totalHeight}px` }}
          >
            {masonryLayout.items.map(({ image, index, top, left, width, lane, height, mediaRatio }) => (
              <VirtualMasonryCard
                key={image.relative_path}
                image={image}
                index={index}
                top={top}
                left={left}
                width={width}
                lane={lane}
                height={height}
                mediaRatio={mediaRatio}
                selected={pageSelectedPaths.includes(image.relative_path)}
                located={highlightPath === image.relative_path}
                priority={index < effectiveColumns * 2}
                selectionMode={selectionMode}
                locale={locale}
                registerCardElement={registerCardElement}
                isDraggingSelectionRef={isDraggingSelectionRef}
                onOpenDetail={onOpenDetail}
                onOpenWorkflow={onOpenWorkflow}
                onUpdateImageState={onUpdateImageState}
                onImageSelectionClick={onImageSelectionClick}
                onOpenContextMenu={onOpenContextMenu}
              />
            ))}
          </div>
          <SelectionBoxOverlay selectionEnabled={selectionEnabled} selectionBox={selectionBox} />
        </div>
      )}

      <div className="ue-pagination">
        <div className="ue-pagination-meta">
          <span>{t("galleryPage", { page, totalPages })}</span>
          <i aria-hidden="true">/</i>
          <span>
            {total} {t("galleryStatsTotal")}
          </span>
        </div>

        <div className="ue-pagination-actions">
          {selectionMode ? (
            <button aria-label={t("bulkSelectVisible")} title={t("bulkSelectVisible")} onClick={onSelectAllVisible}>
              <CheckSquare size={14} />
            </button>
          ) : null}
          <button disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label={t("galleryPrevious")} title={t("galleryPrevious")}>
            <ChevronLeft size={14} />
          </button>
          <button disabled={page >= totalPages} onClick={() => onPageChange(page + 1)} aria-label={t("galleryNext")} title={t("galleryNext")}>
            <ChevronRight size={14} />
          </button>
          <form key={page} className="ue-pagination-jump" onSubmit={handlePageJumpSubmit}>
            <label className="ue-select-field ue-pagination-jump-field">
              <span>{t("galleryJumpTo")}</span>
              <input name="page" type="number" min={1} max={totalPages} defaultValue={page} aria-label={t("galleryJumpTo")} />
            </label>
            <button type="submit" aria-label={t("galleryJump")} title={t("galleryJump")}>
              <CornerDownRight size={14} />
            </button>
          </form>
        </div>
      </div>
    </>
  );
};
