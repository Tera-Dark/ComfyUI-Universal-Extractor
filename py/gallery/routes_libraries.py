"""Prompt library and artist generation route handlers."""
from __future__ import annotations

from aiohttp import web

from .routes_common import (
    _bad_request,
    _parse_float,
    _parse_int,
    _payload_too_large,
    run_gallery_task,
)
from .service import (
    LibraryValidationError,
    create_library_entry,
    delete_library,
    delete_library_entry,
    generate_artist_string,
    get_library,
    get_library_entries_page,
    get_library_raw_text,
    import_library_data,
    list_libraries,
    save_library,
    search_library_artists,
    update_library_entry,
)


def _routes_module():
    from . import routes
    return routes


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
        limit = _parse_int(request.query.get("limit"), "limit", 120, min_value=1, max_value=_routes_module().MAX_LIBRARY_ENTRY_LIMIT)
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
        limit = _parse_int(request.query.get("limit"), "limit", 12, min_value=1, max_value=_routes_module().MAX_LIBRARY_SEARCH_LIMIT)
    except ValueError as error:
        return _bad_request(str(error))
    return web.json_response(
        await run_gallery_task(
            search_library_artists,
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
            await run_gallery_task(
                generate_artist_string,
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
    max_bytes = _routes_module().MAX_LIBRARY_IMPORT_BYTES
    if request.content_length and request.content_length > max_bytes:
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
                if len(chunks) > max_bytes:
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
        result = await run_gallery_task(
            import_library_data,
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


async def api_delete_library(request: web.Request) -> web.Response:
    name = request.query.get("name", "")
    if not name:
        return web.json_response({"error": "name required"}, status=400)
    await run_gallery_task(delete_library, name)
    return web.json_response({"ok": True})
