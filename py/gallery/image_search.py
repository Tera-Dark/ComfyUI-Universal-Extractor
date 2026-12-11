"""Local reverse image retrieval. Query uploads are decoded in memory, never imported."""
from __future__ import annotations

import hashlib
import heapq
import io
import json
import math
import os
from statistics import median

from .image_safety import guarded_image_open, extract_grayscale_pixels

try:
    import numpy as np
except ImportError:
    np = None  # type: ignore[assignment]


_COS = tuple(tuple(math.cos(math.pi * (2 * x + 1) * u / 64) for x in range(32)) for u in range(8))
_CHUNK_SIZE = 2048

if np is not None:
    _COS_NP = np.asarray(_COS, dtype=np.float64)
    _POPCOUNT_LUT = np.array([bin(i).count("1") for i in range(256)], dtype=np.uint8)
else:
    _COS_NP = None
    _POPCOUNT_LUT = None


def _compute_dct_phash(pixels: list[int] | tuple[int, ...]) -> int:
    if np is not None and _COS_NP is not None:
        mat = np.asarray(pixels, dtype=np.float64).reshape(32, 32)
        coeffs_2d = _COS_NP @ (mat @ _COS_NP.T)
        coeffs = coeffs_2d.ravel()[1:]
        coeffs = np.where(np.abs(coeffs) < 1e-7, 0.0, coeffs)
        center = float(np.median(coeffs))
        phash = 0
        for flag in (coeffs > center):
            phash = (phash << 1) | int(flag)
        return phash

    # Pure-Python fallback: separable low-frequency DCT.
    horizontal = [[sum(pixels[y * 32 + x] * _COS[u][x] for x in range(32)) for u in range(8)] for y in range(32)]
    coefficients = [sum(horizontal[y][u] * _COS[v][y] for y in range(32)) for v in range(8) for u in range(8)][1:]
    coefficients = [0 if abs(value) < 1e-7 else value for value in coefficients]
    center = median(coefficients)
    phash = 0
    for value in coefficients:
        phash = (phash << 1) | int(value > center)
    return phash


def _describe_pil_rgb(rgb, aspect: float) -> dict:
    from PIL import Image

    with rgb.resize((8, 8), Image.Resampling.LANCZOS) as small:
        colors = small.tobytes().hex()
    with rgb.convert("L") as gray:
        with gray.resize((32, 32), Image.Resampling.LANCZOS) as sample:
            pixels = extract_grayscale_pixels(sample)
        with gray.resize((9, 8), Image.Resampling.LANCZOS) as sample:
            diff = extract_grayscale_pixels(sample)

    phash = _compute_dct_phash(pixels)
    dhash = 0
    for y in range(8):
        for x in range(8):
            dhash = (dhash << 1) | int(diff[y * 9 + x] > diff[y * 9 + x + 1])
    return {"phash": f"{phash:016x}", "dhash": f"{dhash:016x}", "colors": colors, "aspect": float(aspect)}


def _open_oriented_rgb(path_or_stream):
    from PIL import Image, ImageOps

    with guarded_image_open(path_or_stream) as original:
        aspect = original.width / original.height
        if original.getexif().get(274) in {5, 6, 7, 8}:
            aspect = 1 / aspect
        # Reduce before copying/compositing: large PNGs should not allocate
        # another full-resolution RGBA buffer for a 32px descriptor.
        original.thumbnail((256, 256), Image.Resampling.LANCZOS)
        with ImageOps.exif_transpose(original) as oriented:
            with oriented.convert("RGBA") as rgba:
                with Image.new("RGBA", rgba.size, "white") as background:
                    background.alpha_composite(rgba)
                    return background.convert("RGB"), aspect


def describe_image(path):
    rgb, aspect = _open_oriented_rgb(path)
    with rgb:
        return _describe_pil_rgb(rgb, aspect)


def _describe_query_source(source, file_hash: str) -> dict:
    from PIL import ImageOps

    rgb, aspect = _open_oriented_rgb(source)
    with rgb:
        base = _describe_pil_rgb(rgb, aspect)
        with ImageOps.mirror(rgb) as mirrored:
            flipped = _describe_pil_rgb(mirrored, aspect)
        center_crop = None
        if rgb.width >= 48 and rgb.height >= 48:
            left = max(1, int(rgb.width * 0.08))
            top = max(1, int(rgb.height * 0.08))
            right = max(left + 1, rgb.width - left)
            bottom = max(top + 1, rgb.height - top)
            with rgb.crop((left, top, right, bottom)) as cropped:
                center_crop = _describe_pil_rgb(cropped, cropped.width / cropped.height)

    descriptor = {**base, "file_hash": file_hash, "flipped": flipped}
    if center_crop is not None:
        descriptor["center_crop"] = center_crop
    return descriptor


def describe_upload(payload):
    try:
        return _describe_query_source(io.BytesIO(payload), hashlib.sha256(payload).hexdigest())
    except Exception as error:
        raise ValueError("Cannot decode reference image (unsupported, damaged or exceeds pixel limit)") from error


def describe_query_file(path: str) -> dict:
    hasher = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            hasher.update(chunk)
    try:
        return _describe_query_source(path, hasher.hexdigest())
    except Exception as error:
        raise ValueError("Cannot decode reference image (unsupported, damaged or exceeds pixel limit)") from error


def match_score(query, candidate):
    try:
        p = (int(query["phash"], 16) ^ int(candidate["phash"], 16)).bit_count()
        d = (int(query["dhash"], 16) ^ int(candidate["dhash"], 16)).bit_count()
        left, right = bytes.fromhex(query["colors"]), bytes.fromhex(candidate["colors"])
        if len(left) != 192 or len(right) != 192:
            return 0
        color = sum(abs(a - b) for a, b in zip(left, right)) / (192 * 255)
        aspect = abs(math.log(query["aspect"] / candidate["aspect"]))
        # A hash collision on flat shapes should not outweigh different colors.
        score = 100 * (1 - .5 * p / 63 - .25 * d / 64 - .25 * min(1, color * 3))
        score -= min(18, aspect * 20)
        if p > 28 or d > 34 or color > .4:
            return 0
        return round(max(0, min(99.9, score)), 1)
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return 0


def match_score_with_reason(query, candidate) -> tuple[float, str]:
    best_score = float(match_score(query, candidate))
    best_reason = "visual_match"

    flipped = query.get("flipped")
    if isinstance(flipped, dict):
        raw_flipped = float(match_score(flipped, candidate))
        if raw_flipped > 0:
            flipped_score = round(max(0.0, raw_flipped - 3.5), 1)
            if flipped_score > best_score:
                best_score = flipped_score
                best_reason = "visual_mirrored"

    center_crop = query.get("center_crop")
    if isinstance(center_crop, dict):
        raw_crop = float(match_score(center_crop, candidate))
        if raw_crop > 0:
            crop_score = round(max(0.0, raw_crop - 5.0), 1)
            if crop_score >= 70.0 and crop_score > best_score:
                best_score = crop_score
                best_reason = "visual_cropped"

    return best_score, best_reason


def _score_variant_numpy(variant: dict, cand_p, cand_d, cand_colors, cand_aspect):
    q_p = np.uint64(int(variant["phash"], 16))
    q_d = np.uint64(int(variant["dhash"], 16))
    q_color = np.frombuffer(bytes.fromhex(variant["colors"]), dtype=np.int16)
    q_aspect = float(variant["aspect"])

    p_dist = _POPCOUNT_LUT[(cand_p ^ q_p).view(np.uint8).reshape(-1, 8)].sum(axis=1).astype(np.float64)
    d_dist = _POPCOUNT_LUT[(cand_d ^ q_d).view(np.uint8).reshape(-1, 8)].sum(axis=1).astype(np.float64)
    color_diff = np.abs(cand_colors.astype(np.int16) - q_color).sum(axis=1) / (192.0 * 255.0)
    aspect_diff = np.abs(np.log(q_aspect / cand_aspect))

    raw = 100.0 * (1.0 - 0.5 * p_dist / 63.0 - 0.25 * d_dist / 64.0 - 0.25 * np.minimum(1.0, color_diff * 3.0))
    raw -= np.minimum(18.0, aspect_diff * 20.0)
    valid = (p_dist <= 28) & (d_dist <= 34) & (color_diff <= 0.4)
    clipped = np.where(valid, np.round(np.clip(raw, 0.0, 99.9), 1), 0.0)
    return clipped


def _score_chunk_numpy(query: dict, descriptors: list[dict], exact_flags: list[bool]) -> list[tuple[float, str]]:
    total = len(descriptors)
    out: list[tuple[float, str]] = [(0.0, "visual_match")] * total

    valid_idx: list[int] = []
    p_vals: list[int] = []
    d_vals: list[int] = []
    color_rows: list[bytes] = []
    aspect_vals: list[float] = []

    for idx, (desc, is_exact) in enumerate(zip(descriptors, exact_flags)):
        if is_exact:
            out[idx] = (100.0, "exact_file")
            continue
        if not desc:
            continue
        try:
            ph = str(desc["phash"])
            dh = str(desc["dhash"])
            ch = str(desc["colors"])
            asp = float(desc["aspect"])
            if len(ch) != 384 or asp <= 0:
                continue
            p_vals.append(int(ph, 16))
            d_vals.append(int(dh, 16))
            color_rows.append(bytes.fromhex(ch))
            aspect_vals.append(asp)
            valid_idx.append(idx)
        except (KeyError, TypeError, ValueError):
            continue

    if not valid_idx:
        return out

    cand_p = np.array(p_vals, dtype=np.uint64)
    cand_d = np.array(d_vals, dtype=np.uint64)
    cand_colors = np.frombuffer(b"".join(color_rows), dtype=np.uint8).reshape(len(valid_idx), 192)
    cand_aspect = np.array(aspect_vals, dtype=np.float64)

    try:
        scores = _score_variant_numpy(query, cand_p, cand_d, cand_colors, cand_aspect)
        reasons = np.full(len(valid_idx), 0, dtype=np.int8)

        flipped = query.get("flipped")
        if isinstance(flipped, dict):
            fl_raw = _score_variant_numpy(flipped, cand_p, cand_d, cand_colors, cand_aspect)
            fl_pen = np.where(fl_raw > 0, np.round(np.maximum(0.0, fl_raw - 3.5), 1), 0.0)
            better = fl_pen > scores
            scores = np.where(better, fl_pen, scores)
            reasons = np.where(better, 1, reasons)

        center_crop = query.get("center_crop")
        if isinstance(center_crop, dict):
            cr_raw = _score_variant_numpy(center_crop, cand_p, cand_d, cand_colors, cand_aspect)
            cr_pen = np.where(cr_raw > 0, np.round(np.maximum(0.0, cr_raw - 5.0), 1), 0.0)
            better = (cr_pen >= 70.0) & (cr_pen > scores)
            scores = np.where(better, cr_pen, scores)
            reasons = np.where(better, 2, reasons)

        reason_labels = ("visual_match", "visual_mirrored", "visual_cropped")
        for pos, orig_idx in enumerate(valid_idx):
            out[orig_idx] = (float(scores[pos]), reason_labels[int(reasons[pos])])
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        for orig_idx in valid_idx:
            out[orig_idx] = match_score_with_reason(query, descriptors[orig_idx])

    return out


def build_search_index(env, context):
    """Keyset batches cover the entire committed library, including > 360/12000 rows."""
    with env._connect_gallery_index_db() as db:
        total = db.execute("SELECT COUNT(*) FROM gallery_images").fetchone()[0]
    sources = {source["id"]: source for source in env.list_gallery_sources() if source.get("enabled")}
    last, completed, failed = "", 0, 0
    while True:
        context.checkpoint(completed, total)
        with env._connect_gallery_index_db() as db:
            rows = db.execute("SELECT * FROM gallery_images WHERE relative_path>? ORDER BY relative_path LIMIT 100", (last,)).fetchall()
            if not rows:
                break
            result = env._sync_fingerprints_for_rows(db, rows, sources, limit=100, progress_offset=completed, progress_total=total)
            failed += result["failed"]
            last = rows[-1]["relative_path"]
            completed += len(rows)
    context.checkpoint(completed, total)
    return {"ok": True, "completed": completed, "failed": failed}


def _canonical_exclude(env, exclude_relative_path: str) -> str:
    raw = str(exclude_relative_path or "").strip()
    if not raw:
        return ""
    try:
        return env.make_image_ref(*env.parse_image_ref(raw))
    except Exception:
        return raw


def find_images(env, query, minimum=70, *, exclude_relative_path: str = ""):
    sources = {source["id"]: source for source in env.list_gallery_sources() if source.get("enabled")}
    exclude_key = _canonical_exclude(env, exclude_relative_path)
    ready, failed, total = 0, 0, 0
    best = []
    q_hash = str(query.get("file_hash") or "")

    def _consider_batch(batch_rows: list[dict], descriptors: list[dict], exact_flags: list[bool]):
        if np is not None:
            scored = _score_chunk_numpy(query, descriptors, exact_flags)
        else:
            scored = [
                (100.0, "exact_file") if exact else match_score_with_reason(query, desc)
                for desc, exact in zip(descriptors, exact_flags)
            ]
        for row_dict, exact, (score, reason) in zip(batch_rows, exact_flags, scored):
            if exclude_key and row_dict["relative_path"] == exclude_key:
                continue
            if score < minimum:
                continue
            # Keep memory bounded independently of the size of the library.
            item = (score, row_dict["relative_path"], row_dict, exact, reason)
            if len(best) < 50:
                heapq.heappush(best, item)
            elif item[:2] > best[0][:2]:
                heapq.heapreplace(best, item)

    with env._connect_gallery_index_db() as db:
        cursor = db.execute("""SELECT image.*, fp.file_hash AS search_file_hash,
            fp.search_descriptor, fp.version AS fp_version, fp.error AS fp_error,
            fp.asset_id AS fp_asset, fp.content_revision AS fp_revision,
            fp.file_mtime_ns AS fp_mtime_ns,
            fp.file_size AS fp_size, fp.modified_at AS fp_modified
            FROM gallery_images image LEFT JOIN gallery_image_fingerprints fp USING(relative_path)""")
        while True:
            rows = cursor.fetchmany(_CHUNK_SIZE)
            if not rows:
                break
            batch_rows: list[dict] = []
            descriptors: list[dict] = []
            exact_flags: list[bool] = []
            for row in rows:
                source = sources.get(row["source_id"])
                if not source:
                    continue
                total += 1
                if (row["fp_version"] != env.FINGERPRINT_VERSION or row["fp_asset"] != row["asset_id"]
                        or row["fp_revision"] != row["content_revision"] or row["fp_size"] != row["size"]
                        or row["fp_modified"] != row["modified_at"] or not row["fp_mtime_ns"]):
                    continue
                ready += 1
                try:
                    descriptor = json.loads(row["search_descriptor"] or "{}")
                except (ValueError, TypeError):
                    descriptor = {}
                if not descriptor:
                    failed += 1
                exact = bool(q_hash and row["search_file_hash"] and row["search_file_hash"] == q_hash)
                batch_rows.append(dict(row))
                descriptors.append(descriptor)
                exact_flags.append(exact)
            if batch_rows:
                _consider_batch(batch_rows, descriptors, exact_flags)

        matches = []
        for score, _, row, exact, reason in sorted(best, key=lambda item: (-item[0], item[1])):
            source = sources[row["source_id"]]
            try:
                # Resolve only shortlisted candidates; reject symlinks/escapes/offline files.
                _, full_path = env.resolve_image_path(row["relative_path"])
                stat = os.stat(full_path)
                if stat.st_size != row["size"] or stat.st_mtime_ns != row["fp_mtime_ns"]:
                    continue
            except (OSError, ValueError):
                continue
            image = {**env._image_row_to_payload(row, source), **env._image_row_state(row)}
            matches.append({
                "image": image,
                "score": score,
                "match_type": "exact" if exact else "similar",
                "match_reason": "exact_file" if exact else reason,
                "full_path": full_path,
            })
    return {
        "matches": matches,
        "indexed": ready,
        "total": total,
        "pending": total - ready,
        "failed": failed,
        "engine_used": "visual",
        "accelerated": bool(np is not None),
    }
