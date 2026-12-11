import type { ImageRecord } from "../../types/universal-gallery";

export type VariantKeepStrategy = "smart" | "largest" | "newest";
export type VariantKeepReason = "pinned" | "highest_res" | "largest_file" | "newest";

export interface VariantKeeperResult {
  keeper: ImageRecord | null;
  reason: VariantKeepReason;
}

export interface VariantSelectionPlan {
  keeper: ImageRecord | null;
  keepPath: string;
  redundantPaths: string[];
  protectedPinnedCount: number;
  reason: VariantKeepReason;
}

const pixelArea = (image: ImageRecord): number =>
  Math.max(0, Number(image.width ?? 0)) * Math.max(0, Number(image.height ?? 0));

export function pickKeeperImage(
  images: ImageRecord[],
  strategy: VariantKeepStrategy = "smart",
): VariantKeeperResult {
  if (!images.length) {
    return { keeper: null, reason: "newest" };
  }

  const sorted = [...images].sort((a, b) => {
    if (strategy === "smart") {
      const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
      if (pinDiff !== 0) return pinDiff;
    }
    if (strategy === "smart" || strategy === "largest") {
      const areaDiff = pixelArea(b) - pixelArea(a);
      if (areaDiff !== 0) return areaDiff;
      const sizeDiff = Number(b.size ?? 0) - Number(a.size ?? 0);
      if (sizeDiff !== 0) return sizeDiff;
      const timeDiff = Number(b.created_at ?? 0) - Number(a.created_at ?? 0);
      if (timeDiff !== 0) return timeDiff;
    } else {
      const timeDiff = Number(b.created_at ?? 0) - Number(a.created_at ?? 0);
      if (timeDiff !== 0) return timeDiff;
      const sizeDiff = Number(b.size ?? 0) - Number(a.size ?? 0);
      if (sizeDiff !== 0) return sizeDiff;
    }
    return a.relative_path.localeCompare(b.relative_path);
  });

  const keeper = sorted[0];
  const keeperArea = pixelArea(keeper);
  const keeperSize = Number(keeper.size ?? 0);

  let reason: VariantKeepReason = "newest";
  if (strategy === "smart" && keeper.pinned) {
    reason = "pinned";
  } else if (strategy === "smart" || strategy === "largest") {
    if (keeperArea > 0 && images.some((item) => pixelArea(item) < keeperArea)) {
      reason = "highest_res";
    } else if (images.some((item) => Number(item.size ?? 0) < keeperSize)) {
      reason = "largest_file";
    }
  }

  return { keeper, reason };
}

export function selectRedundantPaths(
  images: ImageRecord[],
  strategy: VariantKeepStrategy = "smart",
  protectPinned = true,
): VariantSelectionPlan {
  const { keeper, reason } = pickKeeperImage(images, strategy);
  if (!keeper || images.length <= 1) {
    return {
      keeper,
      keepPath: keeper?.relative_path ?? "",
      redundantPaths: [],
      protectedPinnedCount: 0,
      reason,
    };
  }

  const redundantPaths: string[] = [];
  let protectedPinnedCount = 0;

  for (const image of images) {
    if (image.relative_path === keeper.relative_path) continue;
    if (protectPinned && image.pinned) {
      protectedPinnedCount += 1;
      continue;
    }
    redundantPaths.push(image.relative_path);
  }

  return {
    keeper,
    keepPath: keeper.relative_path,
    redundantPaths,
    protectedPinnedCount,
    reason,
  };
}
