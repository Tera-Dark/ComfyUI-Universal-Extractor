import type { ImageRecord } from "../../../types/universal-gallery";
import { isDecodedImageCached } from "../../../utils/imageLoading";

export interface PanPosition {
  x: number;
  y: number;
}

export interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

export interface DetailDraft {
  title: string;
  category: string;
  notes: string;
  pinned: boolean;
  filename: string;
}

export type DetailDraftField = keyof DetailDraft;

export interface DetailEditor {
  imagePath: string;
  draft: DetailDraft;
  saved: DetailDraft;
  touched: Partial<Record<DetailDraftField, boolean>>;
}

export interface LightboxVisual {
  key: string;
  src: string;
  bg: string;
  alt: string;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;

export const isCachedFullImage = (src: string) => isDecodedImageCached(src);

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const clampPan = (value: number, scale: number, viewportSize: number) => {
  if (scale <= MIN_ZOOM) {
    return 0;
  }

  const limit = ((scale - 1) * viewportSize) / 2 + 48;
  return clamp(value, -limit, limit);
};

export const makeLightboxVisual = (image: ImageRecord): LightboxVisual => ({
  key: image.relative_path,
  src: image.original_url || image.url,
  bg: image.thumb_url || image.original_url || image.url,
  alt: image.title || image.filename,
});

export const draftFromImage = (image: ImageRecord): DetailDraft => ({
  title: image.title || "",
  category: image.category || "",
  notes: image.notes || "",
  pinned: image.pinned || image.favorite || false,
  filename: image.filename || "",
});

export const editorForImage = (image: ImageRecord): DetailEditor => {
  const draft = draftFromImage(image);
  return { imagePath: image.relative_path, draft, saved: draft, touched: {} };
};

export const copyTextWithFallback = async (value: string) => {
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
