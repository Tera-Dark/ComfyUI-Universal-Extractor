"""Local LoRA installation validator & path resolver (ComfyUI folder_paths + env fallback)."""
from __future__ import annotations

import os
import re
import time
from threading import RLock
from typing import Any

SUPPORTED_LORA_EXTENSIONS = (".safetensors", ".pt", ".ckpt", ".bin")
_FUZZY_STRIP_RE = re.compile(r"[^a-z0-9\u4e00-\u9fff]+")
_CACHE_TTL_SECONDS = 10.0

_LORA_INDEX_LOCK = RLock()
_LORA_INDEX_CACHE: dict[str, Any] = {
    "loaded_at": 0.0,
    "available": False,
    "by_rel": {},
    "by_stem": {},
    "by_fuzzy": {},
}


def _strip_lora_ext(path_value: str) -> str:
    normalized = path_value.replace("\\", "/").strip()
    lowered = normalized.lower()
    for ext in SUPPORTED_LORA_EXTENSIONS:
        if lowered.endswith(ext):
            return normalized[: -len(ext)]
    return normalized


def _fuzzy_key(stem: str) -> str:
    return _FUZZY_STRIP_RE.sub("", stem.lower())


def _scan_env_lora_dirs() -> list[str] | None:
    raw_dirs = os.environ.get("UNIVERSAL_EXTRACTOR_LORA_DIRS", "").strip()
    if not raw_dirs:
        return None
    collected: list[str] = []
    for raw_dir in raw_dirs.split(os.pathsep):
        root = raw_dir.strip()
        if not root or not os.path.isdir(root):
            continue
        for current_root, _dirs, files in os.walk(root):
            for filename in sorted(files):
                if filename.lower().endswith(SUPPORTED_LORA_EXTENSIONS):
                    rel = os.path.relpath(os.path.join(current_root, filename), root).replace("\\", "/")
                    collected.append(rel)
    return collected


def _discover_local_lora_files() -> tuple[bool, list[str]]:
    # Env override allows deterministic unit testing and non-ComfyUI setups.
    env_files = _scan_env_lora_dirs()
    if env_files is not None:
        return True, env_files

    try:
        import folder_paths  # type: ignore[import-not-found]

        get_list = getattr(folder_paths, "get_filename_list", None)
        if callable(get_list):
            files = get_list("loras")
            if isinstance(files, (list, tuple)):
                return True, [str(item) for item in files if isinstance(item, str) and item.strip()]
    except Exception:
        pass
    return False, []


def get_local_lora_index(*, force_refresh: bool = False) -> dict[str, Any]:
    """Return cached lookup tables of locally installed LoRAs."""
    now = time.monotonic()
    with _LORA_INDEX_LOCK:
        if not force_refresh and (now - float(_LORA_INDEX_CACHE.get("loaded_at", 0.0))) < _CACHE_TTL_SECONDS:
            return _LORA_INDEX_CACHE

        available, files = _discover_local_lora_files()
        by_rel: dict[str, str] = {}
        by_stem: dict[str, str] = {}
        by_fuzzy: dict[str, str] = {}

        for raw_path in files:
            rel = raw_path.replace("\\", "/").strip()
            if not rel:
                continue
            rel_no_ext = _strip_lora_ext(rel)
            stem = os.path.basename(rel_no_ext)
            by_rel.setdefault(rel.lower(), rel)
            by_rel.setdefault(rel_no_ext.lower(), rel)
            by_stem.setdefault(stem.lower(), rel)
            fk = _fuzzy_key(stem)
            if fk:
                by_fuzzy.setdefault(fk, rel)

        _LORA_INDEX_CACHE.update(
            {
                "loaded_at": now,
                "available": available,
                "by_rel": by_rel,
                "by_stem": by_stem,
                "by_fuzzy": by_fuzzy,
            }
        )
        return _LORA_INDEX_CACHE


def invalidate_local_lora_cache() -> None:
    with _LORA_INDEX_LOCK:
        _LORA_INDEX_CACHE["loaded_at"] = 0.0


def resolve_lora_name(name: str, index: dict[str, Any] | None = None) -> dict[str, Any]:
    """Resolve a recipe LoRA name/path against installed local LoRAs."""
    clean_name = str(name or "").replace("\\", "/").strip()
    if not clean_name:
        return {"local_status": "unknown", "local_path": None, "local_name": None}

    resolved_index = index if index is not None else get_local_lora_index()
    if not resolved_index.get("available"):
        return {"local_status": "unknown", "local_path": None, "local_name": None}

    no_ext = _strip_lora_ext(clean_name)
    stem = os.path.basename(no_ext)
    matched: str | None = (
        resolved_index["by_rel"].get(clean_name.lower())
        or resolved_index["by_rel"].get(no_ext.lower())
        or resolved_index["by_stem"].get(stem.lower())
    )
    if not matched:
        fk = _fuzzy_key(stem)
        if fk:
            matched = resolved_index["by_fuzzy"].get(fk)

    if matched:
        return {
            "local_status": "installed",
            "local_path": matched,
            "local_name": os.path.basename(_strip_lora_ext(matched)),
        }
    return {"local_status": "missing", "local_path": None, "local_name": None}


def enrich_recipe_loras(recipe: dict[str, Any]) -> dict[str, Any]:
    """Annotate recipe['loras'] and recipe['lora_manager']['loras'] with local installation state."""
    if not isinstance(recipe, dict):
        return recipe

    index = get_local_lora_index()
    if not index.get("available"):
        return recipe

    top_loras = recipe.get("loras")
    if isinstance(top_loras, list):
        for item in top_loras:
            if isinstance(item, dict) and item.get("name"):
                item.update(resolve_lora_name(str(item["name"]), index))

    lm = recipe.get("lora_manager")
    if isinstance(lm, dict) and isinstance(lm.get("loras"), list):
        for item in lm["loras"]:
            if isinstance(item, dict) and item.get("name"):
                item.update(resolve_lora_name(str(item["name"]), index))

    return recipe
