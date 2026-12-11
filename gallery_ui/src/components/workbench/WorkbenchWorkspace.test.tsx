import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n/I18nProvider";
import { galleryApi } from "../../services/galleryApi";
import type { LibraryInfo } from "../../types/universal-gallery";
import { OperationStatusProvider } from "../shared/OperationStatusCenter";
import { ToastProvider } from "../shared/ToastViewport";
import { WorkbenchWorkspace } from "./WorkbenchWorkspace";

vi.mock("../../services/galleryApi", () => ({
  galleryApi: {
    searchLibraryArtists: vi.fn(),
    generateArtistString: vi.fn(),
  },
}));

const libraries: LibraryInfo[] = [
  { filename: "artists_pool.json", count: 2, size: 128 },
];

const renderWorkbench = () =>
  render(
    <I18nProvider>
      <OperationStatusProvider>
        <ToastProvider>
          <WorkbenchWorkspace
            libraries={libraries}
            activeLibraryName="artists_pool.json"
            onLibrarySelect={vi.fn(async () => {})}
          />
        </ToastProvider>
      </OperationStatusProvider>
    </I18nProvider>,
  );

describe("WorkbenchWorkspace", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(galleryApi.searchLibraryArtists).mockResolvedValue({
      name: "artists_pool.json",
      data: [{ name: "wlop", other_names: ["王凌"], post_count: 5000 }],
      total: 1,
    });
    vi.mocked(galleryApi.generateArtistString).mockResolvedValue({
      ok: true,
      formatted: "@wlop, @ask",
      names: ["wlop", "ask"],
      available: 2,
    });
  });

  it("applies quick presets, saves style recipes, loads them back, and deletes them", async () => {
    renderWorkbench();

    // Switch preset cleanly to Anima and generate
    fireEvent.click(screen.getByRole("button", { name: "Anima 语法" }));
    fireEvent.click(screen.getByRole("button", { name: "生成" }));

    await waitFor(() => expect(galleryApi.generateArtistString).toHaveBeenCalled());
    const resultTextarea = screen.getByLabelText("生成结果") as HTMLTextAreaElement;
    await waitFor(() => expect(resultTextarea.value).toBe("@wlop, @ask"));

    // Save style recipe
    fireEvent.change(screen.getByPlaceholderText("输入配方名称（留空自动命名）"), {
      target: { value: "水墨双画师" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存配方" }));
    expect(screen.getByText("水墨双画师")).toBeInTheDocument();

    // Mutate textarea then reload from recipe
    fireEvent.change(resultTextarea, { target: { value: "temporary edit" } });
    expect(resultTextarea.value).toBe("temporary edit");
    fireEvent.click(screen.getByRole("button", { name: "载入" }));
    expect(resultTextarea.value).toBe("@wlop, @ask");

    // Delete recipe
    const deleteButtons = screen.getAllByRole("button", { name: "删除" });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    expect(screen.queryByText("水墨双画师")).toBeNull();
  });

  it("cleans prompts, converts weights, and extracts artists to the generator queue", async () => {
    renderWorkbench();

    fireEvent.click(screen.getByRole("button", { name: "提示词净化与转换" }));
    const input = screen.getByLabelText("原始提示词");
    fireEvent.change(input, {
      target: { value: "1.2::masterpiece::, @wlop, artist:mika_pikazo, masterpiece, 1girl" },
    });

    // Convert NAI -> ComfyUI weights
    fireEvent.click(screen.getByRole("button", { name: "转 ComfyUI 权重" }));
    expect((screen.getByLabelText("转换结果") as HTMLTextAreaElement).value).toBe(
      "(masterpiece:1.2), @wlop, artist:mika_pikazo, masterpiece, 1girl",
    );

    // Send detected artists into generator preselected queue
    expect(screen.getByText("识别到 2 位画师")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "加入画师队列" }));

    fireEvent.click(screen.getByRole("button", { name: "画师串生成器" }));
    expect(screen.getByText("wlop")).toBeInTheDocument();
    expect(screen.getByText("mika pikazo")).toBeInTheDocument();
  });

  it("supports adding and removing custom inspiration bookmarks", async () => {
    renderWorkbench();

    fireEvent.click(screen.getByRole("button", { name: "灵感收集站" }));
    fireEvent.click(screen.getByRole("button", { name: "添加自定义站点" }));
    fireEvent.change(screen.getByPlaceholderText("站点名称，如 Pixiv / Danbooru"), {
      target: { value: "Pixiv" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://..."), {
      target: { value: "https://www.pixiv.net/" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加书签" }));

    expect(screen.getAllByText("Pixiv").length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByRole("button", { name: "移除书签" }));
    expect(screen.queryByText("Pixiv")).toBeNull();
  });
});
