from __future__ import annotations

import importlib.util
import json

from .image_safety import DecompressionBombError, guarded_image_open

HAS_PIL = importlib.util.find_spec("PIL.Image") is not None
if not HAS_PIL:
    print("[Universal Extractor] Warning: Pillow not found, metadata extraction disabled.")

EXIF_USER_COMMENT_TAG = 37510


def _decode_exif_user_comment(raw: object) -> str:
    if isinstance(raw, str):
        return raw.strip()
    if not isinstance(raw, (bytes, bytearray)):
        return ""
    data = bytes(raw)
    if data.startswith(b"UNICODE\x00"):
        payload = data[8:]
        for encoding in ("utf-16-be", "utf-16-le", "utf-8"):
            try:
                text = payload.decode(encoding).strip("\x00 \r\n\t")
                if text:
                    return text
            except Exception:
                continue
        return ""
    if data.startswith(b"ASCII\x00\x00\x00"):
        return data[8:].decode("utf-8", errors="ignore").strip("\x00 \r\n\t")
    return data.decode("utf-8", errors="ignore").strip("\x00 \r\n\t")


def _extract_exif_text(image) -> str:
    try:
        exif = image.getexif()
    except Exception:
        return ""
    if not exif:
        return ""
    raw = exif.get(EXIF_USER_COMMENT_TAG)
    if raw is None:
        try:
            exif_ifd = exif.get_ifd(0x8769)
            if exif_ifd:
                raw = exif_ifd.get(EXIF_USER_COMMENT_TAG)
        except Exception:
            raw = None
    return _decode_exif_user_comment(raw)


def read_image_metadata(image_path: str) -> dict:
    if not HAS_PIL:
        return {}

    try:
        with guarded_image_open(image_path) as image:
            info = image.info or {}
            metadata: dict = {}
            for key in ("prompt", "workflow", "universal_prompt_snapshots"):
                if key in info:
                    try:
                        metadata[key] = json.loads(info[key])
                    except Exception:
                        metadata[key] = info[key]

            raw_parameters = info.get("parameters")
            if isinstance(raw_parameters, bytes):
                raw_parameters = raw_parameters.decode("utf-8", errors="ignore")
            if isinstance(raw_parameters, str) and raw_parameters.strip():
                metadata["parameters"] = raw_parameters.strip()
            elif "parameters" not in metadata and not metadata.get("prompt"):
                exif_text = _extract_exif_text(image)
                if exif_text:
                    if exif_text.startswith("{"):
                        try:
                            parsed = json.loads(exif_text)
                            if isinstance(parsed, dict):
                                if "nodes" in parsed and "workflow" not in metadata:
                                    metadata["workflow"] = parsed
                                elif "prompt" not in metadata:
                                    metadata["prompt"] = parsed
                        except Exception:
                            metadata["parameters"] = exif_text
                    else:
                        metadata["parameters"] = exif_text

            return metadata
    except DecompressionBombError as error:
        print(f"[Universal Extractor] metadata skipped ({image_path}): {error}")
        return {}
    except Exception as error:
        print(f"[Universal Extractor] metadata read error ({image_path}): {error}")
        return {}
