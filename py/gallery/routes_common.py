"""Shared route guards, task dispatchers, parsing helpers, and startup fallbacks."""
from __future__ import annotations

import os
import traceback
from urllib.parse import urlparse

from aiohttp import web

from ..constants import IMPORT_IMAGE_SUBFOLDER
from ..paths import build_relative_display, get_comfy_base_dir, get_output_dir
from . import service as gallery_service
from .catalog import CatalogUnavailable
from .execution import await_task, execute, run_upload_task as _run_upload_task
from .jobs import QueueFull
from .service import (
    diagnose_gallery_sources,
    get_color_index_status,
    list_gallery_sources,
)

_WRITE_TASKS = {
    "get_import_target_for_filename",
    "build_import_result",
    "persist_image_state",
    "batch_update_images",
    "rename_image",
    "batch_rename_images",
    "move_images",
    "delete_images",
    "create_folder",
    "delete_folder",
    "merge_folder",
    "rename_folder",
    "restore_trash_item",
    "purge_trash_item",
    "save_gallery_source",
    "delete_gallery_source",
    "save_library",
    "delete_library",
    "import_library_data",
    "create_library_entry",
    "update_library_entry",
    "delete_library_entry",
    "create_gallery_board",
    "update_gallery_board",
    "delete_gallery_board",
    "update_board_images",
}
_INDEX_READS = {
    "get_gallery_context",
    "list_images_page",
    "list_boards",
    "list_variant_groups",
    "get_variant_group_images",
    "prewarm_image_fingerprints",
    "get_image_metadata",
}


async def run_gallery_task(function, *args, **kwargs):
    runtime = gallery_service.get_runtime()
    name = getattr(getattr(function, "func", function), "__name__", "")
    if name in _INDEX_READS:
        await runtime.prepare_index(kwargs.get("subfolder", ""), kwargs.pop("force_refresh", False))
    if name == "prewarm_image_fingerprints":
        job = runtime.enqueue_fingerprints(kwargs)
        return await await_task(runtime.get_jobs().future(job["id"]))
    if name in {"list_variant_groups", "get_variant_group_images"}:
        allowed = {"search", "category", "subfolder", "board_id", "date_from", "date_to", "favorites_only", "color_family"}
        job = runtime.enqueue_fingerprints({key: value for key, value in kwargs.items() if key in allowed})
        await await_task(runtime.get_jobs().future(job["id"]))
        return await execute(runtime, function, *args, **kwargs)
    lane = (
        "write"
        if name in _WRITE_TASKS
        else "scan"
        if name == "get_image_freshness"
        else "analysis"
        if name in {"list_variant_groups", "get_variant_group_images", "get_image_metadata"}
        else "read"
    )
    result = await execute(runtime, function, *args, lane=lane, **kwargs)
    if lane == "write" and runtime.env.IMAGE_INDEX_CACHE.get("dirty"):
        await runtime.prepare_index()
        if isinstance(result, dict) and "subfolders" in result:
            result["subfolders"] = await execute(runtime, gallery_service.collect_subfolders, gallery_service.get_output_dir())
    return result


async def run_upload_task(function, *args):
    return await _run_upload_task(function, *args, runtime=gallery_service.get_runtime())


def _env_int(name: str, default: int) -> int:
    try:
        return max(1, int(os.environ.get(name, default)))
    except (TypeError, ValueError):
        return default


MAX_IMPORT_FILE_BYTES = _env_int("UNIVERSAL_EXTRACTOR_MAX_IMPORT_FILE_BYTES", 100 * 1024 * 1024)
MAX_IMPORT_TOTAL_BYTES = _env_int("UNIVERSAL_EXTRACTOR_MAX_IMPORT_TOTAL_BYTES", 500 * 1024 * 1024)
MAX_IMPORT_FILE_COUNT = _env_int("UNIVERSAL_EXTRACTOR_MAX_IMPORT_FILE_COUNT", 100)
MAX_LIBRARY_IMPORT_BYTES = _env_int("UNIVERSAL_EXTRACTOR_MAX_LIBRARY_IMPORT_BYTES", 25 * 1024 * 1024)
MAX_LIBRARY_ENTRY_LIMIT = _env_int("UNIVERSAL_EXTRACTOR_MAX_LIBRARY_ENTRY_LIMIT", 500)
MAX_LIBRARY_SEARCH_LIMIT = _env_int("UNIVERSAL_EXTRACTOR_MAX_LIBRARY_SEARCH_LIMIT", 200)
GALLERY_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
}


def _bad_request(message: str) -> web.Response:
    return web.json_response({"error": message}, status=400)


def _payload_too_large(message: str) -> web.Response:
    return web.json_response({"error": message}, status=413)


def _gallery_headers(extra: dict[str, str] | None = None) -> dict[str, str]:
    return {**GALLERY_SECURITY_HEADERS, **(extra or {})}


def _same_origin_url(value: str, request: web.Request) -> bool:
    parsed = urlparse(value)
    if not parsed.scheme or not parsed.netloc:
        return False
    return parsed.scheme.lower() in {"http", "https"} and parsed.netloc.lower() == request.host.lower()


def _is_same_origin_request(request: web.Request) -> bool:
    sec_fetch_site = request.headers.get("Sec-Fetch-Site", "").strip().lower()
    if sec_fetch_site and sec_fetch_site not in {"same-origin", "none"}:
        return False

    origin = request.headers.get("Origin", "").strip()
    if origin and not _same_origin_url(origin, request):
        return False

    referer = request.headers.get("Referer", "").strip()
    if referer and not _same_origin_url(referer, request):
        return False

    return True


def _guarded(handler):
    async def wrapped(request: web.Request):
        if not _is_same_origin_request(request):
            return web.json_response({"error": "same-origin request required"}, status=403)
        try:
            if request.can_read_body and request.content_type == "application/json":
                payload = await request.json()
                if not isinstance(payload, dict):
                    return _bad_request("json body must be an object")
                paths = payload.get("relative_paths")
                if paths is not None and (
                    not isinstance(paths, list)
                    or len(paths) > 2000
                    or any(not isinstance(path, str) or len(path) > 4096 for path in paths)
                ):
                    return _bad_request("relative_paths must contain at most 2000 path strings")
            return await handler(request)
        except web.HTTPException:
            raise
        except (CatalogUnavailable, QueueFull) as error:
            return web.json_response({"error": str(error)}, status=503, headers={"Retry-After": "2"})
        except FileNotFoundError as error:
            return web.json_response({"error": str(error)}, status=404)
        except (ValueError, TypeError) as error:
            return _bad_request(str(error))
        except FileExistsError as error:
            return web.json_response({"error": str(error)}, status=409)
        except (OSError, RuntimeError) as error:
            traceback.print_exc()
            return web.json_response({"error": str(error)}, status=500)

    wrapped.__name__ = getattr(handler, "__name__", "wrapped")
    return wrapped


def _parse_int(value, field: str, default: int, min_value: int | None = None, max_value: int | None = None) -> int:
    if value in (None, ""):
        parsed = default
    else:
        try:
            parsed = int(value)
        except (TypeError, ValueError) as error:
            raise ValueError(f"{field} must be an integer") from error

    if min_value is not None:
        parsed = max(min_value, parsed)
    if max_value is not None:
        parsed = min(max_value, parsed)
    return parsed


def _parse_float(value, field: str, default: float) -> float:
    if value in (None, ""):
        return default
    try:
        return float(value)
    except (TypeError, ValueError) as error:
        raise ValueError(f"{field} must be a number") from error


def _safe_add_route(router, method: str, path: str, handler):
    try:
        route_handler = _guarded(handler) if path.startswith("/universal_gallery/api/") else handler
        getattr(router, f"add_{method.lower()}")(path, route_handler)
    except Exception as error:
        print(f"[Universal Extractor] Skipping duplicate/conflicting route {method.upper()} {path}: {error}")


def _safe_add_static(router, prefix: str, path: str):
    try:
        router.add_static(prefix, path, show_index=False)
    except Exception as error:
        print(f"[Universal Extractor] Skipping duplicate/conflicting static route {prefix} -> {path}: {error}")


def _short_error(error: BaseException) -> str:
    message = str(error).strip()
    return message or error.__class__.__name__


def _log_gallery_startup_error(endpoint: str, error: BaseException):
    print(f"[Universal Extractor] Gallery {endpoint} failed; returning diagnostic fallback: {_short_error(error)}")
    traceback.print_exception(type(error), error, error.__traceback__)


def _safe_call(default, func, *args, **kwargs):
    try:
        return func(*args, **kwargs)
    except Exception:
        return default


def _fallback_color_index_status() -> dict:
    return _safe_call(
        {
            "running": False,
            "queued": 0,
            "total": 0,
            "indexed": 0,
            "missing": 0,
            "complete": False,
            "version": "",
            "target_version": "",
            "threshold": 0.25,
        },
        get_color_index_status,
    )


def _fallback_source_diagnostics() -> list[dict]:
    diagnostics = _safe_call({"sources": []}, diagnose_gallery_sources)
    sources = diagnostics.get("sources", []) if isinstance(diagnostics, dict) else []
    return sources if isinstance(sources, list) else []


def _fallback_sources() -> list[dict]:
    sources = _safe_call([], list_gallery_sources)
    return sources if isinstance(sources, list) else []


def _fallback_gallery_context(error: BaseException) -> dict:
    output_dir = _safe_call("", get_output_dir)
    base_dir = _safe_call("", get_comfy_base_dir)
    import_dir = os.path.join(output_dir, IMPORT_IMAGE_SUBFOLDER) if output_dir else ""
    sources = _fallback_sources()
    return {
        "base_dir": base_dir,
        "output_dir_absolute": output_dir,
        "output_dir_relative": build_relative_display(output_dir, base_dir) if output_dir and base_dir else "",
        "import_image_subfolder": IMPORT_IMAGE_SUBFOLDER,
        "import_image_target_relative": build_relative_display(import_dir, base_dir) if import_dir and base_dir else "",
        "categories": [],
        "subfolders": [],
        "subfolder_details": [],
        "move_targets": [],
        "sources": sources,
        "active_source_count": sum(1 for source in sources if source.get("enabled") and source.get("exists")),
        "pinned_count": 0,
        "color_index_status": _fallback_color_index_status(),
        "boards": [],
        "index_error": _short_error(error),
        "diagnostics": _fallback_source_diagnostics(),
    }


def _fallback_image_page(page: int, limit: int, error: BaseException) -> dict:
    return {
        "images": [],
        "total": 0,
        "page": page,
        "limit": limit,
        "color_index_status": _fallback_color_index_status(),
        "index_error": _short_error(error),
        "diagnostics": _fallback_source_diagnostics(),
    }
