import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { ImageRecord } from "../../types/universal-gallery";
import {
  estimateMasonryCardHeight,
  getEffectiveMasonryColumns,
  getMasonryColumnWidth,
  getMasonryImageHeightRatio,
  mapVirtualMasonryItems,
  useVirtualMasonry,
} from "./useVirtualMasonry";

const makeImage = (index: number): ImageRecord => ({
  filename: `image-${index}.png`,
  relative_path: `folder/image-${index}.png`,
  subfolder: "folder",
  url: `/view?filename=image-${index}.png&type=output`,
  original_url: `/view?filename=image-${index}.png&type=output`,
  thumb_url: `/thumb/image-${index}.png`,
  size: 1024 + index,
  created_at: index,
  favorite: false,
  pinned: false,
  boards: [],
  category: "",
  title: "",
  notes: "",
});

describe("useVirtualMasonry", () => {
  it("accounts for toolbar offset without adding it to the card positions or grid height", () => {
    const images = [makeImage(0), makeImage(1)];
    expect(mapVirtualMasonryItems({ images, virtualItems: [{ index: 0, start: 240, lane: 0 }], columnWidth: 220, gap: 14, scrollMargin: 240 })[0].top).toBe(0);
    const scrollElement = document.createElement("div");
    const { result, rerender } = renderHook(({ margin }) => useVirtualMasonry({ images, requestedColumns: 1, gridWidth: 220, viewportWidth: 800, scrollElement, gap: 14, scrollMargin: margin }), { initialProps: { margin: 240 } });
    const total = result.current.totalHeight;
    expect(result.current.getItemLayout(0)?.top).toBe(0);
    expect(result.current.getItemLayout(1)?.top).toBe(estimateMasonryCardHeight(220) + 14);
    rerender({ margin: 320 });
    expect(result.current.totalHeight).toBe(total);
    expect(result.current.getItemLayout(0)?.top).toBe(0);
  });

  it("keeps geometry while dimensions backfill, including after new images are inserted", () => {
    const scrollElement = document.createElement("div");
    const first = makeImage(0);
    const { result, rerender } = renderHook(({ images }) => useVirtualMasonry({ images, requestedColumns: 1, gridWidth: 220, viewportWidth: 800, scrollElement, gap: 14 }), { initialProps: { images: [first] } });
    const height = result.current.totalHeight;
    const enriched = { ...first, width: 600, height: 2000, notes: "updated annotation" };
    rerender({ images: [enriched] });
    expect(result.current.totalHeight).toBe(height);
    rerender({ images: [makeImage(1), enriched] });
    expect(result.current.getItemLayout(1)?.height).toBe(height);
    rerender({ images: [{ ...enriched, content_revision: 2 }] });
    expect(result.current.totalHeight).toBe(estimateMasonryCardHeight(220, enriched));
  });

  it("uses the same variable-height lane geometry for mounted and offscreen cards", () => {
    const scrollElement = document.createElement("div");
    const images = Array.from({ length: 48 }, (_, index) => ({ ...makeImage(index), width: 200, height: index % 2 ? 100 : 700 }));
    const { result } = renderHook(() => useVirtualMasonry({ images, requestedColumns: 2, gridWidth: 500, viewportWidth: 800, scrollElement, gap: 14, scrollMargin: 180 }));
    for (let index = 0; index < images.length; index++) {
      const item = result.current.getItemLayout(index)!;
      expect(item.height).toBe(estimateMasonryCardHeight(result.current.columnWidth, images[index]));
      for (let before = 0; before < index; before++) {
        const other = result.current.getItemLayout(before)!;
        if (item.left === other.left) expect(item.top).toBeGreaterThanOrEqual(other.top + other.height + 14);
      }
    }
  });
  it("clamps requested columns to the available width", () => {
    expect(getEffectiveMasonryColumns(8, 360, 14)).toBe(2);
    expect(getEffectiveMasonryColumns(2, 280, 14)).toBe(1);
    expect(getEffectiveMasonryColumns(8, 900, 14)).toBe(4);
    expect(getEffectiveMasonryColumns(8, 980, 14)).toBe(5);
    expect(getEffectiveMasonryColumns(6, 1096, 14)).toBe(6);
    expect(getEffectiveMasonryColumns(3, 1600, 14)).toBe(3);
    // On desktop viewports (>960px), opening the 320px right inspector narrows
    // the grid below 960px without switching into tablet card-width minimums.
    expect(getEffectiveMasonryColumns(6, 860, 14, 1440)).toBe(5);
    expect(getEffectiveMasonryColumns(6, 780, 14, 1440)).toBe(4);
  });

  it("calculates a stable column width from the container", () => {
    expect(getMasonryColumnWidth(900, 4, 14)).toBeCloseTo(214.5);
    expect(getMasonryColumnWidth(240, 2, 14)).toBe(160);
  });

  it("maps virtual rows to masonry card positions", () => {
    const images = Array.from({ length: 4 }, (_, index) => makeImage(index));
    const items = mapVirtualMasonryItems({
      images,
      virtualItems: [
        { index: 0, start: 0, lane: 0 },
        { index: 1, start: 0, lane: 1 },
        { index: 2, start: 280, lane: 0 },
      ],
      columnWidth: 220,
      gap: 14,
    });

    expect(items).toEqual([
      { image: images[0], index: 0, top: 0, left: 0, width: 220, lane: 0 },
      { image: images[1], index: 1, top: 0, left: 234, width: 220, lane: 1 },
      { image: images[2], index: 2, top: 280, left: 0, width: 220, lane: 0 },
    ]);
  });

  it("uses the same intrinsic ratio for unknown image dimensions and estimated height", () => {
    const image = makeImage(0);
    expect(getMasonryImageHeightRatio(image)).toBe(1.36);
    expect(getMasonryImageHeightRatio({ ...image, width: 0, height: 700 })).toBe(1.36);
    expect(getMasonryImageHeightRatio({ ...image, width: Number.POSITIVE_INFINITY, height: 500 })).toBe(1.36);
    expect(getMasonryImageHeightRatio({ ...image, width: Number.MIN_VALUE, height: Number.MAX_VALUE })).toBe(1.36);
    expect(estimateMasonryCardHeight(220, image)).toBe(Math.round(218 * 1.36 + 50));
    // Very wide media must respect the 100px CSS minimum; very tall media
    // must retain its actual height rather than an unrelated 2.2x estimate.
    expect(estimateMasonryCardHeight(220, { ...image, width: 1100, height: 340 })).toBe(150);
    expect(estimateMasonryCardHeight(220, { ...image, width: 200, height: 600 })).toBe(704);
  });

  it("discards cached measurements when the column width changes without changing lane count", () => {
    const scrollElement = document.createElement("div");
    document.body.append(scrollElement);
    Object.defineProperty(scrollElement, "clientHeight", { configurable: true, value: 720 });
    const images = Array.from({ length: 16 }, (_, index) => makeImage(index));
    const node = document.createElement("article");
    node.setAttribute("data-index", "0");
    Object.defineProperty(node, "offsetHeight", { configurable: true, value: 900 });
    scrollElement.append(node);
    const { result, rerender, unmount } = renderHook(
      ({ gridWidth }: { gridWidth: number }) => useVirtualMasonry({
        images, requestedColumns: 1, gridWidth, viewportWidth: 800, scrollElement, gap: 14,
      }),
      { initialProps: { gridWidth: 220 } },
    );
    try {
      act(() => result.current.measureElement(node));
      expect(result.current.totalHeight).toBeGreaterThan(16 * estimateMasonryCardHeight(220));
      rerender({ gridWidth: 220.3 });
      // Fractional changes accumulate; many tiny resize steps still invalidate
      // old offscreen measurements once the width has moved by half a pixel.
      rerender({ gridWidth: 220.7 });
      expect(result.current.totalHeight).toBe(16 * estimateMasonryCardHeight(220.7) + 15 * 14);
      rerender({ gridWidth: 320 });
      expect(result.current.columnCount).toBe(1);
      expect(result.current.totalHeight).toBe(16 * estimateMasonryCardHeight(320) + 15 * 14);
    } finally {
      unmount();
      scrollElement.remove();
    }
  });

  it("returns stable layout metadata from the hook", () => {
    const scrollElement = document.createElement("div");
    Object.defineProperty(scrollElement, "clientHeight", { configurable: true, value: 720 });
    Object.defineProperty(scrollElement, "scrollHeight", { configurable: true, value: 2000 });
    const images = Array.from({ length: 40 }, (_, index) => makeImage(index));

    const { result } = renderHook(() =>
      useVirtualMasonry({
        images,
        requestedColumns: 6,
        gridWidth: 1200,
        viewportWidth: 1200,
        scrollElement,
        gap: 14,
      }),
    );

    expect(result.current.columnCount).toBe(6);
    expect(result.current.columnWidth).toBeCloseTo(188.33);
    expect(result.current.items.length).toBeLessThanOrEqual(images.length);
    expect(result.current.measureElement).toEqual(expect.any(Function));
  });
});
