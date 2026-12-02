from __future__ import annotations

import asyncio
import os
import traceback
from pathlib import Path
from urllib.parse import urlparse

from aiohttp import web

from ..constants import GALLERY_INDEX_FILE, GALLERY_UI_DIR, IMPORT_IMAGE_SUBFOLDER, TRASH_DIR
from ..paths import build_relative_display, get_comfy_base_dir, get_output_dir
from .update_checker import check_update_status
from .update_checker import _read_current_version
from .release_notes import installed_release_notes
from .execution import await_task, execute, run_upload_task as _run_upload_task
from .catalog import CatalogUnavailable
from .jobs import QueueFull
from .uploads import UploadSession, recover_uploads
from . import service as gallery_service
from .service import (
    LibraryValidationError,
    batch_update_images,
    batch_rename_images,
    create_gallery_board,
    build_import_result,
    create_folder,
    delete_gallery_board,
    delete_gallery_source,
    delete_images,
    delete_folder,
    delete_library,
    diagnose_gallery_sources,
    enqueue_thumbnail_prewarm,
    get_import_target_for_filename,
    get_gallery_context,
    get_image_freshness,
    get_color_index_status,
    get_image_metadata,
    get_fingerprint_index_status,
    get_thumbnail_prewarm_status,
    get_variant_group_images,
    image_ref_for_full_path,
    get_library,
    get_library_entries_page,
    get_library_raw_text,
    get_thumbnail_path,
    get_trash_item,
    import_library_data,
    list_images,
    list_images_page,
    locate_image,
    list_variant_groups,
    list_boards,
    list_gallery_sources,
    list_libraries,
    list_trash_items,
    merge_folder,
    move_images,
    persist_image_state,
    purge_trash_item,
    prewarm_image_fingerprints,
    resolve_trash_storage_path,
    restore_trash_item,
    save_gallery_source,
    update_board_images,
    update_gallery_board,
    search_library_artists,
    test_gallery_source_path,
    generate_artist_string,
    rename_image,
    rename_folder,
    resolve_image_path,
    save_library,
    create_library_entry,
    update_library_entry,
    delete_library_entry,
)


_WRITE_TASKS = {
    "get_import_target_for_filename", "build_import_result", "persist_image_state", "batch_update_images",
    "rename_image", "batch_rename_images", "move_images", "delete_images", "create_folder", "delete_folder",
    "merge_folder", "rename_folder", "restore_trash_item", "purge_trash_item", "save_gallery_source",
    "delete_gallery_source", "save_library", "delete_library", "import_library_data", "create_library_entry",
    "update_library_entry", "delete_library_entry", "create_gallery_board", "update_gallery_board",
    "delete_gallery_board", "update_board_images",
}
_INDEX_READS = {"get_gallery_context", "list_images_page", "list_boards", "list_variant_groups", "get_variant_group_images", "prewarm_image_fingerprints", "get_image_metadata"}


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
    lane = "write" if name in _WRITE_TASKS else "scan" if name == "get_image_freshness" else "analysis" if name in {"list_variant_groups", "get_variant_group_images", "get_image_metadata"} else "read"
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
    # Compare host/port: TLS may terminate at a reverse proxy. This is a CSRF
    # check, not authentication. Do not trust arbitrary forwarded headers here.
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
                if paths is not None and (not isinstance(paths, list) or len(paths) > 2000
                        or any(not isinstance(path, str) or len(path) > 4096 for path in paths)):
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


async def serve_gallery_index(_request: web.Request) -> web.StreamResponse:
    if not os.path.exists(GALLERY_INDEX_FILE):
        raise web.HTTPNotFound(text="Universal Gallery UI build not found. Run 'npm run build' in gallery_ui/.")
    return web.FileResponse(GALLERY_INDEX_FILE, headers=_gallery_headers({"Cache-Control": "no-store, max-age=0"}))


async def serve_gallery_asset(request: web.Request) -> web.StreamResponse:
    relative_path = request.match_info.get("path", "")
    asset_path = Path(GALLERY_UI_DIR, "assets", relative_path).resolve()
    assets_dir = Path(GALLERY_UI_DIR, "assets").resolve()
    try:
        asset_path.relative_to(assets_dir)
    except ValueError:
        raise web.HTTPNotFound()
    if not asset_path.is_file():
        raise web.HTTPNotFound()
    return web.FileResponse(asset_path, headers=_gallery_headers({"Cache-Control": "public, max-age=31536000, immutable"}))


async def redirect_gallery_root(_request: web.Request) -> web.StreamResponse:
    raise web.HTTPFound("/gallery/")


async def api_gallery_context(request: web.Request) -> web.Response:
    force_refresh = request.query.get("force_refresh", "").lower() in {"1", "true", "yes"}
    try:
        return web.json_response(await run_gallery_task(get_gallery_context, force_refresh=force_refresh))
    except web.HTTPException:
        raise
    except Exception as error:
        _log_gallery_startup_error("context", error)
        return web.json_response(await run_gallery_task(_fallback_gallery_context, error))


async def api_list_images(request: web.Request) -> web.Response:
    search = request.query.get("search", "")
    category = request.query.get("category", "")
    subfolder = request.query.get("subfolder", "")
    board_id = request.query.get("board_id", "")
    date_from = request.query.get("date_from", "")
    date_to = request.query.get("date_to", "")
    color_family = request.query.get("color_family", "")
    favorites_only = (
        request.query.get("favorites", "").lower() in {"1", "true", "yes"}
        or request.query.get("pinned", "").lower() in {"1", "true", "yes"}
    )
    force_refresh = request.query.get("force_refresh", "").lower() in {"1", "true", "yes"}
    sort_by = request.query.get("sort_by", "created_at")
    sort_order = request.query.get("sort_order", "desc")
    try:
        page = _parse_int(request.query.get("page"), "page", 1, min_value=1)
        limit = _parse_int(request.query.get("limit"), "limit", 60, min_value=1, max_value=120)
        page_result = await run_gallery_task(list_images_page,
            page=page,
            limit=limit,
            search=search,
            category=category,
            subfolder=subfolder,
            board_id=board_id,
            date_from=date_from,
            date_to=date_to,
            favorites_only=favorites_only,
            color_family=color_family,
            sort_by=sort_by,
            sort_order=sort_order,
            force_refresh=force_refresh,
        )
    except ValueError as error:
        return _bad_request(str(error))
    except web.HTTPException:
        raise
    except Exception as error:
        _log_gallery_startup_error("image list", error)
        return web.json_response(await run_gallery_task(_fallback_image_page, page, limit, error))

    return web.json_response(page_result)


async def api_locate_image(request: web.Request) -> web.Response:
    try:
        limit = int(request.query.get("limit", "60"))
    except ValueError:
        raise ValueError("invalid locate limit") from None
    return web.json_response(await run_gallery_task(locate_image,
        asset_id=request.query.get("asset_id", ""), relative_path=request.query.get("relative_path", ""),
        limit=limit, sort_by=request.query.get("sort_by", "created_at"), sort_order=request.query.get("sort_order", "desc")))


async def api_image_freshness(request: web.Request) -> web.Response:
    subfolder = request.query.get("subfolder", "")
    known = request.query.get("known", "")
    try:
        return web.json_response(await run_gallery_task(get_image_freshness, subfolder=subfolder, known=known))
    except ValueError as error:
        return _bad_request(str(error))


def _variant_filter_kwargs(request: web.Request) -> dict:
    return {
        "search": request.query.get("search", ""),
        "category": request.query.get("category", ""),
        "subfolder": request.query.get("subfolder", ""),
        "board_id": request.query.get("board_id", ""),
        "date_from": request.query.get("date_from", ""),
        "date_to": request.query.get("date_to", ""),
        "favorites_only": request.query.get("favorites", "").lower() in {"1", "true", "yes"}
        or request.query.get("pinned", "").lower() in {"1", "true", "yes"},
        "color_family": request.query.get("color_family", ""),
        "sort_by": request.query.get("sort_by", "created_at"),
        "sort_order": request.query.get("sort_order", "desc"),
    }


async def api_variant_groups(request: web.Request) -> web.Response:
    try:
        limit = _parse_int(request.query.get("limit"), "limit", 80, min_value=1, max_value=200)
        return web.json_response(
            await run_gallery_task(list_variant_groups,
                **_variant_filter_kwargs(request),
                group_type=request.query.get("type", ""),
                limit=limit,
                force_refresh=request.query.get("force_refresh", "").lower() in {"1", "true", "yes"},
            )
        )
    except ValueError as error:
        return _bad_request(str(error))


async def api_variant_group_images(request: web.Request) -> web.Response:
    group_id = request.query.get("group_id", "")
    if not group_id:
        return _bad_request("group_id required")
    try:
        page = _parse_int(request.query.get("page"), "page", 1, min_value=1)
        limit = _parse_int(request.query.get("limit"), "limit", 60, min_value=1, max_value=120)
        return web.json_response(
            await run_gallery_task(get_variant_group_images,
                **_variant_filter_kwargs(request),
                group_id=group_id,
                group_type=request.query.get("type", ""),
                page=page,
                limit=limit,
            )
        )
    except ValueError as error:
        return _bad_request(str(error))


async def api_fingerprint_prewarm(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except Exception:
        return _bad_request("json body required")
    if not isinstance(body, dict):
        return _bad_request("json body must be an object")
    relative_paths = body.get("relative_paths")
    if relative_paths is not None and not isinstance(relative_paths, list):
        return _bad_request("relative_paths must be a list")
    try:
        limit = _parse_int(body.get("limit"), "limit", 240, min_value=1, max_value=1000)
        return web.json_response(
            await run_gallery_task(prewarm_image_fingerprints,
                relative_paths=[str(path) for path in relative_paths] if relative_paths else None,
                subfolder=str(body.get("subfolder") or ""),
                search=str(body.get("search") or ""),
                category=str(body.get("category") or ""),
                board_id=str(body.get("board_id") or ""),
                date_from=str(body.get("date_from") or ""),
                date_to=str(body.get("date_to") or ""),
                favorites_only=bool(body.get("favorites") or body.get("pinned")),
                color_family=str(body.get("color_family") or ""),
                limit=limit,
            )
        )
    except ValueError as error:
        return _bad_request(str(error))


async def api_fingerprint_status(_request: web.Request) -> web.Response:
    return web.json_response(await run_gallery_task(get_fingerprint_index_status))


async def api_image_metadata(request: web.Request) -> web.Response:
    relative_path = request.query.get("relative_path", "")
    if not relative_path:
        return web.json_response({"error": "relative_path required"}, status=400)

    try:
        _, full_path = await run_gallery_task(resolve_image_path, relative_path)
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return _bad_request(str(error))

    if not os.path.exists(full_path):
        return web.json_response({"error": "not found"}, status=404)

    return web.json_response(await run_gallery_task(get_image_metadata, relative_path))


async def api_thumbnail(request: web.Request) -> web.StreamResponse:
    relative_path = request.query.get("relative_path", "")
    try:
        size = _parse_int(request.query.get("size"), "size", 480, min_value=64, max_value=1024)
    except ValueError as error:
        return _bad_request(str(error))

    if not relative_path:
        return _bad_request("relative_path required")

    try:
        _, thumb_path = await execute(gallery_service.get_runtime(), get_thumbnail_path, relative_path, size, lane="thumb")
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except (RuntimeError, ValueError) as error:
        return web.json_response({"error": str(error)}, status=400)

    return web.FileResponse(
        Path(thumb_path),
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


async def api_prewarm_thumbnails(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except Exception:
        return _bad_request("json body required")
    if not isinstance(body, dict):
        return _bad_request("json body must be an object")
    relative_paths = body.get("relative_paths", [])
    if not isinstance(relative_paths, list):
        return _bad_request("relative_paths must be a list")
    try:
        size = _parse_int(body.get("size"), "size", 480, min_value=64, max_value=1024)
        limit = _parse_int(body.get("limit"), "limit", 80, min_value=1, max_value=200)
        return web.json_response(await run_gallery_task(enqueue_thumbnail_prewarm, [str(path) for path in relative_paths], size=size, limit=limit))
    except ValueError as error:
        return _bad_request(str(error))


async def api_thumbnail_prewarm_status(_request: web.Request) -> web.Response:
    return web.json_response(await run_gallery_task(get_thumbnail_prewarm_status))


async def api_color_index_status(_request: web.Request) -> web.Response:
    return web.json_response(await run_gallery_task(get_color_index_status))


async def api_image_file(request: web.Request) -> web.StreamResponse:
    relative_path = request.query.get("relative_path", "")
    if not relative_path:
        return _bad_request("relative_path required")

    try:
        _, full_path = await run_gallery_task(resolve_image_path, relative_path)
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return _bad_request(str(error))

    if not os.path.exists(full_path):
        return web.json_response({"error": "not found"}, status=404)

    return web.FileResponse(Path(full_path))


async def api_list_trash(_request: web.Request) -> web.Response:
    return web.json_response({"items": await run_gallery_task(list_trash_items)})


async def api_trash_file(request: web.Request) -> web.StreamResponse:
    item_id = request.query.get("id", "")
    item = await run_gallery_task(get_trash_item, item_id)
    if not item:
        return web.Response(status=404)

    try:
        storage_path = Path(await run_gallery_task(resolve_trash_storage_path, item))
    except ValueError as error:
        return _bad_request(str(error))

    if not storage_path.exists():
        return web.Response(status=404)

    if request.query.get("thumb", "").lower() in {"1", "true", "yes"}:
        return web.FileResponse(storage_path)

    return web.FileResponse(storage_path)


async def api_restore_trash_item(request: web.Request) -> web.Response:
    body = await request.json()
    item_id = str(body.get("id", "")).strip()
    if not item_id:
        return web.json_response({"error": "id required"}, status=400)
    try:
        return web.json_response(await run_gallery_task(restore_trash_item, item_id))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_purge_trash_item(request: web.Request) -> web.Response:
    body = await request.json()
    item_id = str(body.get("id", "")).strip()
    if not item_id:
        return web.json_response({"error": "id required"}, status=400)
    try:
        return web.json_response(await run_gallery_task(purge_trash_item, item_id))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_update_image_state(request: web.Request) -> web.Response:
    body = await request.json()
    relative_path = str(body.get("relative_path", "")).strip()
    updates = body.get("updates", {})
    if not relative_path or not isinstance(updates, dict):
        return web.json_response({"error": "relative_path and updates required"}, status=400)

    try:
        _, full_path = await run_gallery_task(resolve_image_path, relative_path)
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return _bad_request(str(error))

    if not os.path.exists(full_path):
        return web.json_response({"error": "image not found"}, status=404)

    return web.json_response(await run_gallery_task(persist_image_state, relative_path, updates))


def _validate_upload_destination(path, kind):
    gallery_service.get_runtime().require_file_operations_ready()
    if kind == "library":
        gallery_service._ensure_within_directory(gallery_service.DATA_DIR, path, "library")
        if not path.lower().endswith(".json"):
            raise ValueError("invalid library upload")
        return
    ref = image_ref_for_full_path(path)
    source_id, _ = gallery_service.parse_image_ref(ref)
    source = gallery_service.get_gallery_source(source_id)
    if not source.get("enabled") or not source.get("writable"):
        raise ValueError("upload source is unavailable or read-only")
    gallery_service.resolve_image_path(ref)


async def api_import_files(request: web.Request) -> web.Response:
    runtime = gallery_service.get_runtime()
    runtime.require_catalog()
    if not runtime.upload_sessions.acquire(blocking=False):
        raise web.HTTPServiceUnavailable(headers={"Retry-After": "2"})
    try:
        return await _receive_import_files(request)
    finally:
        runtime.upload_sessions.release()


async def _receive_import_files(request: web.Request) -> web.Response:
    if request.content_length and request.content_length > MAX_IMPORT_TOTAL_BYTES:
        return _payload_too_large("import payload too large")
    session = UploadSession(gallery_service.DATA_DIR, _validate_upload_destination)
    reader = await request.multipart()
    skipped = []
    target_source_id, target_subfolder = "", IMPORT_IMAGE_SUBFOLDER
    file_count, total_bytes = 0, 0
    try:
        while True:
            part = await reader.next()
            if part is None:
                break
            if not getattr(part, "filename", None):
                field_value = (await part.text()).strip()
                if part.name == "target_source_id":
                    target_source_id = field_value
                elif part.name == "target_subfolder":
                    target_subfolder = field_value or IMPORT_IMAGE_SUBFOLDER
                continue
            file_count += 1
            if file_count > MAX_IMPORT_FILE_COUNT:
                raise web.HTTPRequestEntityTooLarge(max_size=MAX_IMPORT_FILE_COUNT, actual_size=file_count)
            kind, target_path, skipped_item = await run_gallery_task(
                get_import_target_for_filename, part.filename, target_source_id, target_subfolder)
            index = None if skipped_item else await run_upload_task(session.add, target_path, kind)
            file_bytes = 0
            while True:
                chunk = await part.read_chunk()
                if not chunk:
                    break
                file_bytes += len(chunk)
                total_bytes += len(chunk)
                if total_bytes > MAX_IMPORT_TOTAL_BYTES or (not skipped_item and file_bytes > MAX_IMPORT_FILE_BYTES):
                    raise web.HTTPRequestEntityTooLarge(max_size=MAX_IMPORT_FILE_BYTES, actual_size=file_bytes)
                if index is not None:
                    await run_upload_task(session.write, index, chunk)
            if skipped_item:
                skipped.append(skipped_item)
        def commit_upload():
            with gallery_service.FILE_OPERATION_LOCK:
                gallery_service.get_runtime().require_file_operations_ready()
                # A scan that began before publication must retry its snapshot.
                return session.commit(lambda: gallery_service.get_runtime().require_catalog().apply([]))
        entries = await run_upload_task(commit_upload)
        images, libraries = [], []
        for entry in entries:
            target = entry["target"]
            if entry["kind"] == "image":
                images.append({"filename": os.path.basename(target), "relative_path": await run_gallery_task(image_ref_for_full_path, target)})
            else:
                libraries.append({"filename": os.path.basename(target)})
        return web.json_response(await run_gallery_task(build_import_result, images, libraries, skipped))
    except BaseException as error:
        await run_upload_task(session.abort)
        if isinstance(error, web.HTTPRequestEntityTooLarge):
            return _payload_too_large("import size or count limit exceeded")
        if isinstance(error, (FileNotFoundError, ValueError)):
            return _bad_request(str(error))
        raise


async def api_delete_images(request: web.Request) -> web.Response:
    body = await request.json()
    relative_paths = body.get("relative_paths", [])
    if not isinstance(relative_paths, list) or not relative_paths:
        return web.json_response({"error": "relative_paths required"}, status=400)
    try:
        return web.json_response(await run_gallery_task(delete_images, relative_paths))
    except ValueError as error:
        return _bad_request(str(error))


async def api_batch_update_images(request: web.Request) -> web.Response:
    body = await request.json()
    relative_paths = body.get("relative_paths", [])
    updates = body.get("updates", {})
    if not isinstance(relative_paths, list) or not relative_paths or not isinstance(updates, dict):
        return web.json_response({"error": "relative_paths and updates required"}, status=400)
    try:
        return web.json_response(await run_gallery_task(batch_update_images, relative_paths, updates))
    except ValueError as error:
        return _bad_request(str(error))


async def api_list_boards(request: web.Request) -> web.Response:
    force_refresh = request.query.get("force_refresh", "").lower() in {"1", "true", "yes"}
    try:
        return web.json_response({"boards": await run_gallery_task(list_boards, force_refresh=force_refresh)})
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)


async def api_create_board(request: web.Request) -> web.Response:
    body = await request.json()
    name = str(body.get("name", "")).strip()
    description = str(body.get("description", "")).strip()
    try:
        return web.json_response(await run_gallery_task(create_gallery_board, name, description))
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_update_board(request: web.Request) -> web.Response:
    body = await request.json()
    board_id = str(body.get("id", "")).strip()
    updates = body.get("updates", {})
    if not board_id or not isinstance(updates, dict):
        return web.json_response({"error": "id and updates required"}, status=400)
    try:
        return web.json_response(await run_gallery_task(update_gallery_board, board_id, updates))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_delete_board(request: web.Request) -> web.Response:
    body = await request.json()
    board_id = str(body.get("id", "")).strip()
    if not board_id:
        return web.json_response({"error": "id required"}, status=400)
    try:
        return web.json_response(await run_gallery_task(delete_gallery_board, board_id))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)


async def api_update_board_pins(request: web.Request) -> web.Response:
    body = await request.json()
    board_id = str(body.get("id", "")).strip()
    relative_paths = body.get("relative_paths", [])
    pinned = bool(body.get("pinned", True))
    if not board_id or not isinstance(relative_paths, list):
        return web.json_response({"error": "id and relative_paths required"}, status=400)
    try:
        return web.json_response(await run_gallery_task(update_board_images, board_id, relative_paths, pinned=pinned))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_move_images(request: web.Request) -> web.Response:
    body = await request.json()
    relative_paths = body.get("relative_paths", [])
    target_subfolder = str(body.get("target_subfolder", "")).strip()
    target_source_id = str(body.get("target_source_id", "")).strip()
    if not isinstance(relative_paths, list) or not relative_paths:
        return web.json_response({"error": "relative_paths required"}, status=400)

    try:
        return web.json_response(await run_gallery_task(move_images, relative_paths, target_subfolder, target_source_id))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_rename_image(request: web.Request) -> web.Response:
    body = await request.json()
    relative_path = str(body.get("relative_path", "")).strip()
    new_filename = str(body.get("new_filename", "")).strip()
    if not relative_path or not new_filename:
        return web.json_response({"error": "relative_path and new_filename required"}, status=400)

    try:
        return web.json_response(await run_gallery_task(rename_image, relative_path, new_filename))
    except FileNotFoundError:
        return web.json_response({"error": "image not found"}, status=404)
    except FileExistsError:
        return web.json_response({"error": "target filename already exists"}, status=409)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_batch_rename_images(request: web.Request) -> web.Response:
    body = await request.json()
    relative_paths = body.get("relative_paths", [])
    template = str(body.get("template", "")).strip()
    try:
        start_number = _parse_int(body.get("start_number"), "start_number", 1)
        padding = _parse_int(body.get("padding"), "padding", 2)
        current_page = _parse_int(body.get("current_page"), "current_page", 1)
    except ValueError as error:
        return _bad_request(str(error))

    if not isinstance(relative_paths, list) or not relative_paths or not template:
        return web.json_response({"error": "relative_paths and template required"}, status=400)

    try:
        return web.json_response(
            await run_gallery_task(batch_rename_images,
                relative_paths=relative_paths,
                template=template,
                start_number=start_number,
                padding=padding,
                current_page=current_page,
            )
        )
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except FileExistsError as error:
        return web.json_response({"error": str(error)}, status=409)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_list_libraries(_request: web.Request) -> web.Response:
    return web.json_response({"libraries": await run_gallery_task(list_libraries)})


async def api_get_library(request: web.Request) -> web.Response:
    name = request.query.get("name", "")
    if not name:
        return web.json_response({"error": "name required"}, status=400)
    library = await run_gallery_task(get_library, name)
    return web.json_response({"name": name, "data": library})


async def api_get_library_entries(request: web.Request) -> web.Response:
    name = request.query.get("name", "")
    if not name:
        return web.json_response({"error": "name required"}, status=400)

    search = request.query.get("search", "")
    try:
        page = _parse_int(request.query.get("page"), "page", 1, min_value=1)
        limit = _parse_int(request.query.get("limit"), "limit", 120, min_value=1, max_value=MAX_LIBRARY_ENTRY_LIMIT)
    except ValueError as error:
        return _bad_request(str(error))
    return web.json_response(await run_gallery_task(get_library_entries_page, name, search=search, page=page, limit=limit))


async def api_get_library_raw(request: web.Request) -> web.Response:
    name = request.query.get("name", "")
    if not name:
        return web.json_response({"error": "name required"}, status=400)

    try:
        return web.json_response({"name": name, "text": await run_gallery_task(get_library_raw_text, name)})
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)


async def api_search_library_artists(request: web.Request) -> web.Response:
    name = request.query.get("name", "")
    if not name:
        return web.json_response({"error": "name required"}, status=400)

    query = request.query.get("query", "")
    filter_mode = request.query.get("filter_mode", "none")
    try:
        post_threshold = _parse_int(request.query.get("post_threshold"), "post_threshold", 0)
        limit = _parse_int(request.query.get("limit"), "limit", 12, min_value=1, max_value=MAX_LIBRARY_SEARCH_LIMIT)
    except ValueError as error:
        return _bad_request(str(error))
    return web.json_response(
        await run_gallery_task(search_library_artists,
            name=name,
            query=query,
            filter_mode=filter_mode,
            post_threshold=post_threshold,
            limit=limit,
        )
    )


async def api_generate_artist_string(request: web.Request) -> web.Response:
    body = await request.json()
    name = str(body.get("name", "")).strip()
    if not name:
        return web.json_response({"error": "name required"}, status=400)

    try:
        return web.json_response(
            await run_gallery_task(generate_artist_string,
                name=name,
                query=str(body.get("query", "")),
                count=_parse_int(body.get("count"), "count", 3, min_value=1, max_value=20),
                mode=str(body.get("mode", "standard")),
                preselected_names=body.get("preselected_names", []),
                filter_mode=str(body.get("filter_mode", "none")),
                post_threshold=_parse_int(body.get("post_threshold"), "post_threshold", 0, min_value=0),
                creative_bracket_style=str(body.get("creative_bracket_style", "paren")),
                creative_nest_levels=_parse_int(body.get("creative_nest_levels"), "creative_nest_levels", 0, min_value=0, max_value=8),
                standard_weight_min=_parse_float(body.get("standard_weight_min"), "standard_weight_min", 0.5),
                standard_weight_max=_parse_float(body.get("standard_weight_max"), "standard_weight_max", 1.5),
                nai_weight_min=_parse_float(body.get("nai_weight_min"), "nai_weight_min", 0.5),
                nai_weight_max=_parse_float(body.get("nai_weight_max"), "nai_weight_max", 1.5),
                enable_custom_format=bool(body.get("enable_custom_format", False)),
                custom_format_string=str(body.get("custom_format_string", "{name}")),
            )
        )
    except (ValueError, TypeError) as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_save_library(request: web.Request) -> web.Response:
    body = await request.json()
    name = body.get("name", "")
    data = body.get("data")
    if not name or data is None:
        return web.json_response({"error": "name and data required"}, status=400)
    try:
        filename = await run_gallery_task(save_library, name, data)
    except LibraryValidationError as error:
        return web.json_response(
            {"error": "validation failed", "validation_errors": error.issues},
            status=400,
        )
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)
    return web.json_response({"ok": True, "name": filename, "count": len(data)})


async def api_import_library(request: web.Request) -> web.Response:
    if request.content_length and request.content_length > MAX_LIBRARY_IMPORT_BYTES:
        return _payload_too_large("library import payload too large")

    reader = await request.multipart()
    uploaded_name = ""
    uploaded_bytes = b""
    mode = "create"
    target_name = ""
    new_name = ""

    while True:
        part = await reader.next()
        if part is None:
            break

        if getattr(part, "filename", None):
            uploaded_name = str(part.filename)
            chunks = bytearray()
            while True:
                chunk = await part.read_chunk()
                if not chunk:
                    break
                chunks.extend(chunk)
                if len(chunks) > MAX_LIBRARY_IMPORT_BYTES:
                    return _payload_too_large("library import file too large")
            uploaded_bytes = bytes(chunks)
            continue

        field_value = (await part.text()).strip()
        if part.name == "mode":
            mode = field_value or "create"
        elif part.name == "target_name":
            target_name = field_value
        elif part.name == "new_name":
            new_name = field_value

    if not uploaded_name or not uploaded_bytes:
        return web.json_response({"error": "library file required"}, status=400)

    try:
        result = await run_gallery_task(import_library_data,
            source_filename=uploaded_name,
            raw_payload=uploaded_bytes,
            mode=mode,
            target_name=target_name,
            new_name=new_name,
        )
    except LibraryValidationError as error:
        return web.json_response(
            {"error": "validation failed", "validation_errors": error.issues},
            status=400,
        )
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)

    return web.json_response(result)


async def api_upsert_library_entry(request: web.Request) -> web.Response:
    body = await request.json()
    name = str(body.get("name", "")).strip()
    entry = body.get("entry")
    if not name or not isinstance(entry, dict):
        return web.json_response({"error": "name and entry required"}, status=400)

    try:
        if "index" in body and body.get("index") is not None:
            result = await run_gallery_task(update_library_entry, name, int(body.get("index")), entry)
        else:
            result = await run_gallery_task(create_library_entry, name, entry)
    except LibraryValidationError as error:
        return web.json_response(
            {"error": "validation failed", "validation_errors": error.issues},
            status=400,
        )
    except (ValueError, IndexError) as error:
        return web.json_response({"error": str(error)}, status=400)

    return web.json_response(result)


async def api_delete_library_entry(request: web.Request) -> web.Response:
    body = await request.json()
    name = str(body.get("name", "")).strip()
    index = body.get("index")
    if not name or index is None:
        return web.json_response({"error": "name and index required"}, status=400)

    try:
        result = await run_gallery_task(delete_library_entry, name, int(index))
    except (ValueError, IndexError) as error:
        return web.json_response({"error": str(error)}, status=400)

    return web.json_response(result)


async def api_create_folder(request: web.Request) -> web.Response:
    body = await request.json()
    path = str(body.get("path", "")).strip()
    try:
        return web.json_response(await run_gallery_task(create_folder, path))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_delete_folder(request: web.Request) -> web.Response:
    body = await request.json()
    path = str(body.get("path", "")).strip()
    try:
        return web.json_response(await run_gallery_task(delete_folder, path))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_merge_folder(request: web.Request) -> web.Response:
    body = await request.json()
    source_path = str(body.get("source_path", "")).strip()
    target_path = str(body.get("target_path", "")).strip()
    try:
        return web.json_response(await run_gallery_task(merge_folder, source_path, target_path))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_rename_folder(request: web.Request) -> web.Response:
    body = await request.json()
    source_path = str(body.get("source_path", "")).strip()
    target_path = str(body.get("target_path", "")).strip()
    try:
        return web.json_response(await run_gallery_task(rename_folder, source_path, target_path))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except FileExistsError as error:
        return web.json_response({"error": str(error)}, status=409)
    except ValueError as error:
        return web.json_response({"error": str(error)}, status=400)


async def api_delete_library(request: web.Request) -> web.Response:
    name = request.query.get("name", "")
    if not name:
        return web.json_response({"error": "name required"}, status=400)
    await run_gallery_task(delete_library, name)
    return web.json_response({"ok": True})


async def api_list_gallery_sources(request: web.Request) -> web.Response:
    force_refresh = request.query.get("force_refresh", "").lower() in {"1", "true", "yes"}
    context = await run_gallery_task(get_gallery_context, force_refresh=force_refresh)
    return web.json_response({"sources": context.get("sources", []), "active_source_count": context.get("active_source_count", 0)})


async def api_save_gallery_source(request: web.Request) -> web.Response:
    body = await request.json()
    if not isinstance(body, dict):
        return _bad_request("source payload required")
    try:
        return web.json_response(await run_gallery_task(save_gallery_source, body))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return _bad_request(str(error))


async def api_delete_gallery_source(request: web.Request) -> web.Response:
    body = await request.json()
    source_id = str(body.get("id", "")).strip()
    if not source_id:
        return _bad_request("id required")
    try:
        return web.json_response(await run_gallery_task(delete_gallery_source, source_id))
    except FileNotFoundError as error:
        return web.json_response({"error": str(error)}, status=404)
    except ValueError as error:
        return _bad_request(str(error))


async def api_test_gallery_source_path(request: web.Request) -> web.Response:
    body = await request.json()
    try:
        return web.json_response(await run_gallery_task(test_gallery_source_path, str(body.get("path", ""))))
    except ValueError as error:
        return _bad_request(str(error))


async def api_diagnose_gallery_sources(_request: web.Request) -> web.Response:
    return web.json_response(await run_gallery_task(diagnose_gallery_sources))


async def api_update_status(request: web.Request) -> web.Response:
    force = request.query.get("force", "").lower() in {"1", "true", "yes"}
    return web.json_response(await check_update_status(force=force))


async def api_release_notes(request: web.Request) -> web.Response:
    return web.json_response(installed_release_notes(_read_current_version(), request.query.get("locale", "zh-CN")))


async def _recover_upload_sessions(_app):
    if gallery_service.get_runtime().catalog is None:
        print(f"[Universal Extractor] Read-only mode: {gallery_service.get_runtime().catalog_error}")
        return
    def recover_before_jobs():
        pending = any((Path(gallery_service.DATA_DIR) / "upload_journal").glob("*.json"))
        errors = recover_uploads(gallery_service.DATA_DIR, _validate_upload_destination)
        if pending:
            gallery_service.invalidate_image_index_cache()
            gallery_service.get_runtime().require_catalog().apply([])
        return errors
    errors = await run_upload_task(recover_before_jobs)
    for error in errors:
        print(f"[Universal Extractor] Upload recovery required: {error}")


_LIFECYCLE = web.AppKey("ue_gallery_lifecycle", bool)
_RUNTIME = web.AppKey("ue_gallery_runtime", object)
_COMFY_BRIDGE = web.AppKey("ue_comfy_bridge", object)


async def _gallery_lifecycle(app):
    runtime = gallery_service.get_runtime()
    app[_RUNTIME] = runtime
    try:
        await _recover_upload_sessions(app)
        if runtime.catalog:
            runtime.get_jobs()
        yield
    finally:
        await asyncio.to_thread(runtime.close)


def register_routes(app, *, history_reader=None, ws_sender=None):
    if history_reader is not None:
        gallery_service.COMFY_HISTORY_READER = history_reader
    if not app.get(_LIFECYCLE):
        app[_LIFECYCLE] = True
        app.cleanup_ctx.append(_gallery_lifecycle)
    from .comfy_bridge import ComfyBridgeRelay, create_bridge_handlers
    relay = app.get(_COMFY_BRIDGE)
    if relay is None:
        relay = ComfyBridgeRelay(ws_sender=ws_sender)
        app[_COMFY_BRIDGE] = relay
    elif ws_sender is not None:
        relay.set_ws_sender(ws_sender)
    def _ensure_same_origin(req: web.Request) -> web.Response | None:
        if not _is_same_origin_request(req):
            return web.json_response({"error": "same-origin request required"}, status=403)
        return None

    bridge_dispatch, bridge_ack = create_bridge_handlers(relay, ensure_same_origin=_ensure_same_origin)
    _safe_add_route(app.router, "post", "/universal_gallery/api/comfy-bridge/dispatch", bridge_dispatch)
    _safe_add_route(app.router, "post", "/universal_gallery/api/comfy-bridge/ack", bridge_ack)
    from .job_routes import handlers
    create_job, list_jobs, get_job, cancel_job = handlers(gallery_service)
    from .sync_signals import handlers as sync_handlers
    output_notification, sync_status = sync_handlers(gallery_service)
    _safe_add_route(app.router, "post", "/universal_gallery/api/sync-notifications", output_notification)
    _safe_add_route(app.router, "get", "/universal_gallery/api/sync-status", sync_status)
    from .image_search_routes import handler as image_search_handler
    _safe_add_route(app.router, "post", "/universal_gallery/api/images/search-by-image", image_search_handler(gallery_service))
    _safe_add_route(app.router, "post", "/universal_gallery/api/jobs", create_job)
    _safe_add_route(app.router, "get", "/universal_gallery/api/jobs", list_jobs)
    _safe_add_route(app.router, "get", "/universal_gallery/api/jobs/{id}", get_job)
    _safe_add_route(app.router, "post", "/universal_gallery/api/jobs/{id}/cancel", cancel_job)
    _safe_add_route(app.router, "get", "/universal_gallery/api/context", api_gallery_context)
    _safe_add_route(app.router, "get", "/universal_gallery/api/update-status", api_update_status)
    _safe_add_route(app.router, "get", "/universal_gallery/api/release-notes", api_release_notes)
    _safe_add_route(app.router, "get", "/universal_gallery/api/images", api_list_images)
    _safe_add_route(app.router, "get", "/universal_gallery/api/images/freshness", api_image_freshness)
    _safe_add_route(app.router, "get", "/universal_gallery/api/images/locate", api_locate_image)
    _safe_add_route(app.router, "get", "/universal_gallery/api/images/variant-groups", api_variant_groups)
    _safe_add_route(app.router, "get", "/universal_gallery/api/images/variant-group", api_variant_group_images)
    _safe_add_route(app.router, "post", "/universal_gallery/api/images/fingerprints/prewarm", api_fingerprint_prewarm)
    _safe_add_route(app.router, "get", "/universal_gallery/api/images/fingerprints/status", api_fingerprint_status)
    _safe_add_route(app.router, "get", "/universal_gallery/api/metadata", api_image_metadata)
    _safe_add_route(app.router, "get", "/universal_gallery/api/thumb", api_thumbnail)
    _safe_add_route(app.router, "post", "/universal_gallery/api/thumb/prewarm", api_prewarm_thumbnails)
    _safe_add_route(app.router, "get", "/universal_gallery/api/thumb/prewarm-status", api_thumbnail_prewarm_status)
    _safe_add_route(app.router, "get", "/universal_gallery/api/color-index/status", api_color_index_status)
    _safe_add_route(app.router, "get", "/universal_gallery/api/image-file", api_image_file)
    _safe_add_route(app.router, "get", "/universal_gallery/api/trash", api_list_trash)
    _safe_add_route(app.router, "get", "/universal_gallery/api/trash/file", api_trash_file)
    _safe_add_route(app.router, "post", "/universal_gallery/api/image-state", api_update_image_state)
    _safe_add_route(app.router, "post", "/universal_gallery/api/trash/restore", api_restore_trash_item)
    _safe_add_route(app.router, "post", "/universal_gallery/api/trash/purge", api_purge_trash_item)
    _safe_add_route(app.router, "post", "/universal_gallery/api/import", api_import_files)
    _safe_add_route(app.router, "post", "/universal_gallery/api/images/delete", api_delete_images)
    _safe_add_route(app.router, "post", "/universal_gallery/api/images/batch-update", api_batch_update_images)
    _safe_add_route(app.router, "get", "/universal_gallery/api/boards", api_list_boards)
    _safe_add_route(app.router, "post", "/universal_gallery/api/boards", api_create_board)
    _safe_add_route(app.router, "patch", "/universal_gallery/api/boards", api_update_board)
    _safe_add_route(app.router, "delete", "/universal_gallery/api/boards", api_delete_board)
    _safe_add_route(app.router, "post", "/universal_gallery/api/boards/pins", api_update_board_pins)
    _safe_add_route(app.router, "post", "/universal_gallery/api/images/move", api_move_images)
    _safe_add_route(app.router, "post", "/universal_gallery/api/images/rename", api_rename_image)
    _safe_add_route(app.router, "post", "/universal_gallery/api/images/batch-rename", api_batch_rename_images)
    _safe_add_route(app.router, "get", "/universal_gallery/api/libraries", api_list_libraries)
    _safe_add_route(app.router, "get", "/universal_gallery/api/library", api_get_library)
    _safe_add_route(app.router, "get", "/universal_gallery/api/library/entries", api_get_library_entries)
    _safe_add_route(app.router, "get", "/universal_gallery/api/library/raw", api_get_library_raw)
    _safe_add_route(app.router, "get", "/universal_gallery/api/library/artists", api_search_library_artists)
    _safe_add_route(app.router, "post", "/universal_gallery/api/library/generate-artists", api_generate_artist_string)
    _safe_add_route(app.router, "post", "/universal_gallery/api/library", api_save_library)
    _safe_add_route(app.router, "post", "/universal_gallery/api/library/import", api_import_library)
    _safe_add_route(app.router, "post", "/universal_gallery/api/library/entry", api_upsert_library_entry)
    _safe_add_route(app.router, "delete", "/universal_gallery/api/library/entry", api_delete_library_entry)
    _safe_add_route(app.router, "delete", "/universal_gallery/api/library", api_delete_library)
    _safe_add_route(app.router, "post", "/universal_gallery/api/folders/create", api_create_folder)
    _safe_add_route(app.router, "post", "/universal_gallery/api/folders/delete", api_delete_folder)
    _safe_add_route(app.router, "post", "/universal_gallery/api/folders/merge", api_merge_folder)
    _safe_add_route(app.router, "post", "/universal_gallery/api/folders/rename", api_rename_folder)
    _safe_add_route(app.router, "get", "/universal_gallery/api/settings/gallery-sources", api_list_gallery_sources)
    _safe_add_route(app.router, "post", "/universal_gallery/api/settings/gallery-sources", api_save_gallery_source)
    _safe_add_route(app.router, "patch", "/universal_gallery/api/settings/gallery-sources", api_save_gallery_source)
    _safe_add_route(app.router, "delete", "/universal_gallery/api/settings/gallery-sources", api_delete_gallery_source)
    _safe_add_route(app.router, "post", "/universal_gallery/api/settings/gallery-sources/test-path", api_test_gallery_source_path)
    _safe_add_route(app.router, "get", "/universal_gallery/api/settings/gallery-sources/diagnostics", api_diagnose_gallery_sources)

    if os.path.exists(GALLERY_UI_DIR):
        _safe_add_route(app.router, "get", "/gallery", redirect_gallery_root)
        _safe_add_route(app.router, "get", "/gallery/", serve_gallery_index)
        _safe_add_route(app.router, "get", "/gallery/assets/{path:.*}", serve_gallery_asset)
        _safe_add_static(app.router, "/gallery", GALLERY_UI_DIR)
        print("[Universal Extractor] Gallery UI -> /gallery")
    else:
        print(f"[Universal Extractor] Warning: {GALLERY_UI_DIR} not found. Run 'npm run build' in gallery_ui/")
