"""Optional offline local semantic vision retrieval (ComfyUI clip_vision / ONNX / local transformers)."""
from __future__ import annotations

import hashlib
import heapq
import importlib
import importlib.util
import io
import os
from threading import RLock
import time
from typing import Any

from .image_safety import guarded_image_open

try:
    import numpy as np
except ImportError:
    np = None  # type: ignore[assignment]

try:
    import folder_paths  # type: ignore
except ImportError:
    folder_paths = None  # type: ignore[assignment]


_MODEL_LOCK = RLock()
_ENCODER_LOCK = RLock()
_DISCOVERY_CACHE: dict[str, Any] = {"loaded_at": 0.0, "models": [], "dirs": [], "reason": "no_local_model"}
_LOADED_ENCODERS: dict[tuple[str, str], Any] = {}
_CUSTOM_ENCODER: Any = None

_IMAGE_EXTS_COMFY = (".safetensors", ".pt", ".bin")
_CHUNK_SIZE = 2048
_CLIP_MEAN = (0.48145466, 0.4578275, 0.40821073)
_CLIP_STD = (0.26862954, 0.26130258, 0.27577711)


def _has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except (ImportError, ValueError, ModuleNotFoundError):
        return False


def _runtime_flags() -> dict[str, bool]:
    has_np = np is not None
    has_torch = _has_module("torch")
    return {
        "numpy": has_np,
        "onnx": has_np and _has_module("onnxruntime"),
        "comfy_clip_vision": has_np and has_torch and _has_module("comfy.clip_vision"),
        "transformers": has_np and has_torch and _has_module("transformers"),
    }


def _candidate_model_dirs() -> list[str]:
    dirs: list[str] = []
    seen: set[str] = set()

    def _add(path: str) -> None:
        cleaned = os.path.abspath(path.strip()) if path and path.strip() else ""
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            dirs.append(cleaned)

    raw_env_dirs = os.environ.get("UNIVERSAL_EXTRACTOR_CLIP_VISION_DIRS", "")
    for item in raw_env_dirs.split(os.pathsep):
        _add(item)

    if folder_paths is not None:
        getter = getattr(folder_paths, "get_folder_paths", None)
        if callable(getter):
            try:
                for p in getter("clip_vision") or []:
                    _add(str(p))
            except Exception:
                pass
        base_path = getattr(folder_paths, "base_path", "")
        if base_path:
            _add(os.path.join(str(base_path), "models", "clip_vision"))

    return dirs


def _classify_path(path: str, flags: dict[str, bool]) -> tuple[dict[str, Any] | None, str]:
    if os.path.isdir(path):
        if os.path.isfile(os.path.join(path, "config.json")):
            name = os.path.basename(os.path.normpath(path))
            if not flags["transformers"]:
                return None, "missing_runtime"
            return {
                "id": f"transformers:{name}",
                "name": name,
                "backend": "transformers",
                "path": path,
            }, ""
        return None, ""

    if not os.path.isfile(path):
        return None, ""

    lower = path.lower()
    filename = os.path.basename(path)
    stem = os.path.splitext(filename)[0]
    if lower.endswith(".onnx"):
        if not flags["onnx"]:
            return None, "missing_runtime"
        return {
            "id": f"onnx:{filename}",
            "name": stem,
            "backend": "onnx",
            "path": path,
        }, ""

    if lower.endswith(_IMAGE_EXTS_COMFY):
        if not flags["comfy_clip_vision"]:
            return None, "missing_runtime"
        return {
            "id": f"comfy_clip_vision:{filename}",
            "name": stem,
            "backend": "comfy_clip_vision",
            "path": path,
        }, ""

    return None, ""


def _scan_models_uncached() -> tuple[list[dict[str, Any]], list[str], str]:
    flags = _runtime_flags()
    models: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    missing_runtime_seen = False

    def _register(candidate_path: str) -> None:
        nonlocal missing_runtime_seen
        entry, issue = _classify_path(candidate_path, flags)
        if issue == "missing_runtime":
            missing_runtime_seen = True
        if entry and entry["id"] not in seen_ids:
            seen_ids.add(entry["id"])
            models.append(entry)

    explicit = os.environ.get("UNIVERSAL_EXTRACTOR_SEMANTIC_MODEL", "").strip()
    if explicit:
        _register(os.path.abspath(explicit))

    dirs = _candidate_model_dirs()
    for directory in dirs:
        if not os.path.isdir(directory):
            continue
        try:
            entries = sorted(os.listdir(directory))
        except OSError:
            continue
        for entry_name in entries:
            if entry_name.startswith("."):
                continue
            _register(os.path.join(directory, entry_name))

    if _CUSTOM_ENCODER is not None and not models and np is not None:
        models.append({
            "id": "custom:encoder",
            "name": "Custom Local Encoder",
            "backend": "custom",
            "path": "",
        })

    if models:
        reason = ""
    elif missing_runtime_seen or np is None:
        reason = "missing_runtime"
    else:
        reason = "no_local_model"

    return models, dirs, reason


def discover_semantic_models(refresh: bool = False) -> dict[str, Any]:
    with _MODEL_LOCK:
        now = time.monotonic()
        if not refresh and _DISCOVERY_CACHE["loaded_at"] > 0 and now - _DISCOVERY_CACHE["loaded_at"] < 15.0:
            # Re-check custom hook if tests set _CUSTOM_ENCODER after first scan.
            if _CUSTOM_ENCODER is None or any(m["id"] == "custom:encoder" for m in _DISCOVERY_CACHE["models"]):
                return {
                    "models": list(_DISCOVERY_CACHE["models"]),
                    "dirs": list(_DISCOVERY_CACHE["dirs"]),
                    "reason": _DISCOVERY_CACHE["reason"],
                }

        models, dirs, reason = _scan_models_uncached()
        _DISCOVERY_CACHE.update({"loaded_at": now, "models": models, "dirs": dirs, "reason": reason})
        if refresh:
            with _ENCODER_LOCK:
                _LOADED_ENCODERS.clear()
        return {"models": list(models), "dirs": list(dirs), "reason": reason}


def _resolve_active_model(model_id: str = "", refresh: bool = False) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    discovery = discover_semantic_models(refresh=refresh)
    models = discovery["models"]
    active: dict[str, Any] | None = None
    if models:
        if model_id:
            for item in models:
                if item["id"] == model_id:
                    active = item
                    break
        if active is None:
            active = models[0]
    return active, discovery


def _load_encoder(model_entry: dict[str, Any]) -> Any:
    if model_entry["backend"] == "custom" and _CUSTOM_ENCODER is not None:
        return _CUSTOM_ENCODER

    key = (model_entry["id"], model_entry["path"])
    with _ENCODER_LOCK:
        cached = _LOADED_ENCODERS.get(key)
        if cached is not None:
            return cached

        backend = model_entry["backend"]
        path = model_entry["path"]
        if backend == "onnx":
            ort = importlib.import_module("onnxruntime")
            providers = [p for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider") if p in getattr(ort, "get_available_providers", lambda: ["CPUExecutionProvider"])()]
            if not providers:
                providers = ["CPUExecutionProvider"]
            loaded = ort.InferenceSession(path, providers=providers)
        elif backend == "comfy_clip_vision":
            clip_vision_mod = importlib.import_module("comfy.clip_vision")
            loaded = clip_vision_mod.load(path)
        elif backend == "transformers":
            transformers_mod = importlib.import_module("transformers")
            torch = importlib.import_module("torch")
            processor = transformers_mod.AutoImageProcessor.from_pretrained(path, local_files_only=True)
            model = transformers_mod.AutoModel.from_pretrained(path, local_files_only=True)
            model.eval()
            if torch.cuda.is_available():
                try:
                    model = model.to("cuda")
                except Exception:
                    pass
            loaded = (processor, model)
        else:
            raise ValueError(f"Unsupported semantic model backend: {backend}")

        _LOADED_ENCODERS[key] = loaded
        return loaded


def _l2_normalize(vector: Any):
    if np is None:
        raise RuntimeError("numpy is required for semantic search")
    arr = np.asarray(vector, dtype=np.float32).reshape(-1)
    if arr.size == 0:
        raise ValueError("Empty semantic embedding vector")
    norm = float(np.linalg.norm(arr))
    if norm <= 1e-12 or not np.isfinite(norm):
        raise ValueError("Degenerate semantic embedding vector")
    return (arr / norm).astype(np.float32)


def _prepare_semantic_rgb(source: Any):
    from PIL import Image, ImageOps

    if hasattr(source, "seek"):
        try:
            source.seek(0)
        except Exception:
            pass

    with guarded_image_open(source) as original:
        original.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
        with ImageOps.exif_transpose(original) as oriented:
            with oriented.convert("RGBA") as rgba:
                with Image.new("RGBA", rgba.size, "white") as background:
                    background.alpha_composite(rgba)
                    return background.convert("RGB")


def _encode_comfy_clip_vision(clip_vision_model: Any, pil_rgb) -> Any:
    torch = importlib.import_module("torch")
    with pil_rgb.resize((512, 512)) as resized:
        arr = np.asarray(resized, dtype=np.float32) / 255.0
    tensor = torch.from_numpy(arr).unsqueeze(0)  # [1, H, W, 3]
    with torch.no_grad():
        output = clip_vision_model.encode_image(tensor)
    if hasattr(output, "image_embeds") and output.image_embeds is not None:
        raw = output.image_embeds
    elif isinstance(output, dict) and output.get("image_embeds") is not None:
        raw = output["image_embeds"]
    elif hasattr(output, "penultimate_hidden_states") and output.penultimate_hidden_states is not None:
        raw = output.penultimate_hidden_states.mean(dim=1)
    elif isinstance(output, dict) and output.get("penultimate_hidden_states") is not None:
        raw = output["penultimate_hidden_states"].mean(dim=1)
    elif isinstance(output, dict) and output.get("last_hidden_state") is not None:
        raw = output["last_hidden_state"].mean(dim=1)
    else:
        raw = output
    return _l2_normalize(raw.detach().cpu().numpy())


def _encode_onnx(session: Any, pil_rgb) -> Any:
    from PIL import Image

    inp = session.get_inputs()[0]
    shape = list(getattr(inp, "shape", []) or [])
    is_nhwc = len(shape) == 4 and shape[-1] == 3 and shape[1] != 3
    if is_nhwc:
        h = shape[1] if isinstance(shape[1], int) and shape[1] > 0 else 224
        w = shape[2] if isinstance(shape[2], int) and shape[2] > 0 else 224
    else:
        h = shape[2] if len(shape) == 4 and isinstance(shape[2], int) and shape[2] > 0 else 224
        w = shape[3] if len(shape) == 4 and isinstance(shape[3], int) and shape[3] > 0 else 224

    with pil_rgb.resize((int(w), int(h)), Image.Resampling.BICUBIC) as resized:
        arr = np.asarray(resized, dtype=np.float32) / 255.0
    mean = np.asarray(_CLIP_MEAN, dtype=np.float32)
    std = np.asarray(_CLIP_STD, dtype=np.float32)
    arr = (arr - mean) / std
    if not is_nhwc:
        arr = np.transpose(arr, (2, 0, 1))
    batch = np.expand_dims(arr, axis=0).astype(np.float32)
    out = session.run(None, {inp.name: batch})[0]
    out_arr = np.asarray(out, dtype=np.float32)
    if out_arr.ndim == 3:
        out_arr = out_arr.mean(axis=1)
    return _l2_normalize(out_arr)


def _encode_transformers(processor_and_model: Any, pil_rgb) -> Any:
    torch = importlib.import_module("torch")
    processor, model = processor_and_model
    inputs = processor(images=pil_rgb, return_tensors="pt")
    try:
        device = next(model.parameters()).device
        inputs = {k: v.to(device) if hasattr(v, "to") else v for k, v in inputs.items()}
    except Exception:
        pass
    with torch.no_grad():
        if hasattr(model, "get_image_features"):
            raw = model.get_image_features(**inputs)
        else:
            out = model(**inputs)
            if hasattr(out, "pooler_output") and out.pooler_output is not None:
                raw = out.pooler_output
            elif hasattr(out, "last_hidden_state") and out.last_hidden_state is not None:
                raw = out.last_hidden_state.mean(dim=1)
            else:
                raw = out[0].mean(dim=1)
    return _l2_normalize(raw.detach().cpu().numpy())


def encode_image_source(source: Any, model_id: str = ""):
    if np is None:
        raise RuntimeError("numpy is required for semantic search")
    active, _ = _resolve_active_model(model_id=model_id)
    if active is None:
        raise ValueError("No local semantic vision model is available")
    encoder = _load_encoder(active)
    with _prepare_semantic_rgb(source) as pil_rgb:
        if _CUSTOM_ENCODER is not None and encoder is _CUSTOM_ENCODER:
            vec = _l2_normalize(encoder(pil_rgb))
        elif active["backend"] == "onnx":
            vec = _encode_onnx(encoder, pil_rgb)
        elif active["backend"] == "comfy_clip_vision":
            vec = _encode_comfy_clip_vision(encoder, pil_rgb)
        elif active["backend"] == "transformers":
            vec = _encode_transformers(encoder, pil_rgb)
        else:
            raise ValueError(f"Unsupported backend: {active['backend']}")
    return vec, active


def get_search_status(env, refresh: bool = False, model_id: str = "") -> dict[str, Any]:
    active, discovery = _resolve_active_model(model_id=model_id, refresh=refresh)
    sources = {source["id"]: source for source in env.list_gallery_sources() if source.get("enabled")}
    source_ids = sorted(sources.keys())

    total = 0
    v_ready = 0
    s_ready = 0
    active_dim = 0

    if source_ids:
        placeholders = ",".join("?" for _ in source_ids)
        with env._connect_gallery_index_db() as db:
            total = int(
                db.execute(
                    f"SELECT COUNT(*) FROM gallery_images WHERE source_id IN ({placeholders})",
                    source_ids,
                ).fetchone()[0]
            )
            v_ready = int(
                db.execute(
                    f"""
                    SELECT COUNT(*)
                    FROM gallery_images img
                    JOIN gallery_image_fingerprints fp USING(relative_path)
                    WHERE img.source_id IN ({placeholders})
                      AND fp.version = ?
                      AND fp.asset_id = img.asset_id
                      AND fp.content_revision = img.content_revision
                      AND fp.file_size = img.size
                      AND fp.modified_at = img.modified_at
                      AND fp.file_mtime_ns > 0
                    """,
                    [*source_ids, env.FINGERPRINT_VERSION],
                ).fetchone()[0]
            )
            if active is not None:
                row = db.execute(
                    f"""
                    SELECT COUNT(*) AS cnt, MAX(emb.dim) AS dim
                    FROM gallery_images img
                    JOIN gallery_image_embeddings emb USING(relative_path)
                    WHERE img.source_id IN ({placeholders})
                      AND emb.model_id = ?
                      AND emb.asset_id = img.asset_id
                      AND emb.content_revision = img.content_revision
                      AND emb.file_size = img.size
                      AND emb.file_mtime_ns > 0
                      AND length(emb.embedding) > 0
                    """,
                    [*source_ids, active["id"]],
                ).fetchone()
                if row:
                    s_ready = int(row["cnt"] or 0)
                    active_dim = int(row["dim"] or 0)

    return {
        "visual": {
            "available": True,
            "accelerated": bool(np is not None),
            "indexed": v_ready,
            "total": total,
            "pending": max(0, total - v_ready),
        },
        "semantic": {
            "available": bool(active),
            "backend": active["backend"] if active else None,
            "model_id": active["id"] if active else "",
            "model_name": active["name"] if active else "",
            "dim": active_dim,
            "indexed": s_ready,
            "total": total,
            "pending": max(0, total - s_ready) if active else 0,
            "reason": "" if active else discovery["reason"],
            "model_dirs": discovery["dirs"],
            "available_models": [
                {"id": item["id"], "name": item["name"], "backend": item["backend"]}
                for item in discovery["models"]
            ],
        },
    }


def build_semantic_index(env, context, model_id: str = "") -> dict[str, Any]:
    if np is None:
        raise ValueError("NumPy is unavailable; cannot build semantic index")
    active, _ = _resolve_active_model(model_id=model_id)
    if active is None:
        raise ValueError("No local semantic vision model is available")
    active_id = str(active["id"])
    sources = {source["id"]: source for source in env.list_gallery_sources() if source.get("enabled")}

    with env._connect_gallery_index_db() as db:
        total = int(db.execute("SELECT COUNT(*) FROM gallery_images").fetchone()[0])

    last = ""
    completed = 0
    failed = 0
    while True:
        context.checkpoint(completed, total)
        with env._connect_gallery_index_db() as db:
            rows = db.execute(
                """
                SELECT img.*, emb.model_id AS emb_model_id, emb.asset_id AS emb_asset_id,
                       emb.content_revision AS emb_revision, emb.file_size AS emb_size,
                       emb.file_mtime_ns AS emb_mtime_ns, emb.dim AS emb_dim,
                       length(emb.embedding) AS emb_bytes
                FROM gallery_images img
                LEFT JOIN gallery_image_embeddings emb USING(relative_path)
                WHERE img.relative_path > ?
                ORDER BY img.relative_path
                LIMIT 64
                """,
                (last,),
            ).fetchall()
        if not rows:
            break

        for row in rows:
            context.checkpoint(completed, total)
            last = str(row["relative_path"])
            if str(row["source_id"]) not in sources:
                completed += 1
                continue
            already_fresh = (
                row["emb_model_id"] == active_id
                and row["emb_asset_id"] == row["asset_id"]
                and int(row["emb_revision"] or 0) == int(row["content_revision"] or 0)
                and int(row["emb_size"] or 0) == int(row["size"] or 0)
                and int(row["emb_mtime_ns"] or 0) > 0
                and int(row["emb_bytes"] or 0) > 0
            )
            if already_fresh:
                completed += 1
                continue

            before_stat = None
            full_path = ""
            error_msg = ""
            emb_blob = b""
            emb_dim = 0
            try:
                _, full_path = env.resolve_image_path(last)
                before_stat = os.stat(full_path)
                vec, _ = encode_image_source(full_path, model_id=active_id)
                emb_arr = np.asarray(vec, dtype=np.float16)
                emb_dim = int(emb_arr.shape[0])
                emb_blob = emb_arr.tobytes()
            except Exception as error:
                failed += 1
                error_msg = str(error)[:500]

            if before_stat is not None and full_path:
                try:
                    current_stat = os.stat(full_path)
                    if (before_stat.st_size, before_stat.st_mtime_ns) == (current_stat.st_size, current_stat.st_mtime_ns):
                        with env.FILE_OPERATION_LOCK, env._connect_gallery_index_db() as db:
                            catalog = env.get_runtime().catalog
                            identity = catalog.get(row["asset_id"]) if catalog and row["asset_id"] else None
                            if not identity or (
                                identity["availability"] == "online"
                                and identity["content_revision"] == row["content_revision"]
                                and identity["relative_path"] == row["source_relative_path"]
                                and identity["source_id"] == row["source_id"]
                            ):
                                db.execute(
                                    """
                                    INSERT INTO gallery_image_embeddings(
                                        relative_path, source_id, asset_id, content_revision,
                                        file_size, file_mtime_ns, model_id, dim, embedding, error, indexed_at
                                    )
                                    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                    ON CONFLICT(relative_path) DO UPDATE SET
                                        source_id = excluded.source_id,
                                        asset_id = excluded.asset_id,
                                        content_revision = excluded.content_revision,
                                        file_size = excluded.file_size,
                                        file_mtime_ns = excluded.file_mtime_ns,
                                        model_id = excluded.model_id,
                                        dim = excluded.dim,
                                        embedding = excluded.embedding,
                                        error = excluded.error,
                                        indexed_at = excluded.indexed_at
                                    """,
                                    (
                                        last,
                                        str(row["source_id"]),
                                        str(row["asset_id"] or ""),
                                        int(row["content_revision"] or 0),
                                        int(current_stat.st_size),
                                        int(current_stat.st_mtime_ns),
                                        active_id,
                                        emb_dim,
                                        emb_blob,
                                        error_msg,
                                        time.time(),
                                    ),
                                )
                except OSError:
                    pass
            completed += 1

    context.checkpoint(completed, total)
    return {"ok": True, "completed": completed, "failed": failed, "model_id": active_id}


def _cosine_to_score(cosine: float) -> float:
    return round(max(0.0, min(99.9, (float(cosine) - 0.15) / 0.85 * 100.0)), 1)


def _query_sha256(image_source: Any) -> str:
    if isinstance(image_source, (bytes, bytearray)):
        return hashlib.sha256(image_source).hexdigest()
    if isinstance(image_source, io.BytesIO):
        pos = image_source.tell()
        image_source.seek(0)
        digest = hashlib.sha256(image_source.read()).hexdigest()
        image_source.seek(pos)
        return digest
    if isinstance(image_source, (str, os.PathLike)) and os.path.isfile(image_source):
        hasher = hashlib.sha256()
        with open(image_source, "rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                hasher.update(chunk)
        return hasher.hexdigest()
    return ""


def find_images_semantic(
    env,
    image_source: Any,
    *,
    file_hash: str = "",
    minimum: float = 70,
    model_id: str = "",
    exclude_relative_path: str = "",
) -> dict[str, Any]:
    status = get_search_status(env, refresh=False, model_id=model_id)
    sem_status = status["semantic"]
    if not sem_status["available"] or np is None:
        return {
            "matches": [],
            "indexed": 0,
            "total": sem_status["total"],
            "pending": 0,
            "failed": 0,
            "mode": "semantic",
            "engine_used": "unavailable",
            "model_id": "",
            "semantic_status": sem_status,
        }

    q_hash = file_hash or _query_sha256(image_source)
    exclude_key = ""
    if exclude_relative_path:
        try:
            exclude_key = env.make_image_ref(*env.parse_image_ref(exclude_relative_path))
        except Exception:
            exclude_key = str(exclude_relative_path).strip()
    query_vec, active = encode_image_source(image_source, model_id=model_id)
    active_id = str(active["id"])
    dim = int(query_vec.shape[0])

    sources = {source["id"]: source for source in env.list_gallery_sources() if source.get("enabled")}
    ready = 0
    failed = 0
    total = 0
    best: list[tuple[float, str, dict[str, Any], bool]] = []

    def _consider_chunk(chunk_rows: list[dict[str, Any]], chunk_vecs: list[Any], chunk_exact: list[bool]):
        vec_indices = [i for i, v in enumerate(chunk_vecs) if v is not None]
        cos_scores: dict[int, float] = {}
        if vec_indices:
            mat = np.stack([chunk_vecs[i] for i in vec_indices], axis=0).astype(np.float32)
            sims = mat @ query_vec
            for pos, orig_idx in enumerate(vec_indices):
                cos_scores[orig_idx] = _cosine_to_score(float(sims[pos]))

        for idx, (row_dict, exact) in enumerate(zip(chunk_rows, chunk_exact)):
            if exclude_key and row_dict["relative_path"] == exclude_key:
                continue
            score = 100.0 if exact else cos_scores.get(idx, 0.0)
            if score < minimum:
                continue
            item = (score, row_dict["relative_path"], row_dict, exact)
            if len(best) < 50:
                heapq.heappush(best, item)
            elif item[:2] > best[0][:2]:
                heapq.heapreplace(best, item)

    with env._connect_gallery_index_db() as db:
        cursor = db.execute(
            """
            SELECT image.*, fp.file_hash AS search_file_hash,
                   emb.model_id AS emb_model_id, emb.asset_id AS emb_asset_id,
                   emb.content_revision AS emb_revision, emb.file_size AS emb_size,
                   emb.file_mtime_ns AS emb_mtime_ns, emb.dim AS emb_dim,
                   emb.embedding AS emb_blob, emb.error AS emb_error
            FROM gallery_images image
            LEFT JOIN gallery_image_embeddings emb USING(relative_path)
            LEFT JOIN gallery_image_fingerprints fp USING(relative_path)
            """
        )
        while True:
            rows = cursor.fetchmany(_CHUNK_SIZE)
            if not rows:
                break
            chunk_rows: list[dict[str, Any]] = []
            chunk_vecs: list[Any] = []
            chunk_exact: list[bool] = []
            for row in rows:
                source = sources.get(row["source_id"])
                if not source:
                    continue
                total += 1
                if row["emb_model_id"] != active_id or row["emb_asset_id"] != row["asset_id"] or int(row["emb_revision"] or 0) != int(row["content_revision"] or 0) or int(row["emb_size"] or 0) != int(row["size"] or 0) or not row["emb_mtime_ns"]:
                    continue
                blob = row["emb_blob"] or b""
                if not blob or int(row["emb_dim"] or 0) != dim or len(blob) != dim * 2:
                    if row["emb_error"]:
                        failed += 1
                    continue
                ready += 1
                vec = np.frombuffer(blob, dtype=np.float16)
                exact = bool(q_hash and row["search_file_hash"] and row["search_file_hash"] == q_hash)
                chunk_rows.append(dict(row))
                chunk_vecs.append(None if exact else vec)
                chunk_exact.append(exact)
            if chunk_rows:
                _consider_chunk(chunk_rows, chunk_vecs, chunk_exact)

    matches = []
    for score, _, row, exact in sorted(best, key=lambda item: (-item[0], item[1])):
        source = sources[row["source_id"]]
        try:
            _, full_path = env.resolve_image_path(row["relative_path"])
            stat = os.stat(full_path)
            if stat.st_size != row["size"] or stat.st_mtime_ns != row["emb_mtime_ns"]:
                continue
        except (OSError, ValueError):
            continue
        image = {**env._image_row_to_payload(row, source), **env._image_row_state(row)}
        matches.append(
            {
                "image": image,
                "score": score,
                "match_type": "exact" if exact else "similar",
                "match_reason": "exact_file" if exact else "semantic_match",
                "semantic_score": score,
                "full_path": full_path,
            }
        )

    return {
        "matches": matches,
        "indexed": ready,
        "total": total,
        "pending": max(0, total - ready),
        "failed": failed,
        "mode": "semantic",
        "engine_used": "semantic",
        "model_id": active_id,
        "semantic_status": sem_status,
    }


def find_images_dual(
    env,
    descriptor: dict[str, Any],
    image_source: Any,
    minimum: float = 70,
    mode: str = "hybrid",
    model_id: str = "",
    exclude_relative_path: str = "",
) -> dict[str, Any]:
    from .image_search import find_images

    if mode == "semantic":
        return find_images_semantic(
            env,
            image_source,
            file_hash=str(descriptor.get("file_hash") or ""),
            minimum=minimum,
            model_id=model_id,
            exclude_relative_path=exclude_relative_path,
        )

    status = get_search_status(env, refresh=False, model_id=model_id)
    sem_status = status["semantic"]
    if not sem_status["available"] or np is None:
        visual_res = find_images(env, descriptor, minimum, exclude_relative_path=exclude_relative_path)
        visual_res["mode"] = "hybrid"
        visual_res["engine_used"] = "visual"
        visual_res["semantic_fallback"] = True
        visual_res["semantic_status"] = sem_status
        return visual_res

    floor = max(50, int(minimum) - 10)
    visual_res = find_images(env, descriptor, floor, exclude_relative_path=exclude_relative_path)
    semantic_res = find_images_semantic(
        env,
        image_source,
        file_hash=str(descriptor.get("file_hash") or ""),
        minimum=floor,
        model_id=model_id,
        exclude_relative_path=exclude_relative_path,
    )

    merged: dict[str, dict[str, Any]] = {}
    for item in visual_res.get("matches", []):
        rel = item["image"]["relative_path"]
        merged[rel] = {
            **item,
            "visual_score": item["score"],
        }

    for item in semantic_res.get("matches", []):
        rel = item["image"]["relative_path"]
        existing = merged.get(rel)
        if existing is None:
            merged[rel] = dict(item)
            continue

        if existing["match_type"] == "exact" or item["match_type"] == "exact":
            existing["score"] = 100.0
            existing["match_type"] = "exact"
            existing["match_reason"] = "exact_file"
            existing["semantic_score"] = item.get("semantic_score", item["score"])
            continue

        v_score = float(existing["score"])
        s_score = float(item["score"])
        fused = round(min(99.9, max(v_score, s_score * 0.96, 0.55 * v_score + 0.45 * s_score)), 1)
        existing["visual_score"] = v_score
        existing["semantic_score"] = s_score
        existing["score"] = fused
        existing["match_type"] = "similar"
        existing["match_reason"] = "hybrid_match"

    final_matches = [
        item for item in merged.values() if float(item["score"]) >= float(minimum)
    ]
    final_matches.sort(key=lambda item: (-float(item["score"]), str(item["image"]["relative_path"])))

    return {
        "matches": final_matches[:50],
        "indexed": visual_res.get("indexed", 0),
        "total": visual_res.get("total", 0),
        "pending": visual_res.get("pending", 0),
        "semantic_pending": semantic_res.get("pending", 0),
        "failed": int(visual_res.get("failed", 0)) + int(semantic_res.get("failed", 0)),
        "mode": "hybrid",
        "engine_used": "hybrid",
        "model_id": semantic_res.get("model_id", ""),
        "semantic_fallback": False,
        "semantic_status": sem_status,
    }
