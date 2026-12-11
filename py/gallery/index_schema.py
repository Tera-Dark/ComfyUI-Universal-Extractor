"""SQLite schema initialization, migration, corruption recovery, and auxiliary table sync."""
from __future__ import annotations

import json
import os
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any

from .execution import QUERY_ONLY, READ_CONNECTIONS
from .sqlite_batch import BorrowedReadConnection


def _is_gallery_index_corruption(env, error: BaseException) -> bool:
    if not isinstance(error, sqlite3.DatabaseError):
        return False
    message = str(error).lower()
    return any(marker in message for marker in env.GALLERY_INDEX_CORRUPTION_MARKERS)


def _unique_gallery_index_quarantine_path(env, path: str) -> str:
    timestamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    candidate = f"{path}.corrupt-{timestamp}"
    counter = 1
    while os.path.exists(candidate):
        candidate = f"{path}.corrupt-{timestamp}-{counter}"
        counter += 1
    return candidate


def _quarantine_gallery_index_db(env, reason: str) -> list[str]:
    env.get_runtime().release_index_anchor()
    quarantined: list[str] = []
    for path in (env.GALLERY_INDEX_DB_FILE, f"{env.GALLERY_INDEX_DB_FILE}-wal", f"{env.GALLERY_INDEX_DB_FILE}-shm"):
        if not os.path.exists(path):
            continue
        target = env._unique_gallery_index_quarantine_path(path)
        os.replace(path, target)
        quarantined.append(target)
    if quarantined:
        print(
            "[Universal Extractor] Gallery SQLite index looked corrupt and was moved aside "
            f"for rebuild: {reason}"
        )
    return quarantined


def _gallery_index_file_has_invalid_header(env) -> bool:
    if not os.path.exists(env.GALLERY_INDEX_DB_FILE) or os.path.getsize(env.GALLERY_INDEX_DB_FILE) == 0:
        return False
    try:
        with open(env.GALLERY_INDEX_DB_FILE, "rb") as file:
            header = file.read(16)
    except OSError:
        return False
    return header != b"SQLite format 3\x00"


def _record_gallery_index_migration(
    env,
    connection: sqlite3.Connection,
    migration_id: str,
    from_version: int,
    to_version: int,
):
    connection.execute(
        """
        INSERT OR IGNORE INTO gallery_schema_migrations(id, applied_at, from_version, to_version)
        VALUES(?, ?, ?, ?)
        """,
        (migration_id, time.time(), from_version, to_version),
    )


def _apply_gallery_index_migrations(env, connection: sqlite3.Connection):
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS gallery_schema_migrations (
            id TEXT PRIMARY KEY,
            applied_at REAL NOT NULL,
            from_version INTEGER NOT NULL,
            to_version INTEGER NOT NULL
        )
        """
    )
    current_version = int(connection.execute("PRAGMA user_version").fetchone()[0])
    if current_version < env.GALLERY_INDEX_SCHEMA_VERSION:
        env._record_gallery_index_migration(
            connection,
            f"schema-{current_version}-to-{env.GALLERY_INDEX_SCHEMA_VERSION}",
            current_version,
            env.GALLERY_INDEX_SCHEMA_VERSION,
        )
        connection.execute(f"PRAGMA user_version = {env.GALLERY_INDEX_SCHEMA_VERSION}")


def _initialize_gallery_index_db(env, connection: sqlite3.Connection):
    connection.row_factory = sqlite3.Row
    connection.execute(f"PRAGMA busy_timeout={env.GALLERY_INDEX_BUSY_TIMEOUT_MS}")
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA synchronous=NORMAL")
    connection.execute("CREATE TABLE IF NOT EXISTS gallery_folders(source_id TEXT NOT NULL,relative_path TEXT NOT NULL,source_path TEXT NOT NULL,modified_at INTEGER NOT NULL,PRIMARY KEY(source_id,relative_path))")
    connection.execute("CREATE TABLE IF NOT EXISTS gallery_fts_rows(relative_path TEXT PRIMARY KEY,fts_rowid INTEGER NOT NULL UNIQUE)")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS gallery_images (
            relative_path TEXT PRIMARY KEY,
            source_id TEXT NOT NULL,
            source_relative_path TEXT NOT NULL,
            filename TEXT NOT NULL,
            relative_dir TEXT NOT NULL,
            subfolder TEXT NOT NULL,
            display_subfolder TEXT NOT NULL,
            size INTEGER NOT NULL,
            image_width INTEGER NOT NULL DEFAULT 0,
            image_height INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            modified_at INTEGER NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            pinned INTEGER NOT NULL DEFAULT 0,
            boards_text TEXT NOT NULL DEFAULT '',
            dominant_color TEXT NOT NULL DEFAULT '',
            color_family TEXT NOT NULL DEFAULT '',
            color_families_text TEXT NOT NULL DEFAULT '',
            color_family_scores_json TEXT NOT NULL DEFAULT '{}',
            palette_json TEXT NOT NULL DEFAULT '[]',
            color_saturation REAL NOT NULL DEFAULT 0,
            color_luma REAL NOT NULL DEFAULT 0,
            scanned_at REAL NOT NULL
        )
        """
    )
    columns = {row["name"] for row in connection.execute("PRAGMA table_info(gallery_images)").fetchall()}
    for column_name, column_definition in {
        "asset_id": "TEXT NOT NULL DEFAULT ''",
        "content_revision": "INTEGER NOT NULL DEFAULT 1",
        "title": "TEXT NOT NULL DEFAULT ''",
        "category": "TEXT NOT NULL DEFAULT ''",
        "notes": "TEXT NOT NULL DEFAULT ''",
        "pinned": "INTEGER NOT NULL DEFAULT 0",
        "boards_text": "TEXT NOT NULL DEFAULT ''",
        "image_width": "INTEGER NOT NULL DEFAULT 0",
        "image_height": "INTEGER NOT NULL DEFAULT 0",
        "file_mtime_ns": "INTEGER NOT NULL DEFAULT 0",
        "dominant_color": "TEXT NOT NULL DEFAULT ''",
        "color_family": "TEXT NOT NULL DEFAULT ''",
        "color_families_text": "TEXT NOT NULL DEFAULT ''",
        "color_family_scores_json": "TEXT NOT NULL DEFAULT '{}'",
        "palette_json": "TEXT NOT NULL DEFAULT '[]'",
        "color_saturation": "REAL NOT NULL DEFAULT 0",
        "color_luma": "REAL NOT NULL DEFAULT 0",
    }.items():
        if column_name not in columns:
            connection.execute(f"ALTER TABLE gallery_images ADD COLUMN {column_name} {column_definition}")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS gallery_index_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS gallery_image_color_family (
            relative_path TEXT NOT NULL,
            family TEXT NOT NULL,
            score REAL NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(relative_path, family)
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS gallery_image_fingerprints (
            relative_path TEXT PRIMARY KEY,
            source_id TEXT NOT NULL DEFAULT '',
            file_size INTEGER NOT NULL DEFAULT 0,
            modified_at INTEGER NOT NULL DEFAULT 0,
            file_hash TEXT NOT NULL DEFAULT '',
            visual_hash TEXT NOT NULL DEFAULT '',
            prompt_hash TEXT NOT NULL DEFAULT '',
            workflow_hash TEXT NOT NULL DEFAULT '',
            filename_group_key TEXT NOT NULL DEFAULT '',
            error TEXT NOT NULL DEFAULT '',
            indexed_at REAL NOT NULL DEFAULT 0,
            version TEXT NOT NULL DEFAULT ''
        )
        """
    )
    try:
        connection.execute(
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS gallery_images_fts
            USING fts5(relative_path UNINDEXED, search_text, tokenize='trigram')
            """
        )
        connection.execute(
            "INSERT OR IGNORE INTO gallery_index_meta(key, value) VALUES('fts_available', '1')"
        )
        if not connection.execute("SELECT 1 FROM gallery_index_meta WHERE key='fts_rowid_map_version' AND value='1'").fetchone():
            connection.execute("DELETE FROM gallery_fts_rows")
            connection.execute("INSERT OR IGNORE INTO gallery_fts_rows(relative_path,fts_rowid) SELECT relative_path,rowid FROM gallery_images_fts")
            connection.execute("DELETE FROM gallery_images_fts WHERE rowid NOT IN (SELECT fts_rowid FROM gallery_fts_rows)")
            connection.execute("INSERT OR REPLACE INTO gallery_index_meta(key,value) VALUES('fts_rowid_map_version','1')")
    except sqlite3.OperationalError as error:
        connection.execute(
            "INSERT OR REPLACE INTO gallery_index_meta(key, value) VALUES('fts_available', '0')"
        )
        print(f"[Universal Extractor] Gallery FTS unavailable, falling back to LIKE search: {error}")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_source ON gallery_images(source_id)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_created ON gallery_images(created_at DESC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_dir ON gallery_images(relative_dir)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_category ON gallery_images(category)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_pinned ON gallery_images(pinned)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_color_family ON gallery_images(color_family)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_source_dir_created ON gallery_images(source_id, relative_dir, created_at DESC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_pinned_created ON gallery_images(pinned, created_at DESC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_category_created ON gallery_images(category, created_at DESC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_color_created ON gallery_images(color_family, created_at DESC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_filename_nocase ON gallery_images(filename COLLATE NOCASE)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_size_desc ON gallery_images(size DESC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_stable_created ON gallery_images(created_at DESC,relative_path ASC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_source_stable_created ON gallery_images(source_id,created_at DESC,relative_path ASC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_source_stable_filename ON gallery_images(source_id,filename COLLATE NOCASE DESC,relative_path ASC)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_images_color_status ON gallery_images(dominant_color,color_family_scores_json)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_color_family_created ON gallery_image_color_family(family, created_at DESC)")
    fingerprint_columns = {row["name"] for row in connection.execute("PRAGMA table_info(gallery_image_fingerprints)").fetchall()}
    if "file_hash" not in fingerprint_columns:
        connection.execute("ALTER TABLE gallery_image_fingerprints ADD COLUMN file_hash TEXT NOT NULL DEFAULT ''")
    for name, definition in {"asset_id": "TEXT NOT NULL DEFAULT ''", "content_revision": "INTEGER NOT NULL DEFAULT 0", "search_descriptor": "TEXT NOT NULL DEFAULT '{}'", "file_mtime_ns": "INTEGER NOT NULL DEFAULT 0"}.items():
        if name not in fingerprint_columns:
            connection.execute(f"ALTER TABLE gallery_image_fingerprints ADD COLUMN {name} {definition}")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_fingerprint_file ON gallery_image_fingerprints(file_hash)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_fingerprint_visual ON gallery_image_fingerprints(visual_hash)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_fingerprint_prompt ON gallery_image_fingerprints(prompt_hash)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_fingerprint_workflow ON gallery_image_fingerprints(workflow_hash)")
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_fingerprint_filename_group ON gallery_image_fingerprints(filename_group_key)")
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS gallery_image_embeddings (
            relative_path TEXT PRIMARY KEY,
            source_id TEXT NOT NULL DEFAULT '',
            asset_id TEXT NOT NULL DEFAULT '',
            content_revision INTEGER NOT NULL DEFAULT 0,
            file_size INTEGER NOT NULL DEFAULT 0,
            file_mtime_ns INTEGER NOT NULL DEFAULT 0,
            model_id TEXT NOT NULL DEFAULT '',
            dim INTEGER NOT NULL DEFAULT 0,
            embedding BLOB NOT NULL DEFAULT X'',
            error TEXT NOT NULL DEFAULT '',
            indexed_at REAL NOT NULL DEFAULT 0
        )
        """
    )
    connection.execute("CREATE INDEX IF NOT EXISTS idx_gallery_embeddings_model ON gallery_image_embeddings(model_id)")
    env._apply_gallery_index_migrations(connection)
    connection.commit()


def _connect_gallery_index_db(env) -> sqlite3.Connection:
    if QUERY_ONLY.get():
        connections = READ_CONNECTIONS.get()
        if connections is not None and env.GALLERY_INDEX_DB_FILE in connections:
            return BorrowedReadConnection(connections[env.GALLERY_INDEX_DB_FILE])
        connection = sqlite3.connect(
            Path(env.GALLERY_INDEX_DB_FILE).absolute().as_uri() + "?mode=ro",
            uri=True,
            timeout=env.GALLERY_INDEX_BUSY_TIMEOUT_MS / 1000,
            factory=env.ClosingConnection,
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA query_only=ON")
        if connections is not None:
            connections[env.GALLERY_INDEX_DB_FILE] = connection
            return BorrowedReadConnection(connection)
        return connection
    env.ensure_data_dir()
    runtime = env.get_runtime()
    if env._gallery_index_file_has_invalid_header():
        env._quarantine_gallery_index_db("invalid sqlite header")
        runtime.index_initialized.clear()
    connection = sqlite3.connect(env.GALLERY_INDEX_DB_FILE, timeout=env.GALLERY_INDEX_BUSY_TIMEOUT_MS / 1000, factory=env.ClosingConnection)
    connection.row_factory = sqlite3.Row
    connection.execute(f"PRAGMA busy_timeout={env.GALLERY_INDEX_BUSY_TIMEOUT_MS}")
    identity = (env.GALLERY_INDEX_DB_FILE, os.stat(env.GALLERY_INDEX_DB_FILE).st_ino)
    try:
        if identity not in runtime.index_initialized:
            env._initialize_gallery_index_db(connection)
            runtime.index_initialized.add(identity)
            if runtime.index_anchor is None:
                runtime.index_anchor = sqlite3.connect(env.GALLERY_INDEX_DB_FILE, check_same_thread=False)
                runtime.index_anchor.execute("SELECT value FROM gallery_index_meta LIMIT 1").fetchall()
    except sqlite3.DatabaseError as error:
        connection.close()
        if not env._is_gallery_index_corruption(error):
            raise
        env._quarantine_gallery_index_db(str(error))
        runtime.index_initialized.clear()
        return env._connect_gallery_index_db()
    return connection


def _index_meta_get(env, connection: sqlite3.Connection, key: str) -> str:
    row = connection.execute("SELECT value FROM gallery_index_meta WHERE key = ?", (key,)).fetchone()
    return str(row["value"]) if row else ""


def _index_meta_set(env, connection: sqlite3.Connection, key: str, value: str):
    connection.execute(
        "INSERT INTO gallery_index_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


def _search_text_for_row(env, row: sqlite3.Row | dict[str, Any]) -> str:
    return " ".join(
        [
            str(row["filename"] or ""),
            str(row["relative_path"] or ""),
            str(row["title"] or ""),
            str(row["category"] or ""),
            str(row["notes"] or ""),
        ]
    )


def _fts_match_query(env, search: str) -> str:
    value = str(search or "").strip()
    if len(value) < 3:
        return ""
    return f'"{value.replace(chr(34), chr(34) + chr(34))}"'


def _color_family_rows_for_image(env, row: sqlite3.Row | dict[str, Any]) -> list[tuple[str, str, float, int]]:
    relative_path = str(row["relative_path"])
    created_at = int(row["created_at"] or 0)
    families: dict[str, float] = {}
    primary_family = str(row["color_family"] or "").strip()
    if primary_family:
        families[primary_family] = max(families.get(primary_family, 0), 1.0)
    for family in str(row["color_families_text"] or "").splitlines():
        family = family.strip()
        if family:
            families[family] = max(families.get(family, 0), env.COLOR_FAMILY_MIN_RATIO)
    try:
        score_map = json.loads(str(row["color_family_scores_json"] or "{}"))
    except json.JSONDecodeError:
        score_map = {}
    if isinstance(score_map, dict):
        for family, score in score_map.items():
            try:
                parsed_score = float(score)
            except (TypeError, ValueError):
                continue
            if parsed_score >= env.COLOR_FAMILY_MIN_RATIO or family in {"warm", "cool", "low_saturation"} and parsed_score > 0:
                families[str(family)] = max(families.get(str(family), 0), parsed_score)
    return [(relative_path, family, score, created_at) for family, score in sorted(families.items())]


def _sync_auxiliary_rows(env, connection: sqlite3.Connection, rows: list[sqlite3.Row | dict[str, Any]], remove_paths: list[str] | None = None):
    fts = env._index_meta_get(connection, "fts_available") == "1"

    def row_ids(paths):
        found = {}
        for batch in env.iter_sqlite_batches(paths):
            placeholders = ",".join("?" for _ in batch)
            found.update({
                row["relative_path"]: row["fts_rowid"]
                for row in connection.execute(
                    f"SELECT relative_path,fts_rowid FROM gallery_fts_rows WHERE relative_path IN ({placeholders})", batch
                )
            })
        return found

    removed_paths = [env.normalize_relative_path(path) for path in (remove_paths or []) if env.normalize_relative_path(path)]
    if removed_paths:
        connection.executemany("DELETE FROM gallery_image_color_family WHERE relative_path = ?", [(path,) for path in removed_paths])
        connection.executemany("DELETE FROM gallery_image_fingerprints WHERE relative_path = ?", [(path,) for path in removed_paths])
        connection.executemany("DELETE FROM gallery_image_embeddings WHERE relative_path = ?", [(path,) for path in removed_paths])
        if fts:
            connection.executemany("DELETE FROM gallery_images_fts WHERE rowid = ?", [(value,) for value in row_ids(removed_paths).values()])
            connection.executemany("DELETE FROM gallery_fts_rows WHERE relative_path = ?", [(path,) for path in removed_paths])

    if not rows:
        return

    rows = list({str(row["relative_path"]): row for row in rows}.values())
    relative_paths = [str(row["relative_path"]) for row in rows]
    connection.executemany("DELETE FROM gallery_image_color_family WHERE relative_path = ?", [(path,) for path in relative_paths])
    color_rows: list[tuple[str, str, float, int]] = []
    for row in rows:
        color_rows.extend(env._color_family_rows_for_image(row))
    if color_rows:
        connection.executemany(
            """
            INSERT OR REPLACE INTO gallery_image_color_family(relative_path, family, score, created_at)
            VALUES(?, ?, ?, ?)
            """,
            color_rows,
        )

    if fts:
        mapped = row_ids(relative_paths)
        connection.executemany("DELETE FROM gallery_images_fts WHERE rowid = ?", [(value,) for value in mapped.values()])
        if len(mapped) != len(relative_paths):
            last = connection.execute("SELECT COALESCE(MAX(fts_rowid),0) FROM gallery_fts_rows").fetchone()[0]
            for path in relative_paths:
                if path not in mapped:
                    last += 1
                    mapped[path] = last
            connection.executemany("INSERT OR IGNORE INTO gallery_fts_rows(relative_path,fts_rowid) VALUES(?,?)", mapped.items())
        connection.executemany(
            "INSERT INTO gallery_images_fts(rowid,relative_path,search_text) VALUES(?, ?, ?)",
            [(mapped[str(row["relative_path"])], str(row["relative_path"]), env._search_text_for_row(row)) for row in rows],
        )


def _ensure_auxiliary_tables_current(env, connection: sqlite3.Connection):
    if QUERY_ONLY.get():
        return False
    if env._index_meta_get(connection, "auxiliary_schema_version") == str(env.GALLERY_INDEX_SCHEMA_VERSION):
        return
    rows = connection.execute(
        """
        SELECT relative_path, filename, title, category, notes, color_family, color_families_text,
               color_family_scores_json, created_at
        FROM gallery_images
        """
    ).fetchall()
    connection.execute("DELETE FROM gallery_image_color_family")
    if env._index_meta_get(connection, "fts_available") == "1":
        connection.execute("DELETE FROM gallery_images_fts")
        connection.execute("DELETE FROM gallery_fts_rows")
    env._sync_auxiliary_rows(connection, rows)
    env._index_meta_set(connection, "auxiliary_schema_version", str(env.GALLERY_INDEX_SCHEMA_VERSION))
