"""Folder management and gallery source settings route handlers."""
from __future__ import annotations

from aiohttp import web

from .routes_common import _bad_request, run_gallery_task
from .service import (
    create_folder,
    delete_folder,
    delete_gallery_source,
    diagnose_gallery_sources,
    get_gallery_context,
    merge_folder,
    rename_folder,
    save_gallery_source,
    test_gallery_source_path,
)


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
