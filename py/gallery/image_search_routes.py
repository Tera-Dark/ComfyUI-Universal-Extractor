"""Bounded reference upload and semantic/hybrid local image retrieval; no uploaded file is persisted."""
from __future__ import annotations

import io
import json
from aiohttp import web

from .execution import execute
from .image_search import describe_query_file, describe_upload, find_images
from .semantic_search import find_images_dual, get_search_status

MAX_REFERENCE_BYTES = 20 * 1024 * 1024
ALLOWED_MODES = {"visual", "semantic", "hybrid"}


def status_handler(env):
    async def search_status(request):
        runtime = env.get_runtime()
        refresh = request.query.get("refresh", "").lower() in {"1", "true", "yes"}
        model_id = request.query.get("model_id", "").strip()
        await runtime.prepare_index()
        payload = await execute(runtime, get_search_status, runtime.env, refresh, model_id, lane="analysis")
        return web.json_response(payload, headers={"Cache-Control": "no-store"})

    return search_status


def handler(env):
    async def search(request):
        runtime = env.get_runtime()
        if not runtime.image_search_sessions.acquire(blocking=False):
            raise web.HTTPServiceUnavailable(headers={"Retry-After": "2"})
        try:
            if request.content_length and request.content_length > MAX_REFERENCE_BYTES + 65536:
                raise web.HTTPRequestEntityTooLarge(max_size=MAX_REFERENCE_BYTES, actual_size=request.content_length)
            try:
                minimum = int(request.query.get("minimum", "70"))
                if not 55 <= minimum <= 95:
                    raise ValueError("minimum must be between 55 and 95")
                mode = request.query.get("mode", "visual").strip().lower() or "visual"
                if mode not in ALLOWED_MODES:
                    raise ValueError("mode must be visual, semantic or hybrid")
                model_id = request.query.get("model_id", "").strip()

                content_type = (request.content_type or "").lower()
                exclude_relative_path = ""
                if content_type == "application/json":
                    body = await request.json()
                    if not isinstance(body, dict):
                        raise ValueError("JSON object body is required")
                    relative_path = str(body.get("relative_path") or "").strip()
                    if not relative_path:
                        raise ValueError("Reference relative_path is required")
                    await runtime.prepare_index()
                    _, full_path = await execute(runtime, runtime.env.resolve_image_path, relative_path, lane="read")
                    descriptor = await execute(runtime, describe_query_file, full_path, lane="analysis")
                    image_source = full_path
                    exclude_relative_path = relative_path
                else:
                    reader = await request.multipart()
                    data = bytearray()
                    count, received = 0, 0
                    while True:
                        part = await reader.next()
                        if part is None:
                            break
                        count += 1
                        if count > 1 or part.name != "image" or not part.filename:
                            raise ValueError("Submit exactly one image file")
                        while True:
                            chunk = await part.read_chunk()
                            if not chunk:
                                break
                            received += len(chunk)
                            if received > MAX_REFERENCE_BYTES:
                                raise web.HTTPRequestEntityTooLarge(max_size=MAX_REFERENCE_BYTES, actual_size=received)
                            data.extend(chunk)
                    if not data:
                        raise ValueError("Reference image is required")
                    descriptor = await execute(runtime, describe_upload, data, lane="analysis")
                    await runtime.prepare_index()
                    image_source = io.BytesIO(bytes(data))

                if mode == "visual":
                    if exclude_relative_path:
                        result = await execute(
                            runtime,
                            find_images,
                            runtime.env,
                            descriptor,
                            minimum,
                            exclude_relative_path=exclude_relative_path,
                            lane="analysis",
                        )
                    else:
                        result = await execute(runtime, find_images, runtime.env, descriptor, minimum, lane="analysis")
                else:
                    result = await execute(
                        runtime,
                        find_images_dual,
                        runtime.env,
                        descriptor,
                        image_source,
                        minimum,
                        mode,
                        model_id,
                        exclude_relative_path,
                        lane="analysis",
                    )

                if mode in {"visual", "hybrid"} and result.get("pending"):
                    result["job"] = runtime.enqueue_fingerprints({"whole_library": True})
                if mode in {"semantic", "hybrid"} and result.get("engine_used") in {"semantic", "hybrid"}:
                    sem_pending = result.get("pending", 0) if mode == "semantic" else result.get("semantic_pending", 0)
                    if sem_pending:
                        sem_job = runtime.enqueue_semantic_index({"whole_library": True, "model_id": result.get("model_id", "")})
                        if mode == "semantic":
                            result["job"] = sem_job
                        else:
                            result["semantic_job"] = sem_job
                            if "job" not in result:
                                result["job"] = sem_job

                return web.json_response(result)
            except (ValueError, AssertionError, FileNotFoundError, json.JSONDecodeError) as error:
                return web.json_response({"error": str(error)}, status=400)
        finally:
            runtime.image_search_sessions.release()
    return search
