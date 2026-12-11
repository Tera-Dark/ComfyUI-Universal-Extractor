import { reportJobActivity } from "./jobActivity";
import type { GalleryJob, ImageSearchMode, ImageSearchResponse, ImageSearchStatusResponse } from "../types/universal-gallery";
import type {
  BatchUpdateResult,
  BoardMutationResult,
  BoardSummary,
  DeleteImagesResult,
  FolderMutationResult,
  GalleryContext,
  ImageFreshness,
  GallerySource,
  GallerySourceDiagnostic,
  ImageListResponse,
  ImageMetadata,
  ImportResult,
  ColorIndexStatus,
  LibraryEntriesPageResponse,
  LibraryImportMode,
  LibraryMutationResult,
  LibraryEntry,
  LibraryInfo,
  LibraryResponse,
  MoveImagesResult,
  ThumbnailPrewarmStatus,
  TrashItem,
  UpdateStatus,
  VariantGroupImagesResponse,
  VariantGroupResponse,
  VariantGroupType,
} from "../types/universal-gallery";

export class ApiRequestError extends Error {
  status: number;
  details: unknown;

  constructor(message: string, status: number, details: unknown) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.details = details;
  }
}

const requestJson = async <T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> => {
  const tracked = typeof input === "string" && (input.includes("force_refresh=true") || (input.includes("fingerprints/prewarm") || input.includes("/images/variant-") || input.includes("/images/search-by-image")) || (input.endsWith("/jobs") && init?.method === "POST"));
  if (tracked) reportJobActivity(1);
  try {
  const response = await fetch(input, init);
  if (!response.ok) {
    // Read the body once: response.json() consumes it even when parsing fails.
    // A plain-text proxy/ComfyUI error should still be useful to the user.
    let details: unknown = null;
    try {
      const body = await response.text();
      try {
        details = JSON.parse(body) as unknown;
      } catch {
        details = body.slice(0, 1000);
      }
    } catch {
      // A disconnected response may not have a readable body.
    }

    const message =
      typeof details === "object" &&
      details !== null &&
      "error" in details &&
      typeof (details as { error?: unknown }).error === "string"
        ? (details as { error: string }).error
        : typeof details === "string" && details.trim() && !details.trim().startsWith("<")
          ? details.trim().slice(0, 200)
          : `Request failed: ${response.status}`;

    throw new ApiRequestError(message, response.status, details);
  }
  return await response.json() as T;
  } finally {
    if (tracked) reportJobActivity(-1);
  }
};

export const galleryApi = {
  async getSyncStatus(since: number, signal?: AbortSignal) {
    return requestJson<{ instance: string; sequence: number; events: import("./galleryEvents").GalleryOutputEvent[] }>(
      `/universal_gallery/api/sync-status?since=${since}`, { signal });
  },
  async locateImage(image: import("../types/universal-gallery").ImageRecord, limit: number, sortBy: string, sortOrder: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ limit: String(limit), sort_by: sortBy, sort_order: sortOrder });
    params.set(image.asset_id ? "asset_id" : "relative_path", image.asset_id || image.relative_path);
    return requestJson<{ asset_id?: string; relative_path: string; subfolder: string; page: number; index: number }>(`/universal_gallery/api/images/locate?${params}`, { signal });
  },
  async getReleaseNotes(locale = "zh-CN") {
    return requestJson<import("../types/universal-gallery").ReleaseNotesResponse>(`/universal_gallery/api/release-notes?locale=${encodeURIComponent(locale)}`);
  },
  async getImageSearchStatus(refresh = false, signal?: AbortSignal) {
    const query = refresh ? "?refresh=1" : "";
    return requestJson<ImageSearchStatusResponse>(`/universal_gallery/api/images/search-status${query}`, { signal });
  },
  async searchByImage(file: File, minimum = 70, signal?: AbortSignal, mode?: ImageSearchMode, modelId?: string) {
    const body = new FormData();
    body.append("image", file);
    const params = new URLSearchParams({ minimum: String(minimum) });
    if (mode && mode !== "visual") params.set("mode", mode);
    if (modelId?.trim()) params.set("model_id", modelId.trim());
    return requestJson<ImageSearchResponse>(`/universal_gallery/api/images/search-by-image?${params}`, { method: "POST", body, signal });
  },
  async searchByGalleryImage(relativePath: string, minimum = 70, signal?: AbortSignal, mode?: ImageSearchMode, modelId?: string) {
    const params = new URLSearchParams({ minimum: String(minimum) });
    if (mode && mode !== "visual") params.set("mode", mode);
    if (modelId?.trim()) params.set("model_id", modelId.trim());
    return requestJson<ImageSearchResponse>(`/universal_gallery/api/images/search-by-image?${params}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ relative_path: relativePath }),
      signal,
    });
  },
  async listJobs(signal?: AbortSignal, after?: number) {
    const wait = after === undefined ? "" : `&after=${after}&wait_ms=15000`;
    return requestJson<{ jobs: GalleryJob[]; total: number; revision?: number }>(`/universal_gallery/api/jobs?limit=50${wait}`, { signal, cache: "no-store" });
  },
  async getJob(id: string, signal?: AbortSignal) {
    return requestJson<{ job: GalleryJob }>(`/universal_gallery/api/jobs/${encodeURIComponent(id)}`, { signal });
  },
  async createJob(kind: "refresh_index" | "fingerprint_assets" | "semantic_index", payload: Record<string, unknown>) {
    return requestJson<{ job: GalleryJob }>("/universal_gallery/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, payload }),
    });
  },
  async cancelJob(id: string) {
    return requestJson<{ job: GalleryJob }>(`/universal_gallery/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  },
  async getContext(forceRefresh = false, signal?: AbortSignal) {
    const params = new URLSearchParams();
    if (forceRefresh) {
      params.set("force_refresh", "true");
    }
    const query = params.size ? `?${params}` : "";
    return requestJson<GalleryContext>(`/universal_gallery/api/context${query}`, signal ? { signal } : undefined);
  },

  async getUpdateStatus(force = false) {
    const query = force ? "?force=true" : "";
    return requestJson<UpdateStatus>(`/universal_gallery/api/update-status${query}`);
  },

  async listImages(
    page: number,
    limit: number,
    search: string,
    category = "",
    subfolder = "",
    boardId = "",
    dateFrom = "",
    dateTo = "",
    favoritesOnly = false,
    colorFamily = "",
    sortBy = "created_at",
    sortOrder = "desc",
    forceRefresh = false,
    signal?: AbortSignal,
  ) {
    const params = new URLSearchParams({
      page: String(page),
      limit: String(limit),
    });
    if (search.trim()) {
      params.set("search", search.trim());
    }
    if (category.trim()) {
      params.set("category", category.trim());
    }
    if (subfolder.trim()) {
      params.set("subfolder", subfolder.trim());
    }
    if (boardId.trim()) {
      params.set("board_id", boardId.trim());
    }
    if (dateFrom.trim()) {
      params.set("date_from", dateFrom.trim());
    }
    if (dateTo.trim()) {
      params.set("date_to", dateTo.trim());
    }
    if (favoritesOnly) {
      params.set("pinned", "true");
    }
    if (colorFamily.trim()) {
      params.set("color_family", colorFamily.trim());
    }
    params.set("sort_by", sortBy);
    params.set("sort_order", sortOrder);
    if (forceRefresh) {
      params.set("force_refresh", "true");
    }

    return requestJson<ImageListResponse>(`/universal_gallery/api/images?${params}`, signal ? { signal } : undefined);
  },

  async getImageFreshness(subfolder = "", known = "", signal?: AbortSignal) {
    const params = new URLSearchParams();
    if (subfolder.trim()) {
      params.set("subfolder", subfolder.trim());
    }
    if (known.trim()) {
      params.set("known", known.trim());
    }
    const query = params.size ? `?${params}` : "";
    return requestJson<ImageFreshness>(`/universal_gallery/api/images/freshness${query}`, signal ? { signal } : undefined);
  },

  async listVariantGroups(options: {
    search?: string;
    category?: string;
    subfolder?: string;
    boardId?: string;
    dateFrom?: string;
    dateTo?: string;
    favoritesOnly?: boolean;
    colorFamily?: string;
    sortBy?: string;
    sortOrder?: string;
    type?: VariantGroupType | "";
    limit?: number;
    forceRefresh?: boolean;
  } = {}, signal?: AbortSignal) {
    const params = new URLSearchParams();
    if (options.search?.trim()) params.set("search", options.search.trim());
    if (options.category?.trim()) params.set("category", options.category.trim());
    if (options.subfolder?.trim()) params.set("subfolder", options.subfolder.trim());
    if (options.boardId?.trim()) params.set("board_id", options.boardId.trim());
    if (options.dateFrom?.trim()) params.set("date_from", options.dateFrom.trim());
    if (options.dateTo?.trim()) params.set("date_to", options.dateTo.trim());
    if (options.favoritesOnly) params.set("pinned", "true");
    if (options.colorFamily?.trim()) params.set("color_family", options.colorFamily.trim());
    if (options.sortBy) params.set("sort_by", options.sortBy);
    if (options.sortOrder) params.set("sort_order", options.sortOrder);
    if (options.type) params.set("type", options.type);
    if (options.limit) params.set("limit", String(options.limit));
    if (options.forceRefresh) params.set("force_refresh", "true");
    return requestJson<VariantGroupResponse>(`/universal_gallery/api/images/variant-groups?${params}`, { signal });
  },

  async getVariantGroupImages(options: {
    groupId: string;
    type?: VariantGroupType | "";
    page?: number;
    limit?: number;
    search?: string;
    category?: string;
    subfolder?: string;
    boardId?: string;
    dateFrom?: string;
    dateTo?: string;
    favoritesOnly?: boolean;
    colorFamily?: string;
    sortBy?: string;
    sortOrder?: string;
  }, signal?: AbortSignal) {
    const params = new URLSearchParams({
      group_id: options.groupId,
      page: String(options.page ?? 1),
      limit: String(options.limit ?? 60),
    });
    if (options.type) params.set("type", options.type);
    if (options.search?.trim()) params.set("search", options.search.trim());
    if (options.category?.trim()) params.set("category", options.category.trim());
    if (options.subfolder?.trim()) params.set("subfolder", options.subfolder.trim());
    if (options.boardId?.trim()) params.set("board_id", options.boardId.trim());
    if (options.dateFrom?.trim()) params.set("date_from", options.dateFrom.trim());
    if (options.dateTo?.trim()) params.set("date_to", options.dateTo.trim());
    if (options.favoritesOnly) params.set("pinned", "true");
    if (options.colorFamily?.trim()) params.set("color_family", options.colorFamily.trim());
    if (options.sortBy) params.set("sort_by", options.sortBy);
    if (options.sortOrder) params.set("sort_order", options.sortOrder);
    return requestJson<VariantGroupImagesResponse>(`/universal_gallery/api/images/variant-group?${params}`, { signal });
  },

  async prewarmFingerprints(options: {
    relativePaths?: string[];
    subfolder?: string;
    search?: string;
    category?: string;
    boardId?: string;
    dateFrom?: string;
    dateTo?: string;
    favoritesOnly?: boolean;
    colorFamily?: string;
    limit?: number;
  } = {}) {
    return requestJson<{
      ok: boolean;
      queued: number;
      completed: number;
      failed: number;
      last_error: string;
      status: VariantGroupResponse["fingerprint_status"];
    }>(
      "/universal_gallery/api/images/fingerprints/prewarm",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          relative_paths: options.relativePaths,
          subfolder: options.subfolder,
          search: options.search,
          category: options.category,
          board_id: options.boardId,
          date_from: options.dateFrom,
          date_to: options.dateTo,
          pinned: options.favoritesOnly,
          color_family: options.colorFamily,
          limit: options.limit,
        }),
      },
    );
  },

  async getFingerprintStatus() {
    return requestJson<VariantGroupResponse["fingerprint_status"]>(
      "/universal_gallery/api/images/fingerprints/status",
    );
  },

  async getImageMetadata(relativePath: string) {
    return requestJson<ImageMetadata>(
      `/universal_gallery/api/metadata?relative_path=${encodeURIComponent(relativePath)}`,
    );
  },

  async prewarmThumbnails(relativePaths: string[], limit = 80) {
    return requestJson<{
      ok: boolean;
      queued: string[];
      skipped: string[];
      status: ThumbnailPrewarmStatus;
    }>("/universal_gallery/api/thumb/prewarm", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ relative_paths: relativePaths, limit }),
    });
  },

  async getThumbnailPrewarmStatus() {
    return requestJson<ThumbnailPrewarmStatus>("/universal_gallery/api/thumb/prewarm-status");
  },

  async getColorIndexStatus() {
    return requestJson<ColorIndexStatus>("/universal_gallery/api/color-index/status");
  },

  async updateImageState(relativePath: string, updates: Record<string, unknown>) {
    return requestJson<{ ok: boolean; state: ImageMetadata["state"]; categories: string[]; boards?: BoardSummary[] }>(
      "/universal_gallery/api/image-state",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ relative_path: relativePath, updates }),
      },
    );
  },

  async importFiles(files: File[], targetSourceId = "", targetSubfolder = "universal_gallery_imports") {
    const formData = new FormData();
    if (targetSourceId.trim()) {
      formData.append("target_source_id", targetSourceId.trim());
    }
    if (targetSubfolder.trim()) {
      formData.append("target_subfolder", targetSubfolder.trim());
    }
    files.forEach((file) => {
      formData.append("files", file, file.name);
    });

    return requestJson<ImportResult>("/universal_gallery/api/import", {
      method: "POST",
      body: formData,
    });
  },

  async deleteImages(relativePaths: string[]) {
    return requestJson<DeleteImagesResult>("/universal_gallery/api/images/delete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ relative_paths: relativePaths }),
    });
  },

  async batchUpdateImages(relativePaths: string[], updates: Record<string, unknown>) {
    return requestJson<BatchUpdateResult>("/universal_gallery/api/images/batch-update", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ relative_paths: relativePaths, updates }),
    });
  },

  async listBoards(forceRefresh = false) {
    const params = new URLSearchParams();
    if (forceRefresh) {
      params.set("force_refresh", "true");
    }
    const query = params.size ? `?${params}` : "";
    const response = await requestJson<{ boards?: BoardSummary[] }>(`/universal_gallery/api/boards${query}`);
    return response.boards ?? [];
  },

  async createBoard(name: string, description = "") {
    return requestJson<BoardMutationResult>("/universal_gallery/api/boards", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name, description }),
    });
  },

  async updateBoard(id: string, updates: Record<string, unknown>) {
    return requestJson<BoardMutationResult>("/universal_gallery/api/boards", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id, updates }),
    });
  },

  async deleteBoard(id: string) {
    return requestJson<BoardMutationResult>("/universal_gallery/api/boards", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id }),
    });
  },

  async updateBoardPins(id: string, relativePaths: string[], pinned = true) {
    return requestJson<BoardMutationResult>("/universal_gallery/api/boards/pins", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id, relative_paths: relativePaths, pinned }),
    });
  },

  async moveImages(relativePaths: string[], targetSubfolder: string, targetSourceId = "") {
    return requestJson<MoveImagesResult>("/universal_gallery/api/images/move", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        relative_paths: relativePaths,
        target_subfolder: targetSubfolder,
        target_source_id: targetSourceId,
      }),
    });
  },

  async renameImage(relativePath: string, newFilename: string) {
    return requestJson<{ ok: boolean; image: ImageListResponse["images"][number]; categories: string[] }>(
      "/universal_gallery/api/images/rename",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ relative_path: relativePath, new_filename: newFilename }),
      },
    );
  },

  async batchRenameImages(relativePaths: string[], template: string, startNumber = 1, padding = 2, currentPage = 1) {
    return requestJson<{
      ok: boolean;
      renamed: string[];
      categories: string[];
    }>("/universal_gallery/api/images/batch-rename", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        relative_paths: relativePaths,
        template,
        start_number: startNumber,
        padding,
        current_page: currentPage,
      }),
    });
  },

  async listLibraries() {
    const response = await requestJson<{ libraries?: LibraryInfo[] }>("/universal_gallery/api/libraries");
    return response.libraries ?? [];
  },

  async getLibrary(name: string) {
    const response = await requestJson<LibraryResponse>(
      `/universal_gallery/api/library?name=${encodeURIComponent(name)}`,
    );
    return response.data ?? [];
  },

  async getLibraryEntries(name: string, search = "", page = 1, limit = 120) {
    const params = new URLSearchParams({
      name,
      page: String(page),
      limit: String(limit),
    });
    if (search.trim()) {
      params.set("search", search.trim());
    }
    return requestJson<LibraryEntriesPageResponse>(`/universal_gallery/api/library/entries?${params}`);
  },

  async getLibraryRaw(name: string) {
    return requestJson<{ name: string; text: string }>(
      `/universal_gallery/api/library/raw?name=${encodeURIComponent(name)}`,
    );
  },

  async searchLibraryArtists(name: string, query = "", filterMode = "none", postThreshold = 0, limit = 12) {
    const params = new URLSearchParams({
      name,
      query,
      filter_mode: filterMode,
      post_threshold: String(postThreshold),
      limit: String(limit),
    });
    return requestJson<{ name: string; total: number; data: LibraryEntry[] }>(
      `/universal_gallery/api/library/artists?${params}`,
    );
  },

  async generateArtistString(payload: {
    name: string;
    query: string;
    count: number;
    mode: string;
    preselected_names: string[];
    filter_mode: string;
    post_threshold: number;
    creative_bracket_style: string;
    creative_nest_levels: number;
    standard_weight_min: number;
    standard_weight_max: number;
    nai_weight_min: number;
    nai_weight_max: number;
    enable_custom_format: boolean;
    custom_format_string: string;
  }) {
    return requestJson<{ ok: boolean; names: string[]; formatted: string; available: number }>(
      "/universal_gallery/api/library/generate-artists",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
  },

  async saveLibrary(name: string, data: LibraryEntry[]) {
    return requestJson<LibraryMutationResult>("/universal_gallery/api/library", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name, data }),
    });
  },

  async deleteLibrary(name: string) {
    return requestJson<{ ok: boolean }>(
      `/universal_gallery/api/library?name=${encodeURIComponent(name)}`,
      { method: "DELETE" },
    );
  },

  async saveLibraryEntry(name: string, entry: LibraryEntry, index?: number) {
    return requestJson<LibraryMutationResult>("/universal_gallery/api/library/entry", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(index === undefined ? { name, entry } : { name, entry, index }),
    });
  },

  async deleteLibraryEntry(name: string, index: number) {
    return requestJson<LibraryMutationResult>("/universal_gallery/api/library/entry", {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name, index }),
    });
  },

  async createFolder(path: string) {
    return requestJson<FolderMutationResult>("/universal_gallery/api/folders/create", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path }),
    });
  },

  async deleteFolder(path: string) {
    return requestJson<FolderMutationResult>("/universal_gallery/api/folders/delete", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path }),
    });
  },

  async mergeFolder(sourcePath: string, targetPath: string) {
    return requestJson<FolderMutationResult>("/universal_gallery/api/folders/merge", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ source_path: sourcePath, target_path: targetPath }),
    });
  },

  async renameFolder(sourcePath: string, targetPath: string) {
    return requestJson<FolderMutationResult>("/universal_gallery/api/folders/rename", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ source_path: sourcePath, target_path: targetPath }),
    });
  },

  async importLibrary(file: File, mode: LibraryImportMode, targetName = "", newName = "") {
    const formData = new FormData();
    formData.append("file", file, file.name);
    formData.append("mode", mode);
    if (targetName.trim()) {
      formData.append("target_name", targetName.trim());
    }
    if (newName.trim()) {
      formData.append("new_name", newName.trim());
    }

    return requestJson<LibraryMutationResult>("/universal_gallery/api/library/import", {
      method: "POST",
      body: formData,
    });
  },

  async listTrash(signal?: AbortSignal) {
    const response = await requestJson<{ items?: TrashItem[] }>(
      "/universal_gallery/api/trash", signal ? { signal } : undefined,
    );
    return response.items ?? [];
  },

  async restoreTrashItem(id: string) {
    return requestJson<{ ok: boolean }>("/universal_gallery/api/trash/restore", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id }),
    });
  },

  async purgeTrashItem(id: string) {
    return requestJson<{ ok: boolean }>("/universal_gallery/api/trash/purge", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id }),
    });
  },

  async listGallerySources(forceRefresh = false) {
    const params = new URLSearchParams();
    if (forceRefresh) {
      params.set("force_refresh", "true");
    }
    const query = params.size ? `?${params}` : "";
    const response = await requestJson<{ sources?: GallerySource[]; active_source_count?: number }>(
      `/universal_gallery/api/settings/gallery-sources${query}`,
    );
    return response.sources ?? [];
  },

  async saveGallerySource(source: Partial<GallerySource>) {
    return requestJson<{ ok: boolean; source: GallerySource; sources: GallerySource[] }>(
      "/universal_gallery/api/settings/gallery-sources",
      {
        method: source.id ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(source),
      },
    );
  },

  async deleteGallerySource(id: string) {
    return requestJson<{ ok: boolean; id: string; sources: GallerySource[] }>(
      "/universal_gallery/api/settings/gallery-sources",
      {
        method: "DELETE",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id }),
      },
    );
  },

  async testGallerySourcePath(path: string) {
    return requestJson<{ ok: boolean; path: string; exists: boolean; writable: boolean; image_count: number }>(
      "/universal_gallery/api/settings/gallery-sources/test-path",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ path }),
      },
    );
  },

  async diagnoseGallerySources() {
    const response = await requestJson<{ ok: boolean; sources?: GallerySourceDiagnostic[] }>(
      "/universal_gallery/api/settings/gallery-sources/diagnostics",
    );
    return response.sources ?? [];
  },
};
