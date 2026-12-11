from __future__ import annotations

import io
from types import SimpleNamespace

import pytest
from aiohttp import FormData, web
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image, ImageDraw, ImageOps

from py.gallery import image_search, semantic_search


@pytest.fixture()
def anyio_backend():
    return "asyncio"


def rich_picture():
    img = Image.new("RGB", (320, 320), "#e9f0c8")
    draw = ImageDraw.Draw(img)
    draw.rectangle((40, 40, 280, 280), fill="#4a5899")
    draw.ellipse((90, 80, 210, 200), fill="#f2a541")
    draw.polygon([(50, 270), (170, 140), (270, 270)], fill="#d94e67")
    return img


def encode_bytes(img: Image.Image, fmt: str = "PNG", **kwargs) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format=fmt, **kwargs)
    return buf.getvalue()


def test_numpy_mirror_and_center_crop_matching(isolated_gallery_env):
    env = isolated_gallery_env
    orig = rich_picture()
    orig_bytes = encode_bytes(orig)
    (env.output_dir / "hero.png").write_bytes(orig_bytes)
    Image.new("RGB", (320, 320), "#101820").save(env.output_dir / "dark.png")

    env.service.ensure_image_index_db_current(force_refresh=True)
    image_search.build_search_index(env.service._environment, SimpleNamespace(checkpoint=lambda *args: None))

    # Mirrored query
    has_numpy = image_search.np is not None
    mirrored = ImageOps.mirror(orig).resize((200, 200))
    res_mirror = image_search.find_images(env.service._environment, image_search.describe_upload(encode_bytes(mirrored, "JPEG", quality=85)))
    assert res_mirror["accelerated"] is has_numpy
    assert len(res_mirror["matches"]) >= 1
    assert res_mirror["matches"][0]["image"]["filename"] == "hero.png"
    assert res_mirror["matches"][0]["match_reason"] == "visual_mirrored"

    # Framed / center-cropped match (~84% centered content inside an outer border)
    framed = Image.new("RGB", (380, 380), "#101820")
    framed.paste(orig, (30, 30))
    res_crop = image_search.find_images(env.service._environment, image_search.describe_upload(encode_bytes(framed, "JPEG", quality=85)))
    assert len(res_crop["matches"]) >= 1
    assert res_crop["matches"][0]["image"]["filename"] == "hero.png"
    assert res_crop["matches"][0]["match_reason"] == "visual_cropped"

    # Pure-Python parity check on find_images when numpy path is disabled
    if has_numpy:
        orig_np = image_search.np
        try:
            image_search.np = None
            pure_res = image_search.find_images(env.service._environment, image_search.describe_upload(encode_bytes(mirrored, "JPEG", quality=85)))
            assert pure_res["accelerated"] is False
            assert pure_res["matches"][0]["image"]["filename"] == "hero.png"
            assert pure_res["matches"][0]["score"] == res_mirror["matches"][0]["score"]
        finally:
            image_search.np = orig_np


def test_semantic_indexing_and_hybrid_search(isolated_gallery_env, monkeypatch):
    np = pytest.importorskip("numpy")
    env = isolated_gallery_env
    # Create two visually distinct images that share a semantic signature vs an unrelated one
    red_scene = Image.new("RGB", (128, 128), (220, 40, 50))
    blue_scene = Image.new("RGB", (128, 128), (30, 80, 230))
    green_scene = Image.new("RGB", (128, 128), (40, 190, 90))
    (env.output_dir / "red_portrait.png").write_bytes(encode_bytes(red_scene))
    (env.output_dir / "blue_portrait.png").write_bytes(encode_bytes(blue_scene))
    (env.output_dir / "green_landscape.png").write_bytes(encode_bytes(green_scene))

    env.service.ensure_image_index_db_current(force_refresh=True)
    image_search.build_search_index(env.service._environment, SimpleNamespace(checkpoint=lambda *args: None))

    # Before configuring any semantic model, hybrid gracefully falls back to visual
    monkeypatch.setattr(semantic_search, "_CUSTOM_ENCODER", None)
    monkeypatch.delenv("UNIVERSAL_EXTRACTOR_SEMANTIC_MODEL", raising=False)
    monkeypatch.delenv("UNIVERSAL_EXTRACTOR_CLIP_VISION_DIRS", raising=False)
    semantic_search.discover_semantic_models(refresh=True)

    fallback_res = semantic_search.find_images_dual(
        env.service._environment,
        image_search.describe_upload(encode_bytes(red_scene)),
        io.BytesIO(encode_bytes(red_scene)),
        minimum=70,
        mode="hybrid",
    )
    assert fallback_res["semantic_fallback"] is True
    assert fallback_res["engine_used"] == "visual"
    assert fallback_res["matches"][0]["image"]["filename"] == "red_portrait.png"

    # Now enable deterministic local semantic encoder:
    # red/blue (R+B dominant) map near [1, 0, 0, 0], green (G dominant) maps near [0, 1, 0, 0].
    def custom_encoder(pil_rgb: Image.Image) -> np.ndarray:
        pixel = pil_rgb.getpixel((64, 64))
        r, g, b = pixel[0], pixel[1], pixel[2]
        if g > r and g > b:
            return np.array([0.0, 1.0, 0.0, 0.0], dtype=np.float32)
        if b > r:
            return np.array([0.92, 0.0, 0.39, 0.0], dtype=np.float32)
        return np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32)

    monkeypatch.setattr(semantic_search, "_CUSTOM_ENCODER", custom_encoder)
    semantic_search.discover_semantic_models(refresh=True)

    status_before = semantic_search.get_search_status(env.service._environment)
    assert status_before["semantic"]["available"] is True
    assert status_before["semantic"]["indexed"] == 0
    assert status_before["semantic"]["pending"] == 3

    idx_result = semantic_search.build_semantic_index(env.service._environment, SimpleNamespace(checkpoint=lambda *args: None))
    assert idx_result["ok"] is True
    assert idx_result["completed"] == 3
    assert idx_result["failed"] == 0

    status_after = semantic_search.get_search_status(env.service._environment)
    assert status_after["semantic"]["indexed"] == 3
    assert status_after["semantic"]["dim"] == 4

    # Query with slightly shifted red (not exact file match)
    query_bytes = encode_bytes(Image.new("RGB", (128, 128), (218, 42, 48)))
    desc = image_search.describe_upload(query_bytes)

    sem_res = semantic_search.find_images_semantic(env.service._environment, io.BytesIO(query_bytes), file_hash=desc["file_hash"], minimum=70)
    assert sem_res["engine_used"] == "semantic"
    names = [m["image"]["filename"] for m in sem_res["matches"]]
    assert names[:2] == ["red_portrait.png", "blue_portrait.png"]
    assert all(m["match_reason"] == "semantic_match" for m in sem_res["matches"])

    # Hybrid merges visual + semantic and excludes query file if requested
    hybrid_res = semantic_search.find_images_dual(
        env.service._environment,
        desc,
        io.BytesIO(query_bytes),
        minimum=70,
        mode="hybrid",
        exclude_relative_path="default_output::red_portrait.png",
    )
    assert hybrid_res["engine_used"] == "hybrid"
    assert hybrid_res["semantic_fallback"] is False
    assert [m["image"]["filename"] for m in hybrid_res["matches"]] == ["blue_portrait.png"]


@pytest.mark.anyio
async def test_search_status_and_dual_routes(isolated_gallery_env, monkeypatch):
    np = pytest.importorskip("numpy")
    env = isolated_gallery_env
    from py.gallery import routes

    pic = rich_picture()
    (env.output_dir / "source_a.png").write_bytes(encode_bytes(pic))
    (env.output_dir / "source_b.png").write_bytes(encode_bytes(ImageOps.mirror(pic)))

    def encoder(pil_rgb: Image.Image) -> np.ndarray:
        return np.array([1.0, 0.2, 0.0, 0.0], dtype=np.float32)

    monkeypatch.setattr(semantic_search, "_CUSTOM_ENCODER", encoder)
    semantic_search.discover_semantic_models(refresh=True)

    app = web.Application()
    routes.register_routes(app)

    async with TestClient(TestServer(app)) as client:
        status_resp = await client.get("/universal_gallery/api/images/search-status?refresh=1")
        assert status_resp.status == 200
        status_json = await status_resp.json()
        assert status_json["semantic"]["available"] is True
        assert status_json["visual"]["total"] == 2

        # Reject invalid mode
        form = FormData()
        form.add_field("image", encode_bytes(pic), filename="ref.png", content_type="image/png")
        bad_mode = await client.post("/universal_gallery/api/images/search-by-image?mode=unknown", data=form)
        assert bad_mode.status == 400

        # Reject path traversal on JSON query
        bad_path = await client.post(
            "/universal_gallery/api/images/search-by-image?mode=hybrid",
            json={"relative_path": "default_output::../secret.png"},
        )
        assert bad_path.status == 400

        # Trigger hybrid indexing job & verify search by gallery image excludes self
        first_json_search = await client.post(
            "/universal_gallery/api/images/search-by-image?mode=hybrid",
            json={"relative_path": "default_output::source_a.png"},
        )
        assert first_json_search.status == 200
        first_payload = await first_json_search.json()
        assert first_payload.get("job")
        # Wait for fingerprint and semantic jobs to finish
        jobs = env.service.get_runtime().get_jobs()
        for key in ("job", "semantic_job"):
            if first_payload.get(key):
                import asyncio
                await asyncio.wrap_future(jobs.future(first_payload[key]["id"]))

        second_json_search = await client.post(
            "/universal_gallery/api/images/search-by-image?mode=hybrid",
            json={"relative_path": "default_output::source_a.png"},
        )
        assert second_json_search.status == 200
        second_payload = await second_json_search.json()
        assert second_payload["engine_used"] == "hybrid"
        matched_names = [m["image"]["filename"] for m in second_payload["matches"]]
        assert "source_a.png" not in matched_names
        assert "source_b.png" in matched_names
