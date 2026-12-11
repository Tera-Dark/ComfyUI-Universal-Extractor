import { describe, expect, it } from "vitest";
import type { ImageRecord } from "../../types/universal-gallery";
import { pickKeeperImage, selectRedundantPaths } from "./variantSelectionModel";

const makeImage = (overrides: Partial<ImageRecord>): ImageRecord => ({
  filename: "img.png",
  relative_path: "img.png",
  subfolder: "",
  url: "/img.png",
  original_url: "/img.png",
  thumb_url: "/thumb.png",
  size: 1000,
  created_at: 100,
  favorite: false,
  pinned: false,
  boards: [],
  category: "",
  title: "",
  notes: "",
  ...overrides,
});

describe("variantSelectionModel", () => {
  it("handles empty or single-item groups safely", () => {
    expect(selectRedundantPaths([], "smart")).toEqual({
      keeper: null,
      keepPath: "",
      redundantPaths: [],
      protectedPinnedCount: 0,
      reason: "newest",
    });

    const single = makeImage({ relative_path: "only.png", filename: "only.png" });
    const plan = selectRedundantPaths([single], "smart");
    expect(plan.keeper).toBe(single);
    expect(plan.redundantPaths).toEqual([]);
  });

  it("prefers pinned image in smart mode and protects extra pinned images", () => {
    const pinnedSmall = makeImage({
      relative_path: "draft_pinned.png",
      filename: "draft_pinned.png",
      pinned: true,
      width: 832,
      height: 1216,
      size: 500,
      created_at: 10,
    });
    const pinnedSecond = makeImage({
      relative_path: "alt_pinned.png",
      filename: "alt_pinned.png",
      pinned: true,
      width: 832,
      height: 1216,
      size: 450,
      created_at: 20,
    });
    const unpinnedUpscaled = makeImage({
      relative_path: "upscaled.png",
      filename: "upscaled.png",
      pinned: false,
      width: 1872,
      height: 2736,
      size: 3500,
      created_at: 30,
    });

    const plan = selectRedundantPaths([unpinnedUpscaled, pinnedSecond, pinnedSmall], "smart", true);
    expect(plan.keepPath).toBe("draft_pinned.png");
    expect(plan.reason).toBe("pinned");
    expect(plan.redundantPaths).toEqual(["upscaled.png"]);
    expect(plan.protectedPinnedCount).toBe(1);
  });

  it("picks highest-resolution upscaled output when unpinned in smart or largest mode", () => {
    const draft = makeImage({
      relative_path: "base.png",
      width: 832,
      height: 1216,
      size: 1200,
      created_at: 200,
    });
    const upscaled = makeImage({
      relative_path: "final_upscale.png",
      width: 1872,
      height: 2736,
      size: 4200,
      created_at: 150,
    });

    const smart = selectRedundantPaths([draft, upscaled], "smart");
    expect(smart.keepPath).toBe("final_upscale.png");
    expect(smart.reason).toBe("highest_res");
    expect(smart.redundantPaths).toEqual(["base.png"]);

    const largest = pickKeeperImage([draft, upscaled], "largest");
    expect(largest.keeper?.relative_path).toBe("final_upscale.png");
    expect(largest.reason).toBe("highest_res");

    const newest = selectRedundantPaths([draft, upscaled], "newest");
    expect(newest.keepPath).toBe("base.png");
    expect(newest.reason).toBe("newest");
    expect(newest.redundantPaths).toEqual(["final_upscale.png"]);
  });
});
