from __future__ import annotations

import json
import os
import sys
from pathlib import Path

from PIL import Image, PngImagePlugin

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from py.gallery import lora_resolver, service  # noqa: E402


def test_lora_resolver_exact_subfolder_fuzzy_and_missing(tmp_path, monkeypatch):
    lora_root = tmp_path / "loras"
    (lora_root / "styles").mkdir(parents=True)
    (lora_root / "styles" / "Anima-Watercolor_v2.safetensors").write_bytes(b"")
    (lora_root / "flat_helper.pt").write_bytes(b"")

    monkeypatch.setenv("UNIVERSAL_EXTRACTOR_LORA_DIRS", str(lora_root))
    lora_resolver.invalidate_local_lora_cache()

    exact = lora_resolver.resolve_lora_name("styles/Anima-Watercolor_v2.safetensors")
    assert exact["local_status"] == "installed"
    assert exact["local_path"] == "styles/Anima-Watercolor_v2.safetensors"

    by_stem = lora_resolver.resolve_lora_name("Anima-Watercolor_v2")
    assert by_stem["local_status"] == "installed"
    assert by_stem["local_path"] == "styles/Anima-Watercolor_v2.safetensors"

    fuzzy = lora_resolver.resolve_lora_name("anima watercolor v2")
    assert fuzzy["local_status"] == "installed"
    assert fuzzy["local_path"] == "styles/Anima-Watercolor_v2.safetensors"

    flat = lora_resolver.resolve_lora_name("flat_helper")
    assert flat["local_status"] == "installed"
    assert flat["local_path"] == "flat_helper.pt"

    missing = lora_resolver.resolve_lora_name("nonexistent_model_v9")
    assert missing["local_status"] == "missing"
    assert missing["local_path"] is None


def test_lora_resolver_unknown_when_no_local_dirs(monkeypatch):
    monkeypatch.delenv("UNIVERSAL_EXTRACTOR_LORA_DIRS", raising=False)
    lora_resolver.invalidate_local_lora_cache()
    # If folder_paths isn't loaded in pytest, status must degrade safely to "unknown"
    res = lora_resolver.resolve_lora_name("anything")
    assert res["local_status"] == "unknown"


def test_get_image_metadata_enriches_recipe_loras(isolated_gallery_env, tmp_path, monkeypatch):
    lora_root = tmp_path / "loras"
    lora_root.mkdir()
    (lora_root / "ink_style.safetensors").write_bytes(b"")
    monkeypatch.setenv("UNIVERSAL_EXTRACTOR_LORA_DIRS", str(lora_root))
    lora_resolver.invalidate_local_lora_cache()

    out_dir = isolated_gallery_env.output_dir
    svc = isolated_gallery_env.service
    img_path = out_dir / "meta_test.png"
    info = PngImagePlugin.PngInfo()
    prompt_graph = {
        "1": {
            "class_type": "LoraLoader",
            "inputs": {"lora_name": "ink_style.safetensors", "strength_model": 0.75, "strength_clip": 0.75},
        },
        "2": {
            "class_type": "LoraLoader",
            "inputs": {"lora_name": "missing_style.safetensors", "strength_model": 0.5, "strength_clip": 0.5},
        },
    }
    info.add_text("prompt", json.dumps(prompt_graph))
    Image.new("RGB", (32, 32), (100, 120, 140)).save(img_path, pnginfo=info)

    svc.list_images_page(force_refresh=True)
    meta = svc.get_image_metadata("meta_test.png")
    by_name = {item["name"]: item for item in meta["recipe"]["loras"]}
    assert by_name["ink_style.safetensors"]["local_status"] == "installed"
    assert by_name["ink_style.safetensors"]["local_path"] == "ink_style.safetensors"
    assert by_name["missing_style.safetensors"]["local_status"] == "missing"
