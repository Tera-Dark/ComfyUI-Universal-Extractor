import {
  CheckSquare,
  ClipboardCopy,
  ExternalLink,
  FileJson,
  Folder as FolderIcon,
  FolderPlus,
  Image as ImageIcon,
  Layers,
  Pin,
  RotateCcw,
  Send,
  Square,
  Tag,
  Trash2,
} from "lucide-react";
import { useI18n } from "../../i18n/I18nProvider";
import type { ImageRecord, TrashItem } from "../../types/universal-gallery";
import { formatFileSize } from "../../utils/formatters";
import { FloatingLayerPortal } from "../../utils/interaction";

export interface ImageContextMenuState {
  image: ImageRecord;
  x: number;
  y: number;
}

export interface TrashContextMenuState {
  item: TrashItem;
  x: number;
  y: number;
}

interface GalleryContextMenuProps {
  contextMenu: ImageContextMenuState | null;
  trashContextMenu: TrashContextMenuState | null;
  pageSelectedPaths: string[];
  onCloseImageMenu: () => void;
  onCloseTrashMenu: () => void;
  onInspectImage: (image: ImageRecord) => void;
  onToggleSelect: (key: string) => void;
  onTogglePin: (image: ImageRecord) => Promise<void>;
  onAddToBoard: (paths: string[]) => void;
  onOpenWorkflow: (image: ImageRecord) => Promise<void>;
  onApplyLoraStack: (image: ImageRecord) => Promise<void>;
  onOpenMetadata: (image: ImageRecord) => void;
  onCopyPositivePrompt: (image: ImageRecord) => Promise<void>;
  onCopyImageFile: (image: ImageRecord) => Promise<void>;
  onCopyText: (value: string, successMessage: string) => Promise<void>;
  getAbsoluteImageUrl: (image: ImageRecord) => string;
  onDeleteImage: (image: ImageRecord) => Promise<void>;
  onBatchDelete: () => Promise<void>;
  onRestoreTrashItem: (id: string) => Promise<void>;
  onRestoreSelectedTrash: () => Promise<void>;
  onPurgeTrashItem: (id: string) => Promise<void>;
  onPurgeSelectedTrash: () => Promise<void>;
}

export function GalleryContextMenu({
  contextMenu,
  trashContextMenu,
  pageSelectedPaths,
  onCloseImageMenu,
  onCloseTrashMenu,
  onInspectImage,
  onToggleSelect,
  onTogglePin,
  onAddToBoard,
  onOpenWorkflow,
  onApplyLoraStack,
  onOpenMetadata,
  onCopyPositivePrompt,
  onCopyImageFile,
  onCopyText,
  getAbsoluteImageUrl,
  onDeleteImage,
  onBatchDelete,
  onRestoreTrashItem,
  onRestoreSelectedTrash,
  onPurgeTrashItem,
  onPurgeSelectedTrash,
}: GalleryContextMenuProps) {
  const { t } = useI18n();

  return (
    <>
      {contextMenu ? (
        <FloatingLayerPortal>
          <div
            className="ue-context-menu ue-context-menu--gallery"
            style={{ top: contextMenu.y, left: contextMenu.x }}
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            <div className="ue-context-menu-head">
              <strong title={contextMenu.image.filename}>{contextMenu.image.filename}</strong>
              <span>{formatFileSize(contextMenu.image.size)}</span>
            </div>
            <div className="ue-context-menu-grid">
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  onInspectImage(contextMenu.image);
                  onCloseImageMenu();
                }}
              >
                <ImageIcon size={14} />
                <span>{t("galleryInspect")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  onToggleSelect(contextMenu.image.relative_path);
                  onCloseImageMenu();
                }}
              >
                {pageSelectedPaths.includes(contextMenu.image.relative_path) ? <CheckSquare size={14} /> : <Square size={14} />}
                <span>{pageSelectedPaths.includes(contextMenu.image.relative_path) ? t("galleryDeselectImage") : t("gallerySelectImage")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  void onTogglePin(contextMenu.image);
                  onCloseImageMenu();
                }}
              >
                <Pin size={14} fill={contextMenu.image.pinned ? "currentColor" : "none"} />
                <span>{contextMenu.image.pinned ? t("galleryUnpin") : t("galleryPin")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  onAddToBoard(
                    pageSelectedPaths.includes(contextMenu.image.relative_path) && pageSelectedPaths.length > 1
                      ? pageSelectedPaths
                      : [contextMenu.image.relative_path],
                  );
                  onCloseImageMenu();
                }}
              >
                <FolderPlus size={14} />
                <span>{t("bulkAddToBoard")}</span>
              </button>
            </div>
            <div className="ue-context-menu-section">
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  void onOpenWorkflow(contextMenu.image);
                  onCloseImageMenu();
                }}
              >
                <Send size={14} />
                <span>{t("modalOpenWorkflow")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  void onApplyLoraStack(contextMenu.image);
                  onCloseImageMenu();
                }}
              >
                <Layers size={14} />
                <span>{t("loraStackApply")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  onOpenMetadata(contextMenu.image);
                  onCloseImageMenu();
                }}
              >
                <FileJson size={14} />
                <span>{t("metadataView")}</span>
              </button>
            </div>
            <div className="ue-context-menu-grid ue-context-menu-grid--copy">
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  void onCopyPositivePrompt(contextMenu.image);
                  onCloseImageMenu();
                }}
              >
                <ClipboardCopy size={14} />
                <span>{t("metadataCopyPositive")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  void onCopyImageFile(contextMenu.image);
                  onCloseImageMenu();
                }}
              >
                <CheckSquare size={14} />
                <span>{t("contextCopyImage")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  void onCopyText(contextMenu.image.filename, t("contextCopyFilenameSuccess"));
                  onCloseImageMenu();
                }}
              >
                <Tag size={14} />
                <span>{t("contextCopyFilename")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  void onCopyText(contextMenu.image.relative_path, t("contextCopyPathSuccess"));
                  onCloseImageMenu();
                }}
              >
                <FolderIcon size={14} />
                <span>{t("contextCopyPath")}</span>
              </button>
              <button
                className="ue-context-menu-item"
                onClick={() => {
                  window.open(getAbsoluteImageUrl(contextMenu.image), "_blank", "noopener,noreferrer");
                  onCloseImageMenu();
                }}
              >
                <ExternalLink size={14} />
                <span>{t("modalOpenFull")}</span>
              </button>
            </div>
            <button
              className="ue-context-menu-item ue-context-menu-item--danger"
              onClick={() => {
                if (pageSelectedPaths.includes(contextMenu.image.relative_path) && pageSelectedPaths.length > 1) {
                  void onBatchDelete();
                } else {
                  void onDeleteImage(contextMenu.image);
                }
                onCloseImageMenu();
              }}
            >
              <Trash2 size={14} />
              <span>{pageSelectedPaths.includes(contextMenu.image.relative_path) && pageSelectedPaths.length > 1 ? t("bulkDelete") : t("commonDelete")}</span>
            </button>
          </div>
        </FloatingLayerPortal>
      ) : null}

      {trashContextMenu ? (
        <FloatingLayerPortal>
          <div
            className="ue-context-menu"
            style={{ top: trashContextMenu.y, left: trashContextMenu.x }}
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
          >
            <button
              className="ue-context-menu-item"
              onClick={() => {
                onToggleSelect(trashContextMenu.item.id);
                onCloseTrashMenu();
              }}
            >
              {pageSelectedPaths.includes(trashContextMenu.item.id) ? <CheckSquare size={14} /> : <Square size={14} />}
              <span>{pageSelectedPaths.includes(trashContextMenu.item.id) ? t("galleryDeselectImage") : t("gallerySelectImage")}</span>
            </button>
            <button
              className="ue-context-menu-item"
              onClick={() => {
                if (pageSelectedPaths.includes(trashContextMenu.item.id) && pageSelectedPaths.length > 1) {
                  void onRestoreSelectedTrash();
                } else {
                  void onRestoreTrashItem(trashContextMenu.item.id);
                }
                onCloseTrashMenu();
              }}
            >
              <RotateCcw size={14} />
              <span>{pageSelectedPaths.includes(trashContextMenu.item.id) && pageSelectedPaths.length > 1 ? t("trashRestoreSelected") : t("trashRestore")}</span>
            </button>
            <button
              className="ue-context-menu-item ue-context-menu-item--danger"
              onClick={() => {
                if (pageSelectedPaths.includes(trashContextMenu.item.id) && pageSelectedPaths.length > 1) {
                  void onPurgeSelectedTrash();
                } else {
                  void onPurgeTrashItem(trashContextMenu.item.id);
                }
                onCloseTrashMenu();
              }}
            >
              <Trash2 size={14} />
              <span>{pageSelectedPaths.includes(trashContextMenu.item.id) && pageSelectedPaths.length > 1 ? t("trashDeleteSelectedForever") : t("trashDeleteForever")}</span>
            </button>
          </div>
        </FloatingLayerPortal>
      ) : null}
    </>
  );
}
