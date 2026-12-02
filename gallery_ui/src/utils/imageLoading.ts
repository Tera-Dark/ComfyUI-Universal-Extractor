const MAX_DECODED_IMAGE_CACHE = 24;
const decodedImageCache = new Map<string, HTMLImageElement>();

function rememberDecodedImage(src: string, image: HTMLImageElement) {
  if (!src || src.includes("_retry=")) return;
  decodedImageCache.delete(src);
  decodedImageCache.set(src, image);
  while (decodedImageCache.size > MAX_DECODED_IMAGE_CACHE) {
    const oldest = decodedImageCache.keys().next().value;
    if (oldest === undefined) break;
    decodedImageCache.delete(oldest);
  }
}

export function isDecodedImageCached(src: string): boolean {
  if (!src || src.includes("_retry=")) return false;
  const cached = decodedImageCache.get(src);
  if (!cached) return false;
  if (typeof cached.complete === "boolean" && (!cached.complete || cached.naturalWidth === 0)) {
    decodedImageCache.delete(src);
    return false;
  }
  return true;
}

/** Decode before presenting a full-size image; abort stale navigation work. */
export function loadDecodedImage(src: string, signal: AbortSignal, timeoutMs = 15000): Promise<boolean> {
  return new Promise(resolve => {
    if (signal.aborted || !src) { resolve(false); return; }
    if (isDecodedImageCached(src)) {
      const cached = decodedImageCache.get(src);
      if (cached) rememberDecodedImage(src, cached);
      resolve(true);
      return;
    }
    const image = new Image();
    image.decoding = "async";
    let finished = false;
    const finish = (success: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      image.onload = null;
      image.onerror = null;
      if (success) {
        rememberDecodedImage(src, image);
      } else {
        image.src = "";
      }
      resolve(success);
    };
    const abort = () => finish(false);
    const timer = window.setTimeout(() => finish(false), timeoutMs);
    image.onload = async () => {
      try { await image.decode?.(); } catch { /* onload is still a valid decoded fallback */ }
      finish(!signal.aborted);
    };
    image.onerror = () => finish(false);
    signal.addEventListener("abort", abort, {once:true});
    image.src = src;
  });
}

export function preferredScrollBehavior(): ScrollBehavior {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}
