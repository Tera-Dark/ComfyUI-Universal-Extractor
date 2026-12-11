"""Gallery index queries, pagination, locate, freshness scanning, boards, and context."""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import time
from datetime import datetime, timedelta
from typing import Any

from .color_engine import hex_to_oklab, normalize_hex_color, palette_color_distance
from .execution import QUERY_ONLY


def _freshness_scope_key(env, signature: str, subfolder: str) -> str:
    return json.dumps(
        {
            "signature": signature,
            "subfolder": env.normalize_relative_path(subfolder),
        },
        sort_keys=True,
        ensure_ascii=False,
    )


def _freshness_sources_for_subfolder(
    env,
    sources: list[dict[str, Any]],
    subfolder: str,
) -> tuple[list[tuple[dict[str, Any], str]], str]:
    normalized_subfolder = env.normalize_relative_path(subfolder)
    if not normalized_subfolder:
        return [(source, "") for source in sources], ""

    source_id, relative_dir = env.parse_folder_ref(normalized_subfolder)
    scoped_sources = [(source, relative_dir) for source in sources if source.get("id") == source_id]
    return scoped_sources, env.make_folder_ref(source_id, relative_dir) if source_id != env.DEFAULT_OUTPUT_SOURCE_ID or relative_dir else relative_dir


def _scan_image_freshness(env, sources: list[dict[str, Any]], subfolder: str) -> dict[str, Any]:
    scoped_sources, normalized_subfolder = env._freshness_sources_for_subfolder(sources, subfolder)
    digest = hashlib.sha256()
    digest.update(env._source_signature(sources).encode("utf-8"))
    digest.update(b"\0")
    digest.update(normalized_subfolder.encode("utf-8"))
    image_count = 0
    latest_created_ns = -1
    latest_created_at = 0
    latest_relative_path = ""

    for source, relative_scope in scoped_sources:
        if not source.get("enabled", True) or not source.get("exists"):
            continue
        source_root = source.get("path", "")
        if not source_root:
            continue
        try:
            scan_root = (
                env._ensure_within_directory(source_root, os.path.join(source_root, relative_scope), source.get("name", "source"))
                if relative_scope
                else env._real_abs(source_root)
            )
        except ValueError:
            continue
        if not os.path.isdir(scan_root):
            continue

        stack = [scan_root]
        while stack:
            current_dir = stack.pop()
            try:
                with os.scandir(current_dir) as iterator:
                    entries = sorted(iterator, key=lambda entry: entry.name)
            except (FileNotFoundError, PermissionError, OSError):
                continue

            relative_dir = os.path.relpath(current_dir, source_root)
            if relative_dir == ".":
                relative_dir = ""
            for entry in entries:
                try:
                    if entry.is_dir(follow_symlinks=False):
                        if entry.name == ".ue-uploads" or entry.name.startswith(".ue-move-"):
                            continue
                        if source.get("recursive", True):
                            stack.append(entry.path)
                        continue
                    if not entry.is_file(follow_symlinks=False) or not entry.name.lower().endswith(env.SUPPORTED_IMAGE_EXTENSIONS):
                        continue
                    stat = entry.stat()
                except (FileNotFoundError, PermissionError, OSError):
                    continue

                relative_path = env.normalize_relative_path(os.path.join(relative_dir, entry.name))
                image_ref = env.make_image_ref(source["id"], relative_path)
                image_count += 1
                created_ns = getattr(stat, "st_ctime_ns", int(stat.st_ctime * 1_000_000_000))
                if created_ns > latest_created_ns:
                    latest_created_ns = created_ns
                    latest_created_at = int(stat.st_ctime)
                    latest_relative_path = image_ref
                modified_ns = getattr(stat, "st_mtime_ns", int(stat.st_mtime * 1_000_000_000))
                digest.update(b"\0")
                digest.update(f"{image_ref}\0{stat.st_size}\0{modified_ns}".encode("utf-8", errors="surrogateescape"))

    return {
        "fingerprint": digest.hexdigest(),
        "image_count": image_count,
        "latest_created_at": latest_created_at,
        "latest_relative_path": latest_relative_path,
        "checked_at": time.time(),
        "subfolder": normalized_subfolder,
    }


def get_image_freshness(env, subfolder: str = "", known: str = "") -> dict[str, Any]:
    sources = env.list_gallery_sources()
    signature = env._source_signature(sources)
    cache_key = env._freshness_scope_key(signature, subfolder)
    now = time.time()

    with env.IMAGE_FRESHNESS_LOCK:
        cached = env.IMAGE_FRESHNESS_CACHE.get(cache_key)
        if cached and now - float(cached.get("checked_at", 0)) < env.IMAGE_FRESHNESS_CACHE_TTL_SECONDS:
            payload = dict(cached)
        else:
            payload = env._scan_image_freshness(sources, subfolder)
        env.IMAGE_FRESHNESS_CACHE.pop(cache_key, None)
        env.IMAGE_FRESHNESS_CACHE[cache_key] = dict(payload)
        while len(env.IMAGE_FRESHNESS_CACHE) > env.IMAGE_FRESHNESS_CACHE_MAX_SCOPES:
            env.IMAGE_FRESHNESS_CACHE.pop(next(iter(env.IMAGE_FRESHNESS_CACHE)))

    fingerprint = str(payload.get("fingerprint") or "")
    known_fingerprint = str(known or "").strip()
    return {
        **payload,
        "changed": bool(known_fingerprint and known_fingerprint != fingerprint),
    }


def _image_sort_sql(sort_by="created_at", sort_order="desc"):
    field = {"filename": "filename COLLATE NOCASE", "size": "size", "created_at": "created_at"}.get(sort_by, "created_at")
    return f"{field} {'ASC' if sort_order.lower() == 'asc' else 'DESC'}, relative_path ASC"


def locate_image(env, asset_id="", relative_path="", limit=60, sort_by="created_at", sort_order="desc"):
    if not asset_id and not relative_path:
        raise ValueError("asset_id or relative_path is required")
    if not 1 <= limit <= 200 or len(asset_id) > 200 or len(relative_path) > 2000:
        raise ValueError("invalid locate parameters")
    if relative_path:
        env.resolve_image_path(relative_path)
    with env._connect_gallery_index_db() as db:
        row = db.execute(
            "SELECT * FROM gallery_images WHERE " + ("asset_id = ?" if asset_id else "relative_path = ?"),
            (asset_id or env.make_image_ref(*env.parse_image_ref(relative_path)),),
        ).fetchone()
        if row is None:
            raise FileNotFoundError("image is no longer indexed; refresh the gallery")
        runtime = env.get_runtime()
        if runtime.catalog and row["asset_id"]:
            from .catalog import source_namespace
            identity = runtime.catalog.get(row["asset_id"])
            source = env.get_gallery_source(row["source_id"])
            if not identity or identity["namespace"] != source_namespace(source["path"]):
                raise FileNotFoundError("image source changed; refresh the gallery")
        _, full_path = env.resolve_image_path(row["relative_path"])
        if not os.path.isfile(full_path):
            raise FileNotFoundError("image file is unavailable")
        folder = env.make_folder_ref(row["source_id"], row["relative_dir"])
        where, params, _ = env._build_image_filter_sql(subfolder=folder)
        rank = db.execute(
            f"""SELECT position FROM (
            SELECT relative_path, row_number() OVER (ORDER BY {_image_sort_sql(sort_by, sort_order)}) AS position
            FROM gallery_images WHERE {where}) WHERE relative_path = ?""",
            [*params, row["relative_path"]],
        ).fetchone()
        if rank is None:
            raise FileNotFoundError("image source is unavailable")
    return {
        "asset_id": row["asset_id"],
        "relative_path": row["relative_path"],
        "subfolder": folder,
        "page": (int(rank["position"]) - 1) // limit + 1,
        "index": (int(rank["position"]) - 1) % limit,
        "limit": limit,
    }


def list_images_page(
    env,
    page: int = 1,
    limit: int = 60,
    search: str = "",
    category: str = "",
    subfolder: str = "",
    board_id: str = "",
    date_from: str = "",
    date_to: str = "",
    favorites_only: bool = False,
    color_family: str = "",
    color_hex: str = "",
    color_tolerance: float = 0.20,
    sort_by: str = "created_at",
    sort_order: str = "desc",
    force_refresh: bool = False,
) -> dict[str, Any]:
    sources, signature = env.ensure_image_index_db_current(force_refresh=force_refresh, scope=subfolder)
    source_by_id = {source["id"]: source for source in sources}
    target_hex = normalize_hex_color(color_hex) or normalize_hex_color(color_family if color_family.strip().startswith("#") else "")
    effective_color_family = "" if target_hex else color_family
    where_sql, params, fts_query = env._build_image_filter_sql(
        search, category, subfolder, board_id, date_from, date_to, favorites_only, effective_color_family
    )
    if target_hex:
        where_sql = f"{where_sql} AND dominant_color <> ''"
    normalized_search = search.strip().lower()
    safe_page = max(1, int(page or 1))
    safe_limit = max(1, min(200, int(limit or 60)))
    offset = (safe_page - 1) * safe_limit
    clamped_tolerance = max(0.06, min(0.45, float(color_tolerance or 0.20)))
    with env._connect_gallery_index_db() as connection:
        env._ensure_auxiliary_tables_current(connection)
        if not QUERY_ONLY.get() and not env._color_index_is_current(connection):
            env._schedule_color_index_backfill(sources, signature)
        if not QUERY_ONLY.get():
            env._schedule_dimension_backfill_if_needed(connection, sources, signature)
        env._sync_image_state_to_index_db(connection)

        def fetch_rows(sql_where: str, sql_params: list[Any], *, apply_limit: bool) -> list[sqlite3.Row]:
            limit_clause = "LIMIT ? OFFSET ?" if apply_limit else ""
            query_params = [*sql_params, safe_limit, offset] if apply_limit else sql_params
            return connection.execute(
                f"""
                SELECT asset_id, content_revision, relative_path, source_id, source_relative_path, filename, relative_dir,
                       subfolder, display_subfolder, size, image_width, image_height, created_at, modified_at, file_mtime_ns,
                       title, category, notes, pinned, boards_text,
                       dominant_color, color_family, color_families_text,
                       color_family_scores_json, palette_json, color_saturation, color_luma
                FROM gallery_images
                WHERE {sql_where}
                ORDER BY {_image_sort_sql(sort_by, sort_order)}
                {limit_clause}
                """,
                query_params,
            ).fetchall()

        try:
            if target_hex:
                candidate_rows = fetch_rows(where_sql, params, apply_limit=False)
                total = len(candidate_rows)
            else:
                total = int(
                    connection.execute(f"SELECT COUNT(*) AS total FROM gallery_images WHERE {where_sql}", params).fetchone()["total"]
                )
                rows = fetch_rows(where_sql, params, apply_limit=True)
        except sqlite3.OperationalError:
            if not fts_query:
                raise
            fallback_where = where_sql.replace(
                "relative_path IN (SELECT relative_path FROM gallery_images_fts WHERE gallery_images_fts MATCH ?)",
                "lower(filename || ' ' || relative_path || ' ' || title || ' ' || category || ' ' || notes) LIKE ?",
                1,
            )
            fallback_params = [f"%{normalized_search}%" if value == fts_query else value for value in params]
            if target_hex:
                candidate_rows = fetch_rows(fallback_where, fallback_params, apply_limit=False)
                total = len(candidate_rows)
            else:
                total = int(
                    connection.execute(f"SELECT COUNT(*) AS total FROM gallery_images WHERE {fallback_where}", fallback_params).fetchone()["total"]
                )
                rows = fetch_rows(fallback_where, fallback_params, apply_limit=True)

        if target_hex:
            target_lab = hex_to_oklab(target_hex)
            if target_lab is None:
                rows = []
                total = 0
            else:
                lab_cache: dict[str, tuple[float, float, float] | None] = {}
                scored_rows: list[tuple[float, int, sqlite3.Row]] = []
                for row in candidate_rows:
                    try:
                        palette = json.loads(str(row["palette_json"] or "[]"))
                        if not isinstance(palette, list):
                            palette = []
                    except Exception:
                        palette = []
                    dist = palette_color_distance(
                        target_lab,
                        palette,
                        str(row["dominant_color"] or ""),
                        lab_cache=lab_cache,
                    )
                    if dist <= clamped_tolerance:
                        scored_rows.append((dist, -int(row["created_at"] or 0), row))
                scored_rows.sort(key=lambda entry: (round(entry[0], 5), entry[1]))
                total = len(scored_rows)
                rows = [entry[2] for entry in scored_rows[offset : offset + safe_limit]]
        connection.commit()

    env._schedule_color_index_backfill(sources, signature, [str(row["relative_path"]) for row in rows])

    images: list[dict[str, Any]] = []
    for row in rows:
        source = source_by_id.get(str(row["source_id"]))
        if not source:
            continue
        images.append({**env._image_row_to_payload(row, source), **env._image_row_state(row)})

    return {
        "images": images,
        "total": total,
        "page": safe_page,
        "limit": safe_limit,
        "color_index_status": env.get_color_index_status(),
    }


def _build_image_filter_sql(
    env,
    search: str = "",
    category: str = "",
    subfolder: str = "",
    board_id: str = "",
    date_from: str = "",
    date_to: str = "",
    favorites_only: bool = False,
    color_family: str = "",
) -> tuple[str, list[Any], str]:
    normalized_search = search.strip().lower()
    normalized_category = category.strip().lower()
    normalized_color_family = color_family.strip().lower()
    normalized_subfolder = env.normalize_relative_path(subfolder).lower()
    filter_source_id = ""
    filter_relative_dir = normalized_subfolder
    if env.IMAGE_REF_SEPARATOR in normalized_subfolder:
        filter_source_id, filter_relative_dir = normalized_subfolder.split(env.IMAGE_REF_SEPARATOR, 1)
    normalized_board_id = str(board_id or "").strip()
    date_from_ts = None
    date_to_ts = None

    if date_from.strip():
        date_from_ts = int(datetime.strptime(date_from.strip(), "%Y-%m-%d").timestamp())
    if date_to.strip():
        date_to_ts = int((datetime.strptime(date_to.strip(), "%Y-%m-%d") + timedelta(days=1)).timestamp())

    where_clauses = ["1 = 1"]
    params: list[Any] = []
    fts_query = ""

    if normalized_search:
        fts_query = env._fts_match_query(normalized_search)
        if fts_query:
            where_clauses.append("relative_path IN (SELECT relative_path FROM gallery_images_fts WHERE gallery_images_fts MATCH ?)")
            params.append(fts_query)
        else:
            where_clauses.append(
                "lower(filename || ' ' || relative_path || ' ' || title || ' ' || category || ' ' || notes) LIKE ?"
            )
            params.append(f"%{normalized_search}%")
    if normalized_category:
        where_clauses.append("lower(category) = ?")
        params.append(normalized_category)
    if normalized_subfolder:
        if filter_source_id:
            where_clauses.append("source_id = ?")
            params.append(filter_source_id)
        if filter_relative_dir:
            where_clauses.append("(lower(relative_dir) = ? OR lower(relative_dir) LIKE ?)")
            params.extend([filter_relative_dir, f"{filter_relative_dir}/%"])
    if normalized_board_id:
        where_clauses.append("boards_text LIKE ?")
        params.append(f"%\n{normalized_board_id}\n%")
    if date_from_ts is not None:
        where_clauses.append("created_at >= ?")
        params.append(date_from_ts)
    if date_to_ts is not None:
        where_clauses.append("created_at < ?")
        params.append(date_to_ts)
    if favorites_only:
        where_clauses.append("pinned = 1")
    if normalized_color_family:
        if normalized_color_family == "low_saturation":
            where_clauses.append(
                "(relative_path IN (SELECT relative_path FROM gallery_image_color_family WHERE family = ?) OR (color_saturation > 0 AND color_saturation < 0.18))"
            )
            params.append("low_saturation")
        else:
            where_clauses.append("relative_path IN (SELECT relative_path FROM gallery_image_color_family WHERE family = ?)")
            params.append(normalized_color_family)

    return " AND ".join(where_clauses), params, fts_query


def _image_row_select_sql(env) -> str:
    return """
        asset_id, content_revision, relative_path, source_id, source_relative_path, filename, relative_dir,
        subfolder, display_subfolder, size, image_width, image_height, created_at, modified_at, file_mtime_ns,
        title, category, notes, pinned, boards_text,
        dominant_color, color_family, color_families_text,
        color_family_scores_json, palette_json, color_saturation, color_luma
    """


def _query_filtered_image_rows(
    env,
    connection: sqlite3.Connection,
    *,
    search: str = "",
    category: str = "",
    subfolder: str = "",
    board_id: str = "",
    date_from: str = "",
    date_to: str = "",
    favorites_only: bool = False,
    color_family: str = "",
    sort_by: str = "created_at",
    sort_order: str = "desc",
    limit: int = 2000,
) -> list[sqlite3.Row]:
    where_sql, params, fts_query = env._build_image_filter_sql(
        search=search,
        category=category,
        subfolder=subfolder,
        board_id=board_id,
        date_from=date_from,
        date_to=date_to,
        favorites_only=favorites_only,
        color_family=color_family,
    )
    sort_field = {
        "filename": "filename COLLATE NOCASE",
        "size": "size",
        "created_at": "created_at",
    }.get(sort_by, "created_at")
    sort_direction = "ASC" if sort_order.lower() == "asc" else "DESC"
    safe_limit = max(1, min(env.VARIANT_GROUP_SCAN_LIMIT, int(limit or env.VARIANT_GROUP_SCAN_LIMIT)))
    try:
        return connection.execute(
            f"""
            SELECT {env._image_row_select_sql()}
            FROM gallery_images
            WHERE {where_sql}
            ORDER BY {sort_field} {sort_direction}, relative_path ASC
            LIMIT ?
            """,
            [*params, safe_limit],
        ).fetchall()
    except sqlite3.OperationalError:
        if not fts_query:
            raise
        fallback_where = where_sql.replace(
            "relative_path IN (SELECT relative_path FROM gallery_images_fts WHERE gallery_images_fts MATCH ?)",
            "lower(filename || ' ' || relative_path || ' ' || title || ' ' || category || ' ' || notes) LIKE ?",
            1,
        )
        fallback_params = [f"%{search.strip().lower()}%" if value == fts_query else value for value in params]
        return connection.execute(
            f"""
            SELECT {env._image_row_select_sql()}
            FROM gallery_images
            WHERE {fallback_where}
            ORDER BY {sort_field} {sort_direction}, relative_path ASC
            LIMIT ?
            """,
            [*fallback_params, safe_limit],
        ).fetchall()


def _board_cover_payload(env, relative_path: str) -> dict[str, str] | None:
    if not relative_path:
        return None
    try:
        _, full_path = env.resolve_image_path(relative_path)
    except (FileNotFoundError, ValueError):
        return None
    try:
        stat = os.stat(full_path)
    except OSError:
        return None
    version = env.build_media_version_from_stat(stat)
    original_url, _ = env.build_view_url(relative_path, version=version)
    return {
        "relative_path": env.normalize_relative_path(relative_path),
        "url": original_url,
        "thumb_url": env.build_thumb_url(relative_path, version=version),
    }


def list_boards(env, force_refresh: bool = False) -> list[dict[str, Any]]:
    boards = env.get_raw_boards()
    sources, _ = env.ensure_image_index_db_current(force_refresh=force_refresh)
    image_states = env.get_image_state_map()
    board_counts: dict[str, int] = {board_id: 0 for board_id in boards}
    first_cover_by_board: dict[str, str] = {}
    board_paths = [
        path for path, state in image_states.items()
        if any(board_id in boards for board_id in state.get("boards", []))
    ]
    if boards and os.path.exists(env.GALLERY_INDEX_DB_FILE):
        rows: list[sqlite3.Row] = []
        with env._connect_gallery_index_db() as connection:
            env._sync_image_state_to_index_db(connection, image_states)
            for batch in env.iter_sqlite_batches(board_paths):
                placeholders = ",".join("?" for _ in batch)
                rows.extend(connection.execute(
                    f"SELECT relative_path, created_at FROM gallery_images WHERE relative_path IN ({placeholders})",
                    batch,
                ).fetchall())
            connection.commit()
        rows.sort(key=lambda row: int(row["created_at"]), reverse=True)
        for row in rows:
            relative_path = str(row["relative_path"])
            image_state = image_states.get(relative_path)
            if not image_state:
                continue
            for board_id in image_state.get("boards", []):
                if board_id not in boards:
                    continue
                board_counts[board_id] += 1
                first_cover_by_board.setdefault(board_id, relative_path)

    summaries = []
    for board_id, board in boards.items():
        preferred_cover = board.get("cover") or first_cover_by_board.get(board_id, "")
        cover = env._board_cover_payload(preferred_cover)
        summaries.append(
            {
                **board,
                "count": board_counts.get(board_id, 0),
                "cover_image": cover,
            }
        )

    summaries.sort(key=lambda item: (item.get("updated_at") or 0, item.get("name", "").lower()), reverse=True)
    return summaries


def create_gallery_board(env, name: str, description: str = "") -> dict[str, Any]:
    board = env.create_board(name, description)
    return {"ok": True, "board": {**board, "count": 0, "cover_image": None}, "boards": env.list_boards()}


def update_gallery_board(env, board_id: str, updates: dict[str, Any]) -> dict[str, Any]:
    board = env.update_board(board_id, updates)
    return {"ok": True, "board": board, "boards": env.list_boards()}


def delete_gallery_board(env, board_id: str) -> dict[str, Any]:
    categories = env.delete_board(board_id)
    return {"ok": True, "id": board_id, "boards": env.list_boards(), "categories": categories}


def update_board_images(env, board_id: str, relative_paths: list[str], pinned: bool = True) -> dict[str, Any]:
    normalized_paths = [env.normalize_relative_path(path) for path in relative_paths if str(path).strip()]
    if not normalized_paths:
        raise ValueError("relative_paths required")

    for relative_path in normalized_paths:
        _, full_path = env.resolve_image_path(relative_path)
        if not os.path.exists(full_path):
            raise FileNotFoundError(f"image not found: {relative_path}")

    updated, categories = env.set_image_board_membership(normalized_paths, board_id, pinned=pinned)
    return {
        "ok": True,
        "updated": updated,
        "boards": env.list_boards(),
        "categories": categories,
    }


def get_gallery_context(env, force_refresh: bool = False) -> dict:
    output_dir = env.get_output_dir()
    base_dir = env.get_comfy_base_dir()
    import_dir = os.path.join(output_dir, env.IMPORT_IMAGE_SUBFOLDER) if output_dir else ""
    sources, _ = env.ensure_image_index_db_current(force_refresh=force_refresh)
    subfolder_details = env.collect_subfolder_details(output_dir, force_refresh=False)
    subfolders = [str(item["path"]) for item in subfolder_details]
    source_counts: dict[str, int] = {source["id"]: 0 for source in sources}
    pinned_count = 0
    if os.path.exists(env.GALLERY_INDEX_DB_FILE):
        with env._connect_gallery_index_db() as connection:
            env._ensure_auxiliary_tables_current(connection)
            env._sync_image_state_to_index_db(connection)
            for row in connection.execute("SELECT source_id, COUNT(*) AS total FROM gallery_images GROUP BY source_id"):
                source_counts[str(row["source_id"])] = int(row["total"])
            pinned_count = int(connection.execute("SELECT COUNT(*) AS total FROM gallery_images WHERE pinned = 1").fetchone()["total"])
            connection.commit()
    indexed_sources = [{**source, "image_count": source_counts.get(source["id"], 0)} for source in sources]

    return {
        "catalog_error": env.get_runtime().catalog_error,
        "read_only": env.get_runtime().catalog is None,
        "base_dir": base_dir,
        "output_dir_absolute": output_dir,
        "output_dir_relative": env.build_relative_display(output_dir, base_dir) if output_dir else "",
        "import_image_subfolder": env.IMPORT_IMAGE_SUBFOLDER,
        "import_image_target_relative": env.build_relative_display(import_dir, base_dir) if import_dir else "",
        "categories": env.collect_categories(),
        "subfolders": subfolders,
        "subfolder_details": subfolder_details,
        "move_targets": env.build_move_target_options({"sources": indexed_sources, "subfolders": subfolders}),
        "sources": indexed_sources,
        "active_source_count": sum(1 for source in indexed_sources if source.get("enabled") and source.get("exists")),
        "pinned_count": pinned_count,
        "color_index_status": env.get_color_index_status(),
        "boards": env.list_boards(force_refresh=False),
    }
